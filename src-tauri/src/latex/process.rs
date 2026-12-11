//! Running the engine and its tools under a watchdog: one compile at a time,
//! numbered, cancellable, with the whole process tree killed on Stop.

use super::*;

// ---------------------------------------------------------------------------
// Running the engine under a watchdog
// ---------------------------------------------------------------------------
//
// `Command::output()` waits forever, and a TeX run CAN run forever: a macro
// that recurses, a package looping on bad input. It happened with nothing more
// exotic than `\includepdf[pages=-]{plano.pdf}` while AutoCAD was still writing
// plano.pdf: pdfpages counted 0 pages and xelatex looped for 40 minutes. The app
// waited on it, every later compile queued behind it, the PDF stopped updating
// — and closing Pyx left xelatex and its dvipdfmx running, holding the working
// directory's files (the SyncTeX index among them).
//
// So the engine runs watched:
//   - the same error at the same source line, over and over, is a loop;
//   - no output at all for a long while is a loop that prints nothing;
//   - a hard ceiling for anything else;
//   - the user can stop it (compile_cancel);
// and on Windows it runs inside a Job Object that dies with the app, so a
// crash or a closed window can never leave an engine behind.

/// When the watchdog stops a pass.
#[derive(Clone, Copy)]
pub(crate) struct Limits {
    /// The same `(error, line)` this many times: a loop, not a document.
    pub(crate) loop_repeats: u32,
    /// Seconds without a single byte of output.
    pub(crate) stall_secs: u64,
    /// Seconds for one pass, whatever it is doing.
    pub(crate) pass_secs: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { loop_repeats: 400, stall_secs: 120, pass_secs: 20 * 60 }
    }
}

#[cfg(windows)]
pub(crate) mod job {
    //! A Windows Job Object that kills every process in it when it closes —
    //! when the compile ends, when it is cancelled, and when Pyx itself exits
    //! or crashes (the OS closes the handle then).
    use std::os::windows::io::AsRawHandle;
    type Handle = *mut core::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct BasicLimit {
        per_process_user_time: i64,
        per_job_user_time: i64,
        limit_flags: u32,
        min_ws: usize,
        max_ws: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct IoCounters([u64; 6]);
    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimit {
        basic: BasicLimit,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory: usize,
        peak_job_memory: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attrs: *mut core::ffi::c_void, name: *const u16) -> Handle;
        fn SetInformationJobObject(job: Handle, class: i32, info: *mut core::ffi::c_void, len: u32) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn TerminateJobObject(job: Handle, code: u32) -> i32;
        fn CloseHandle(h: Handle) -> i32;
    }
    const EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const KILL_ON_JOB_CLOSE: u32 = 0x2000;

