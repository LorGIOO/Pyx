//! Updates from the project's own GitHub releases.
//!
//! `check` finds the release to offer (a stable install follows stable
//! releases; an install of a PRE-RELEASE keeps following the newest release,
//! test versions included) and the package this system can install by itself.
//!
//! WHERE IT ASKS. GitHub's API answers only 60 anonymous requests per hour
//! and PER PUBLIC ADDRESS: a classroom or an office behind one router shares
//! that allowance, and with Pyx open on a few dozen computers the check
//! started failing for everybody ("no connection"). So a stable install asks
//! first for a small file every release carries, `pyx-update.json` (written
//! by release.yml), through `releases/latest/download/` — an ordinary
//! download, with no such limit. The API is only used by test versions
//! (which need the list of pre-releases) and for releases older than the
//! manifest; when it does refuse, the message says so instead of blaming the
//! connection.
//!
//! The packages:
//!
//!   Windows  the NSIS setup (`_x64-setup.exe`), run in passive mode;
//!   macOS    the app bundle (`.app.tar.gz`), which replaces the running
//!            `Pyx.app` once Pyx has closed;
//!   Linux    the AppImage, which replaces the running one (`$APPIMAGE`).
//!            A .deb/.rpm install needs root: the release page is opened.
//!
//! `download` fetches it and checks its SHA-256 against the one GitHub
//! publishes (mandatory); `launch` installs what passed that check. They are
//! separate so the download happens in the background while the user keeps
//! working, and the install — which closes Pyx — happens when they close it
//! or ask for it. Downloads use the system's `curl` (Windows 10+, macOS,
//! Linux): no HTTP code here.

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;

const REPO: &str = "LorGIOO/Pyx";

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// Hex SHA-256 when GitHub publishes it (`digest: "sha256:…"`).
    pub sha256: Option<String>,
    /// How it is installed: "nsis" | "mac-app" | "appimage".
    #[serde(default)]
    pub kind: String,
}

#[derive(serde::Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub newer: bool,
    /// The same version, built again (fixes published under the same number).
    pub rebuild: bool,
    /// The offered release is a test version (pre-release).
    pub prerelease: bool,
    /// Whether test versions were considered ("stable" | "beta").
    pub channel: String,
    pub notes: String,
    pub page: String,
    /// The package for this system, when Pyx can install it by itself.
    pub asset: Option<Asset>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Nsis,
    MacApp,
    AppImage,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Nsis => "nsis",
            Kind::MacApp => "mac-app",
            Kind::AppImage => "appimage",
        }
    }
    fn parse(s: &str) -> Option<Kind> {
        match s {
            "nsis" | "" => Some(Kind::Nsis), // "" = an asset from an older window
            "mac-app" => Some(Kind::MacApp),
            "appimage" => Some(Kind::AppImage),
            _ => None,
        }
    }
    /// The file name a package of this kind ends with.
    fn matches(self, name: &str) -> bool {
        match self {
            Kind::Nsis => name.ends_with("_x64-setup.exe"),
            Kind::MacApp => name.ends_with(".app.tar.gz"),
            Kind::AppImage => {
                if cfg!(target_arch = "aarch64") {
                    name.ends_with("_aarch64.AppImage")
                } else {
                    name.ends_with("_amd64.AppImage")
                }
            }
        }
    }
}

/// What this installation can update by itself.
///
/// Each system's way of installing is COMPILED ONLY INTO THAT SYSTEM'S
/// BUILD (`#[cfg]`, not `cfg!`). 2.0.2 carried the macOS and Linux code —
/// a shell script that waits for the process to end, `rm -rf`s and swaps the
/// application — inside the Windows executable too, where it never runs; that
/// is exactly the shape antivirus heuristics call a dropper, and the Windows
/// installer was blocked. The Windows build now holds only what 2.0.0 had.
#[cfg(windows)]
fn platform_kind() -> Option<Kind> {
    Some(Kind::Nsis)
}
#[cfg(target_os = "macos")]
fn platform_kind() -> Option<Kind> {
    app_bundle().map(|_| Kind::MacApp)
}
#[cfg(target_os = "linux")]
fn platform_kind() -> Option<Kind> {
    std::env::var_os("APPIMAGE")
        .filter(|p| Path::new(p).is_file())
        .map(|_| Kind::AppImage)
}
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn platform_kind() -> Option<Kind> {
    None
}

/// "1.6.10" > "1.6.9": numeric, part by part ("v" prefix and suffixes ignored).
fn version_parts(s: &str) -> Vec<u64> {
    s.trim_start_matches('v')
        .split(['.', '-', '+'])
        .take(3)
        .map(|p| p.parse().unwrap_or(0))
        .collect()
}

fn version_gt(a: &str, b: &str) -> bool {
    version_parts(a) > version_parts(b)
}

/// Where GitHub is. Only the tests point these somewhere else.
#[derive(Clone)]
struct Endpoints {
    /// `https://api.github.com`
    api: String,
    /// `https://github.com`
    web: String,
}

impl Endpoints {
    fn github() -> Self {
        Endpoints { api: "https://api.github.com".into(), web: "https://github.com".into() }
    }
    /// Every package Pyx installs is downloaded from under here.
    fn download_prefix(&self) -> String {
        format!("{}/{REPO}/releases/download/", self.web)
    }
}

/// Why GitHub could not be asked, in words the user can act on.
#[derive(Debug, PartialEq)]
enum Fetch {
    /// curl could not be run, or there is no network / no answer.
    Offline(String),
    /// GitHub answered with an HTTP error.
    Http(u16),
}

impl Fetch {
    fn message(&self) -> String {
        match self {
            Fetch::Offline(e) => format!("No se pudo contactar con GitHub. ¿Hay conexión a Internet?\n{e}").trim().to_string(),
            Fetch::Http(403) | Fetch::Http(429) => "GitHub ha limitado por un rato las consultas desde esta conexión \
                (pasa cuando muchos equipos comparten la misma salida a Internet). \
                Vuelve a intentarlo dentro de unos minutos."
                .to_string(),
            Fetch::Http(code) if *code >= 500 => format!("GitHub no responde ahora mismo (error {code}). Inténtalo más tarde."),
            Fetch::Http(code) => format!("GitHub respondió con el error {code}."),
        }
    }
}

/// GET `url` with curl, following redirects. The HTTP status is read from
/// curl's `-w`, not from `-f`: a refusal (403, 404) and a dead connection are
/// different things and get different words.
fn fetch(url: &str, max_time: &str, headers: &[&str]) -> Result<Vec<u8>, Fetch> {
    let mut c = Command::new("curl");
    c.args(["-sSL", "--connect-timeout", "15", "--max-time", max_time, "-w", "\n%{http_code}"]);
    for h in headers {
        c.args(["-H", h]);
    }
    c.arg(url);
    crate::quiet(&mut c);
    let out = c.output().map_err(|e| Fetch::Offline(format!("No se pudo ejecutar curl: {e}")))?;
    if !out.status.success() {
        return Err(Fetch::Offline(String::from_utf8_lossy(&out.stderr).trim().to_string()));
    }
    // The body, a newline, and the three digits of the status.
    let cut = out.stdout.iter().rposition(|&b| b == b'\n').unwrap_or(0);
    let code: u16 = String::from_utf8_lossy(&out.stdout[cut..]).trim().parse().unwrap_or(0);
    if !(200..300).contains(&code) {
        return Err(Fetch::Http(code));
    }
    Ok(out.stdout[..cut].to_vec())
}

/// The package of `kind` among a release's assets — only one of THIS
/// repository's releases.
fn pick_asset_for(ep: &Endpoints, kind: Option<Kind>, assets: &[serde_json::Value]) -> Option<Asset> {
    let kind = kind?;
    let prefix = ep.download_prefix();
    assets.iter().find_map(|a| {
        let name = a["name"].as_str()?;
        let url = a["browser_download_url"].as_str()?;
        if !kind.matches(name) || !url.starts_with(&prefix) {
            return None;
        }
        Some(Asset {
            name: name.to_string(),
            url: url.to_string(),
            size: a["size"].as_u64().unwrap_or(0),
            sha256: a["digest"]
                .as_str()
                .and_then(|d| d.strip_prefix("sha256:"))
                .map(|h| h.to_lowercase()),
            kind: kind.as_str().to_string(),
        })
    })
}