    pub struct Job(Handle);
    // The handle is only ever used through the kernel32 calls above, which are
    // thread-safe for job objects.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> Option<Job> {
            unsafe {
                let h = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if h.is_null() {
                    return None;
                }
                let mut info = ExtendedLimit::default();
                info.basic.limit_flags = KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    h,
                    EXTENDED_LIMIT_INFORMATION,
                    &mut info as *mut _ as *mut core::ffi::c_void,
                    std::mem::size_of::<ExtendedLimit>() as u32,
                );
                if ok == 0 {
                    CloseHandle(h);
                    return None;
                }
                Some(Job(h))
            }
        }
        pub fn assign(&self, child: &std::process::Child) -> bool {
            unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as Handle) != 0 }
        }
        pub fn kill(&self) {
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

/// The engine run in flight, so `cancel()` can reach it.
pub(crate) struct Running {
    pub(crate) cancel: std::sync::atomic::AtomicBool,
    #[cfg(windows)]
    pub(crate) job: Option<job::Job>,
    pub(crate) pid: u32,
}

pub(crate) static RUNNING: std::sync::Mutex<Option<std::sync::Arc<Running>>> = std::sync::Mutex::new(None);

// ---------------------------------------------------------------------------
// One compile at a time, numbered
// ---------------------------------------------------------------------------
//
// The app already runs one compile at a time and folds the requests that
// arrive meanwhile into a single follow-up. This is the same rule enforced
// HERE, where it cannot be got wrong: the engine, the paused engine and the
// working directory are shared state, and two runs writing the same `.aux`
// produce a damaged one.
//
// Every request takes a number. A request that waited behind another and
// finds that a NEWER one for the same working directory arrived meanwhile
// does not run: the newer one reads the same files and its PDF is the one
// anybody wants.
//
// The numbers are also what makes "Detener" reliable. Stopping used to mean
// killing whatever engine process was registered at that instant — and
// between two passes, or while BibTeX ran, none was: the stop was lost and
// the compile went on. Now a stop marks every request up to the current
// number, and the compile checks the mark before each pass and each tool.

/// Held for the whole of a compile.
pub(crate) static COMPILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// The number of the last request that arrived.
pub(crate) static COMPILE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Every request numbered up to this was asked to stop.
pub(crate) static CANCEL_UPTO: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// The request in flight (0: none).
pub(crate) static IN_FLIGHT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Working directory -> number of the newest request for it.
pub(crate) static NEWEST: std::sync::Mutex<Option<std::collections::HashMap<String, u64>>> = std::sync::Mutex::new(None);

thread_local! {
    /// The request this thread is running (0 outside a compile): how the
    /// watchdog of a pass or a tool knows which stop requests are for it.
    pub(crate) static THIS_SEQ: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

pub(crate) fn stop_asked(seq: u64) -> bool {
    seq != 0 && CANCEL_UPTO.load(std::sync::atomic::Ordering::SeqCst) >= seq
}

/// Stop the compile in flight (the engine and everything it started) and any
/// request waiting behind it. True when there was something to stop.
pub fn cancel() -> bool {
    use std::sync::atomic::Ordering;
    CANCEL_UPTO.store(COMPILE_SEQ.load(Ordering::SeqCst), Ordering::SeqCst);
    let cur = RUNNING.lock().ok().and_then(|g| g.clone());
    if let Some(r) = cur.as_ref() {
        r.cancel.store(true, Ordering::SeqCst);
        kill_tree(r);
    }
    cur.is_some() || IN_FLIGHT.load(Ordering::SeqCst) != 0
}

pub(crate) fn kill_tree(r: &Running) {
    #[cfg(windows)]
    {
        if let Some(j) = r.job.as_ref() {
            j.kill();
            return;
        }
        let mut c = Command::new("taskkill");
        c.args(["/PID", &r.pid.to_string(), "/F", "/T"]);
        crate::quiet(&mut c);
        let _ = c.status();
    }
    #[cfg(not(windows))]
    {
        // The whole group (see run_watched): killing only the engine's pid
        // left xdvipdfmx running, still writing the PDF and holding the
        // working directory, after "Detener" or a watchdog stop.
        let _ = Command::new("kill")
            .args(["-9", "--", &format!("-{}", r.pid)])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = Command::new("kill").arg("-9").arg(r.pid.to_string()).stderr(Stdio::null()).status();
    }
}

/// What one watched engine run produced.
pub(crate) struct Watched {
    pub(crate) stdout: String,
    pub(crate) stderr: String,
    pub(crate) success: bool,
    /// (code, explanation) when the watchdog or the user stopped it.
    pub(crate) stopped: Option<(String, String)>,
}

/// State the output reader shares with the watchdog.
#[derive(Default)]
pub(crate) struct OutWatch {
    pub(crate) last_output: Option<std::time::Instant>,
    /// (error line + its `l.NNN` context) -> times seen
    pub(crate) repeats: std::collections::HashMap<String, u32>,
    pub(crate) pending_error: Option<String>,
    pub(crate) worst: Option<(String, u32)>,
    pub(crate) partial: String,
    /// A warm engine printed its "preamble done, waiting" marker.
    pub(crate) ready: bool,
}

impl OutWatch {
    pub(crate) fn feed(&mut self, chunk: &str) {
        self.last_output = Some(std::time::Instant::now());
        self.partial.push_str(chunk);
        while let Some(nl) = self.partial.find('\n') {
            let line: String = self.partial[..nl].trim_end_matches('\r').to_string();
            self.partial.drain(..=nl);
            self.line(&line);
        }
        // A run that never prints a newline must not grow this forever.
        if self.partial.len() > 64 * 1024 {
            self.partial.clear();
        }
    }
    pub(crate) fn line(&mut self, l: &str) {
        if l == WARM_READY {
            self.ready = true;
            return;
        }
        if let Some(rest) = l.strip_prefix("! ") {
            self.pending_error = Some(rest.chars().take(200).collect());
            return;
        }
        // TeX prints the error, then the source context `l.NNN …`.
        if let Some(err) = self.pending_error.as_ref() {
            if l.starts_with("l.") {
                let key = format!("{err}\n{}", l.chars().take(160).collect::<String>());
                self.pending_error = None;
                let n = self.repeats.entry(key.clone()).or_insert(0);
                *n += 1;
                let n = *n;
                if self.worst.as_ref().map(|w| n > w.1).unwrap_or(true) {
                    self.worst = Some((key, n));
                }
                // Bounded: a long document with many DIFFERENT errors.
                if self.repeats.len() > 20_000 {
                    self.repeats.clear();
                }
            }
        }
    }
}

/// An engine process that has been started and whose output is being
/// collected, but that nobody is waiting on yet. A normal pass waits on it at
/// once; a warm one (see "Warm engine" below) is left paused after its
/// preamble and waited on only when the next compile continues it.
pub(crate) struct Spawned {
    pub(crate) child: std::process::Child,
    pub(crate) running: std::sync::Arc<Running>,
    pub(crate) watch: std::sync::Arc<std::sync::Mutex<OutWatch>>,
    pub(crate) out_buf: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
    pub(crate) err_buf: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
    pub(crate) readers: Vec<std::thread::JoinHandle<()>>,
    pub(crate) stdin: Option<std::process::ChildStdin>,
}

/// Start the engine and the threads that drain its output.
pub(crate) fn spawn_watched(mut cmd: Command, keep_stdin: bool) -> Result<Spawned, std::io::Error> {
    use std::io::Read;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.stdin(if keep_stdin { Stdio::piped() } else { Stdio::null() });
    // Its own process group, so stopping it reaches the PDF driver it starts
    // (xelatex pipes into xdvipdfmx) — the Unix counterpart of the Job Object.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn()?;

    #[cfg(windows)]
    let job = job::Job::new().filter(|j| j.assign(&child));
    let running = Arc::new(Running {
        cancel: std::sync::atomic::AtomicBool::new(false),
        #[cfg(windows)]
        job,
        pid: child.id(),
    });

    let watch = Arc::new(Mutex::new(OutWatch::default()));
    let out_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let err_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let mut readers = Vec::new();
    if let Some(mut so) = child.stdout.take() {
        let (w, b) = (watch.clone(), out_buf.clone());
        readers.push(std::thread::spawn(move || {
            let mut chunk = [0u8; 16 * 1024];
            while let Ok(n) = so.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                if let Ok(mut b) = b.lock() {
                    // A runaway run must not eat the machine's memory: keep the
                    // first 4 MB and the most recent 4 MB of output.
                    const HEAD: usize = 4 * 1024 * 1024;
                    if b.len() + n > 2 * HEAD {
                        let excess = b.len() + n - 2 * HEAD;
                        let end = (HEAD + excess).min(b.len());
                        b.drain(HEAD..end);
                    }
                    b.extend_from_slice(&chunk[..n]);
                }
                if let Ok(mut w) = w.lock() {
                    w.feed(&String::from_utf8_lossy(&chunk[..n]));
                }
            }
        }));
    }
    if let Some(mut se) = child.stderr.take() {
        let (w, b) = (watch.clone(), err_buf.clone());
        readers.push(std::thread::spawn(move || {
            let mut chunk = [0u8; 8 * 1024];
            while let Ok(n) = se.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                if let Ok(mut b) = b.lock() {
                    if b.len() < 1024 * 1024 {
                        b.extend_from_slice(&chunk[..n]);
                    }
                }
                if let Ok(mut w) = w.lock() {
                    w.last_output = Some(Instant::now());
                }
            }
        }));
    }
    let stdin = child.stdin.take();
    Ok(Spawned { child, running, watch, out_buf, err_buf, readers, stdin })
}