/// Which release to offer, and whether test versions were considered.
///
/// `channel` "stable" never offers a pre-release, "beta" always considers
/// them, and "auto" (the default) considers them only when the version
/// running now was itself published as a pre-release: whoever installed a
/// test version keeps getting the newest one, everyone else stays on stable.
/// The highest version wins; drafts are never offered.
fn choose<'a>(releases: &'a [serde_json::Value], current: &str, channel: &str) -> (Option<&'a serde_json::Value>, bool) {
    let listed: Vec<&serde_json::Value> = releases
        .iter()
        .filter(|r| !r["draft"].as_bool().unwrap_or(false) && r["tag_name"].as_str().map(|t| !t.is_empty()).unwrap_or(false))
        .collect();
    let on_pre = listed.iter().any(|r| {
        r["prerelease"].as_bool().unwrap_or(false)
            && version_parts(r["tag_name"].as_str().unwrap_or("")) == version_parts(current)
    });
    let include_pre = match channel {
        "beta" => true,
        "stable" => false,
        _ => on_pre,
    };
    let best = listed
        .into_iter()
        .filter(|r| include_pre || !r["prerelease"].as_bool().unwrap_or(false))
        .max_by(|a, b| {
            version_parts(a["tag_name"].as_str().unwrap_or("")).cmp(&version_parts(b["tag_name"].as_str().unwrap_or("")))
        });
    (best, include_pre)
}

/// The release `pyx-update.json` describes (see release.yml): the newest
/// STABLE one, since it is fetched through `releases/latest`.
///
/// Its package URLs are BUILT here from the tag and the file name, never
/// read from the file: whatever it says, a download can only come from this
/// repository's releases.
/// This build's number: GitHub's run id for a release (PYX_BUILD, set by
/// the release workflow), 0 for a build made anywhere else.
pub const BUILD: u64 = match option_env!("PYX_BUILD") {
    Some(s) => parse_u64(s),
    None => 0,
};
const fn parse_u64(s: &str) -> u64 {
    let b = s.as_bytes();
    let mut i = 0;
    let mut n: u64 = 0;
    while i < b.len() {
        if b[i] >= b'0' && b[i] <= b'9' {
            n = n.saturating_mul(10).saturating_add((b[i] - b'0') as u64);
        }
        i += 1;
    }
    n
}

fn from_manifest(ep: &Endpoints, body: &[u8], current: &str, kind: Option<Kind>) -> Option<UpdateInfo> {
    from_manifest_at(ep, body, current, kind, BUILD)
}

fn from_manifest_at(ep: &Endpoints, body: &[u8], current: &str, kind: Option<Kind>, own_build: u64) -> Option<UpdateInfo> {
    let m: serde_json::Value = serde_json::from_slice(body).ok()?;
    let latest = m["version"].as_str()?.trim().trim_start_matches('v').to_string();
    if latest.is_empty() || !latest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'+') {
        return None;
    }
    let asset = kind.and_then(|kind| {
        m["assets"].as_array()?.iter().find_map(|a| {
            let name = a["name"].as_str()?;
            if !kind.matches(name) || name.contains(['/', '\\', '?', '#', '%']) || name.starts_with('.') {
                return None;
            }
            Some(Asset {
                name: name.to_string(),
                url: format!("{}v{latest}/{name}", ep.download_prefix()),
                size: a["size"].as_u64().unwrap_or(0),
                sha256: a["sha256"].as_str().map(|h| h.trim().to_lowercase()).filter(|h| !h.is_empty()),
                kind: kind.as_str().to_string(),
            })
        })
    });
    // The same number, a later build: the release was published again with
    // fixes. Only a build that knows its own number can tell (0: unknown).
    let rebuild = latest == current.trim_start_matches('v') && own_build > 0
        && m["build"].as_u64().map(|b| b > own_build).unwrap_or(false);
    Some(UpdateInfo {
        newer: version_gt(&latest, current) || rebuild,
        rebuild,
        prerelease: false,
        channel: "stable".to_string(),
        notes: m["notes"].as_str().unwrap_or("").chars().take(4000).collect(),
        page: format!("{}/{REPO}/releases/tag/v{latest}", ep.web),
        asset,
        latest,
        current: current.to_string(),
    })
}

/// The release the API's list offers.
fn from_api(ep: &Endpoints, current: &str, channel: &str, kind: Option<Kind>) -> Result<UpdateInfo, Fetch> {
    let url = format!("{}/repos/{REPO}/releases?per_page=30", ep.api);
    let body = fetch(&url, "20", &["Accept: application/vnd.github+json", "User-Agent: Pyx-updater"])?;
    let bad = || Fetch::Offline("Respuesta de GitHub no válida.".to_string());
    let v: serde_json::Value = serde_json::from_slice(&body).map_err(|_| bad())?;
    let list = v.as_array().ok_or_else(bad)?;
    let (best, include_pre) = choose(list, current, channel);
    let r = best.ok_or_else(|| Fetch::Offline("GitHub no indica ninguna versión publicada.".to_string()))?;
    let latest = r["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    let empty = Vec::new();
    Ok(UpdateInfo {
        newer: version_gt(&latest, current),
        rebuild: false,
        prerelease: r["prerelease"].as_bool().unwrap_or(false),
        channel: if include_pre { "beta" } else { "stable" }.to_string(),
        notes: r["body"].as_str().unwrap_or("").chars().take(4000).collect(),
        page: r["html_url"].as_str().unwrap_or("").to_string(),
        asset: pick_asset_for(ep, kind, r["assets"].as_array().unwrap_or(&empty)),
        latest,
        current: current.to_string(),
    })
}

fn check_at(ep: &Endpoints, channel: &str, current: &str, kind: Option<Kind>) -> Result<UpdateInfo, String> {
    // The manifest first, unless test versions were asked for.
    let manifest = if channel == "beta" {
        None
    } else {
        let url = format!("{}/{REPO}/releases/latest/download/pyx-update.json", ep.web);
        fetch(&url, "20", &["User-Agent: Pyx-updater"])
            .ok()
            .and_then(|body| from_manifest(ep, &body, current, kind))
    };
    if let Some(m) = &manifest {
        // It settles the matter unless this install is NEWER than the newest
        // stable release — a test version, whose updates only the API lists —
        // or it names no package for this system although one is installable.
        let tester = channel != "stable" && version_gt(current, &m.latest);
        let incomplete = m.newer && kind.is_some() && m.asset.is_none();
        if !tester && !incomplete {
            return Ok(manifest.unwrap());
        }
    }
    match from_api(ep, current, channel, kind) {
        Ok(info) => Ok(info),
        // The API refused or is unreachable: what the manifest said still holds.
        Err(e) => manifest.ok_or_else(|| e.message()),
    }
}

pub fn check(channel: &str) -> Result<UpdateInfo, String> {
    check_at(&Endpoints::github(), channel, env!("CARGO_PKG_VERSION"), platform_kind())
}

/// SHA-256 of a file, streamed.
fn sha256_of(path: &Path) -> Option<String> {
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = std::io::Read::read(&mut f, &mut buf).ok()?;
        if n == 0 { break; }
        h.update(&buf[..n]);
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Is this a package Pyx may install, and what must its SHA-256 be?
///
/// The digest is MANDATORY. GitHub computes the digest of every release
/// asset, so a missing one is an anomaly (an API change, a tampered answer),
/// not a normal state: the update is refused and the window offers the
/// release page instead.
fn verified_digest(ep: &Endpoints, asset: &Asset) -> Result<(Kind, String), String> {
    let kind = Kind::parse(&asset.kind).ok_or("Instalador no reconocido.")?;
    if !asset.url.starts_with(&ep.download_prefix())
        || !kind.matches(&asset.name)
        || asset.name.contains(['/', '\\'])
        || asset.name.starts_with('.')
    {
        return Err("Instalador no reconocido.".into());
    }
    match asset.sha256.as_deref().map(|h| h.trim().to_lowercase()) {
        Some(h) if h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()) => Ok((kind, h)),
        _ => Err("GitHub no ha publicado la huella SHA-256 de este instalador, así que Pyx no \
                  puede comprobar que la descarga es la auténtica y no lo instalará por su \
                  cuenta. Descárgalo desde la página de la versión."
            .into()),
    }
}

/// The package `download` verified, waiting for `launch`. Kept on this side
/// so the window never names the file to run: it can only ask for the one
/// that passed the checks.
static READY: std::sync::Mutex<Option<(Kind, PathBuf)>> = std::sync::Mutex::new(None);

/// Where a download waits to be installed: a folder of THIS user.
///
/// The system's temporary folder is per user on Windows and macOS, but on
/// Linux `/tmp` is shared: the second person to update on the same computer
/// found a `/tmp/pyx-update` that belonged to the first and could not write
/// in it. There it goes under the user's own cache folder.
fn work_dir() -> PathBuf {
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let cache = std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")));
        if let Some(c) = cache {
            return c.join("Pyx").join("update");
        }
    }
    // Windows: under %LOCALAPPDATA%\Pyx, not %TEMP%. Several antivirus
    // programs (Kaspersky among them) refuse to RUN a program from the
    // temporary folder: the installer was there, and «Actualizar» ended in
    // «Acceso denegado (os error 5)».
    #[cfg(windows)]
    {
        if let Some(l) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|p| p.is_absolute()) {
            return l.join("Pyx").join("update");
        }
    }
    std::env::temp_dir().join("pyx-update")
}