/// Stop a spawned engine that is no longer wanted, and everything it started.
pub(crate) fn kill_spawned(mut sp: Spawned) {
    drop(sp.stdin.take());
    kill_tree(&sp.running);
    let _ = sp.child.kill();
    let _ = sp.child.wait();
    join_readers(&mut sp.readers, &sp.running);
}

/// Wait for the threads draining the engine's output — but never forever.
///
/// They end when the pipes close, and the pipes close when the LAST process
/// holding them exits. That is normally the engine itself. But anything the
/// engine started inherits them: a shell-escape command left running, MiKTeX's
/// package installer, a PDF driver that outlived its parent. A bare `join`
/// then waited on a process nobody was watching, with the compile already
/// over — "Compilando…" for ever, every later compile queued behind it.
///
/// So: a moment for the pipes to close on their own, then the whole tree is
/// killed (the engine has exited; whatever is left is a leftover), and a
/// reader that STILL has not ended is left to finish by itself.
pub(crate) fn join_readers(readers: &mut Vec<std::thread::JoinHandle<()>>, running: &Running) {
    use std::time::{Duration, Instant};
    let wait_until = |deadline: Instant, readers: &Vec<std::thread::JoinHandle<()>>| {
        while Instant::now() < deadline {
            if readers.iter().all(|r| r.is_finished()) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        readers.iter().all(|r| r.is_finished())
    };
    if !wait_until(Instant::now() + Duration::from_millis(500), readers) {
        kill_tree(running);
        wait_until(Instant::now() + Duration::from_secs(2), readers);
    }
    for r in readers.drain(..) {
        if r.is_finished() {
            let _ = r.join();
        }
        // else: detached — it ends when its pipe finally closes.
    }
}

/// Wait for a spawned engine to finish; never longer than the watchdog allows.
///
/// `track` registers the run as "the compile in flight", the one `cancel()`
/// kills. A helper run that is not part of a compile (ChkTeX, on every typing
/// pause) must not: it used to overwrite the slot while an engine was running,
/// and "Detener" then killed the linter and left the engine alone.
pub(crate) fn wait_watched(mut sp: Spawned, limits: Limits, track: bool) -> Result<Watched, std::io::Error> {
    use std::sync::atomic::Ordering;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    drop(sp.stdin.take());
    let running = sp.running.clone();
    let seq = if track { THIS_SEQ.with(|c| c.get()) } else { 0 };
    if track {
        if let Ok(mut g) = RUNNING.lock() {
            *g = Some(running.clone());
        }
    }
    // A warm engine sat paused before this: its silence then was waiting, not
    // a loop. The watchdog's clock starts now.
    if let Ok(mut w) = sp.watch.lock() {
        w.last_output = Some(Instant::now());
    }

    let started = Instant::now();
    let mut stopped: Option<(String, String)> = None;
    let status = loop {
        if let Some(st) = sp.child.try_wait()? {
            // cancel() kills the tree from ANOTHER thread: the exit can be
            // seen here before the flag is. A killed run is not a finished one.
            if running.cancel.load(Ordering::SeqCst) || stop_asked(seq) {
                stopped = Some(("cancelado".into(), "Compilación detenida por el usuario.".into()));
            }
            break Some(st);
        }
        if running.cancel.load(Ordering::SeqCst) || stop_asked(seq) {
            stopped = Some(("cancelado".into(), "Compilación detenida por el usuario.".into()));
        } else if let Ok(w) = sp.watch.lock() {
            let quiet = w.last_output.map(|t| t.elapsed()).unwrap_or_else(|| started.elapsed());
            if let Some((key, n)) = w.worst.as_ref().filter(|(_, n)| *n >= limits.loop_repeats) {
                stopped = Some((
                    "bucle".into(),
                    format!(
                        "LaTeX ha entrado en un bucle: el mismo error se ha repetido {n} veces \
                         en la misma línea, y no iba a terminar nunca.\n\n! {key}\n\n\
                         Pyx ha detenido el motor para que la aplicación no se quede bloqueada. \
                         Corrige esa línea y vuelve a compilar."
                    ),
                ));
            } else if quiet > Duration::from_secs(limits.stall_secs) {
                stopped = Some((
                    "sin-progreso".into(),
                    format!(
                        "LaTeX llevaba {} s sin dar ninguna señal: casi seguro un bucle \
                         infinito (una macro que se llama a sí misma, un paquete atascado) \
                         o el instalador de paquetes de MiKTeX esperando una respuesta. \
                         Pyx ha detenido el motor; las últimas líneas del registro indican \
                         dónde estaba.",
                        limits.stall_secs
                    ),
                ));
            } else if started.elapsed() > Duration::from_secs(limits.pass_secs) {
                stopped = Some((
                    "tiempo".into(),
                    format!(
                        "La pasada superó los {} minutos y Pyx la ha detenido.",
                        limits.pass_secs / 60
                    ),
                ));
            }
        }
        if stopped.is_some() {
            kill_tree(&running);
            let _ = sp.child.kill();
            break sp.child.wait().ok();
        }
        // The time between the engine exiting and the PDF being shown includes
        // this sleep, on every pass: 5 ms (a check costs microseconds).
        std::thread::sleep(Duration::from_millis(5));
    };
    // The readers end when the pipes close — see join_readers for when they
    // do not.
    join_readers(&mut sp.readers, &running);
    if let Ok(mut g) = RUNNING.lock() {
        if g.as_ref().map(|r| Arc::ptr_eq(r, &running)).unwrap_or(false) {
            *g = None;
        }
    }
    let stdout = String::from_utf8_lossy(&sp.out_buf.lock().map(|b| b.clone()).unwrap_or_default()).to_string();
    let stderr = String::from_utf8_lossy(&sp.err_buf.lock().map(|b| b.clone()).unwrap_or_default()).to_string();
    Ok(Watched {
        stdout,
        stderr,
        success: stopped.is_none() && status.map(|s| s.success()).unwrap_or(false),
        stopped,
    })
}

/// Run the engine; never longer than the watchdog allows.
pub(crate) fn run_watched(cmd: Command, limits: Limits) -> Result<Watched, std::io::Error> {
    wait_watched(spawn_watched(cmd, false)?, limits, true)
}