/// Download the package and verify it. Nothing is installed and Pyx stays
/// open: it is installed when Pyx closes, or when the user asks.
pub fn download(asset: Asset) -> Result<(), String> {
    download_at(&Endpoints::github(), &work_dir(), asset)
}

fn download_at(ep: &Endpoints, dir: &Path, asset: Asset) -> Result<(), String> {
    let (kind, want) = verified_digest(ep, &asset)?;
    if let Ok(mut g) = READY.lock() {
        *g = None;
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo preparar la carpeta de la descarga ({}): {e}", dir.display()))?;
    let file = dir.join(&asset.name);
    // Already here from an earlier session, and intact: nothing to download
    // again (the check is the same SHA-256 a fresh download would pass).
    if !(file.is_file() && sha256_of(&file).as_deref() == Some(want.as_str())) {
        // Whatever else is in the folder is an older version or a download
        // that never finished.
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
            }
        }
        // Into a `.part` file, renamed only once verified: a file with the
        // package's name is always a complete, checked package.
        let part = dir.join(format!("{}.part", asset.name));
        let target = part.to_string_lossy().to_string();
        // Bounded: `--speed-*` gives up on a transfer that has stopped moving
        // (under 1 KB/s for a minute) without punishing a slow but live one;
        // `--max-time` caps one attempt and `--retry-max-time` all of them.
        let mut c = Command::new("curl");
        c.args([
            "-fsSL",
            "--connect-timeout", "20",
            "--speed-limit", "1024", "--speed-time", "60",
            "--max-time", "1800",
            "--retry", "3", "--retry-max-time", "2400",
            "-H", "User-Agent: Pyx-updater",
            "-o", &target, &asset.url,
        ]);
        crate::quiet(&mut c);
        let out = c.output().map_err(|e| format!("No se pudo ejecutar curl: {e}"))?;
        if !out.status.success() {
            let _ = std::fs::remove_file(&part);
            return Err(format!(
                "No se pudo descargar la actualización. ¿Hay conexión a Internet?\n{}",
                String::from_utf8_lossy(&out.stderr).trim()
            )
            .trim()
            .to_string());
        }
        let size = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        if size == 0 || (asset.size > 0 && size != asset.size) {
            let _ = std::fs::remove_file(&part);
            return Err("La descarga está incompleta: inténtalo de nuevo.".into());
        }
        if sha256_of(&part).as_deref() != Some(want.as_str()) {
            let _ = std::fs::remove_file(&part);
            return Err("El paquete descargado no coincide con el publicado (SHA-256): no se ha instalado.".into());
        }
        if std::fs::rename(&part, &file).is_err() {
            // A file of that name still held by someone (an antivirus
            // scanning it, an installer left open): the package goes under a
            // name of its own instead of failing.
            let alt = dir.join(format!("{}-{}", std::process::id(), asset.name));
            std::fs::rename(&part, &alt)
                .or_else(|_| std::fs::copy(&part, &alt).map(|_| ()))
                .map_err(|e| format!("No se pudo guardar la actualización en {} ({}).", dir.display(), os_error(&e)))?;
            if let Ok(mut g) = READY.lock() {
                *g = Some((kind, alt));
            }
            return Ok(());
        }
    }
    if let Ok(mut g) = READY.lock() {
        *g = Some((kind, file));
    }
    Ok(())
}

/// The running `Pyx.app` (macOS), from the executable's path.
#[cfg(target_os = "macos")]
fn app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .map(|p| p.to_path_buf())
}

/// Install what `download` left ready. The caller closes Pyx right after.
/// `reopen`: open the new version once installed (false when the user was
/// closing Pyx anyway).
pub fn launch(reopen: bool) -> Result<(), String> {
    let (kind, file) = READY
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .filter(|(_, f)| f.is_file())
        .ok_or("No hay ninguna actualización descargada y comprobada.")?;
    // Settings, templates, theme… edited in the app's folder are copied to
    // the user folder first: the installer replaces the app's folder.
    crate::config::sync_all();
    let done = match kind {
        Kind::Nsis => install_nsis(&file, reopen),
        Kind::AppImage => install_appimage(&file, reopen),
        Kind::MacApp => install_mac_app(&file, reopen),
    };
    // It could not even start: the package is still good, keep it for the
    // next try instead of downloading it again.
    if done.is_err() && file.is_file() {
        if let Ok(mut g) = READY.lock() {
            *g = Some((kind, file));
        }
    }
    done
}

const NOT_HERE: &str = "Esta actualización es para otro sistema.";

/// An OS error with its code, the way the user can look it up.
fn os_error(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(c) => format!("{e} — código {c}"),
        None => e.to_string(),
    }
}

/// Run Tauri's NSIS installer (Windows).
///
/// «Acceso denegado» (error 5) and «el archivo está en uso» (32) come from an
/// antivirus that is still scanning the installer Pyx has just written, or
/// that will not let a program start one: the start is tried again for a few
/// seconds, then through the Windows shell (ShellExecute, the same as a double
/// click, which also asks for permission when the installation needs it,
/// error 740). Only if all of that fails does it say so, with the code and the
/// folder where the installer is, to open it by hand.
#[cfg(windows)]
fn install_nsis(file: &Path, reopen: bool) -> Result<(), String> {
    // /P: passive (progress only, no questions) · /UPDATE: an update, not a
    // first install · /R: reopen Pyx when done.
    let mut args = vec!["/P", "/UPDATE"];
    if reopen {
        args.push("/R");
    }
    let mut last = None;
    for attempt in 0..6 {
        match Command::new(file).args(&args).spawn() {
            Ok(_) => return Ok(()),
            Err(e) => {
                let code = e.raw_os_error();
                last = Some(e);
                if !matches!(code, Some(5) | Some(32) | Some(33)) || attempt == 5 {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(800 * (attempt + 1)));
            }
        }
    }
    // Through the shell: what a double click on the installer does.
    let quoted = |s: &str| format!("'{}'", s.replace('\'', "''"));
    let ps = format!(
        "Start-Process -FilePath {} -ArgumentList {}",
        quoted(&file.to_string_lossy()),
        quoted(&args.join(" "))
    );
    let mut c = Command::new("powershell");
    c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &ps]);
    crate::quiet(&mut c);
    if let Ok(out) = c.output() {
        if out.status.success() {
            return Ok(());
        }
    }
    let why = last.map(|e| os_error(&e)).unwrap_or_default();
    Err(format!(
        "Windows no dejó abrir el instalador ({why}). Suele ser el antivirus: ábrelo tú con doble clic, está en {}",
        file.display()
    ))
}
#[cfg(not(windows))]
fn install_nsis(_file: &Path, _reopen: bool) -> Result<(), String> {
    Err(NOT_HERE.into())
}
#[cfg(not(target_os = "linux"))]
fn install_appimage(_file: &Path, _reopen: bool) -> Result<(), String> {
    Err(NOT_HERE.into())
}
#[cfg(not(target_os = "macos"))]
fn install_mac_app(_file: &Path, _reopen: bool) -> Result<(), String> {
    Err(NOT_HERE.into())
}

/// Replace the running AppImage with the new one (Linux build only). Renaming over it is
/// atomic, and safe while it runs (the old file stays mounted until Pyx
/// exits).
#[cfg(target_os = "linux")]
fn install_appimage(file: &Path, reopen: bool) -> Result<(), String> {
    let target = PathBuf::from(std::env::var_os("APPIMAGE").ok_or("Pyx no se está ejecutando como AppImage.")?);
    let staged = target.with_extension("AppImage.new");
    std::fs::copy(file, &staged).map_err(|e| format!("No se pudo escribir junto a {}: {e}", target.display()))?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
    }
    if let Err(e) = std::fs::rename(&staged, &target) {
        let _ = std::fs::remove_file(&staged);
        return Err(format!("No se pudo sustituir {}: {e}", target.display()));
    }
    if reopen {
        let mut c = Command::new(&target);
        // The old AppImage's runtime variables must not leak into the new one.
        for k in ["APPIMAGE", "APPDIR", "ARGV0", "OWD"] {
            c.env_remove(k);
        }
        c.spawn().map_err(|e| format!("Actualizado, pero no se pudo volver a abrir: {e}"))?;
    }
    Ok(())
}

/// Unpack the new `Pyx.app` and swap it for the running one once Pyx has
/// exited (a bundle in use cannot be replaced from inside). A small shell
/// script waits for this process, moves the old bundle aside, puts the new
/// one in its place (and puts the old one back if that fails), and reopens.
/// Paths go to the script as arguments, never into its text.
#[cfg(target_os = "macos")]
fn install_mac_app(file: &Path, reopen: bool) -> Result<(), String> {
    let bundle = app_bundle().ok_or("No se encontró la aplicación Pyx.app en uso.")?;
    let unpack = work_dir().join("unpacked");
    let _ = std::fs::remove_dir_all(&unpack);
    std::fs::create_dir_all(&unpack).map_err(|e| e.to_string())?;
    let st = Command::new("tar")
        .arg("-xzf")
        .arg(file)
        .arg("-C")
        .arg(&unpack)
        .status()
        .map_err(|e| format!("No se pudo descomprimir la actualización: {e}"))?;
    if !st.success() {
        return Err("No se pudo descomprimir la actualización.".into());
    }
    let new_app = std::fs::read_dir(&unpack)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .ok_or("La actualización no contiene ninguna aplicación.")?;
    let script = r#"pid="$1"; old="$2"; new="$3"; reopen="$4"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
bak="$old.pyx-anterior"; rm -rf "$bak"
if mv "$old" "$bak"; then
  if mv "$new" "$old"; then rm -rf "$bak"; else mv "$bak" "$old"; fi
fi
if [ "$reopen" = "1" ]; then open "$old"; fi"#;
    Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("pyx-update")
        .arg(std::process::id().to_string())
        .arg(&bundle)
        .arg(&new_app)
        .arg(if reopen { "1" } else { "0" })
        .spawn()
        .map_err(|e| format!("No se pudo preparar la instalación: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests;
