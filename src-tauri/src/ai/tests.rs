use super::*;

#[test]
fn json_keeps_the_other_servers_and_settings() {
    let old = r#"{"theme":"dark","mcpServers":{"otro":{"command":"x"}}}"#;
    let t = json_with_pyx(Some(old), Format::Json("mcpServers"), Some(r"C:\Program Files\Pyx\Pyx.exe")).unwrap();
    let v: Value = serde_json::from_str(&t).unwrap();
    assert_eq!(v["theme"], "dark");
    assert_eq!(v["mcpServers"]["otro"]["command"], "x");
    assert_eq!(v["mcpServers"]["pyx"]["command"], r"C:\Program Files\Pyx\Pyx.exe");
    assert_eq!(v["mcpServers"]["pyx"]["args"][0], "--mcp-stdio");
    assert!(json_has_pyx(&t, Format::Json("mcpServers"), r"C:\Program Files\Pyx\Pyx.exe"));
    // Pyx installed somewhere else since: it has to be connected again
    assert!(!json_has_pyx(&t, Format::Json("mcpServers"), r"D:\Pyx.exe"));
    let gone = json_with_pyx(Some(&t), Format::Json("mcpServers"), None).unwrap();
    assert!(!gone.contains("pyx"));
    assert!(gone.contains("otro"));
    // VS Code's own key and type; Jan's «active»
    let vs: Value = serde_json::from_str(&json_with_pyx(None, Format::VsCode, Some("p")).unwrap()).unwrap();
    assert_eq!(vs["servers"]["pyx"]["type"], "stdio");
    let jan: Value = serde_json::from_str(&json_with_pyx(Some(""), Format::Jan, Some("p")).unwrap()).unwrap();
    assert_eq!(jan["mcpServers"]["pyx"]["active"], true);
    // a file that is not JSON is never overwritten
    assert!(json_with_pyx(Some("{ roto"), Format::Json("mcpServers"), Some("p")).is_err());
    assert!(json_with_pyx(Some("[1,2]"), Format::Json("mcpServers"), Some("p")).is_err());
}

#[test]
fn toml_replaces_only_pyx() {
    let old = "model = \"gpt-5\"\n\n[mcp_servers.pyx]\ncommand = \"viejo\"\nargs = []\n\n[mcp_servers.pyx.env]\nA = \"1\"\n\n[mcp_servers.otro]\ncommand = \"x\"\n";
    let t = toml_with_pyx(old, r"C:\Pyx\Pyx.exe");
    assert!(t.contains("model = \"gpt-5\""));
    assert!(t.contains("[mcp_servers.otro]\ncommand = \"x\""));
    assert!(!t.contains("viejo") && !t.contains("A = \"1\""));
    assert!(t.contains("command = \"C:\\\\Pyx\\\\Pyx.exe\""));
    assert_eq!(t.matches("[mcp_servers.pyx]").count(), 1);
    assert!(toml_has_pyx(&t, r"C:\Pyx\Pyx.exe"));
    let gone = toml_without_pyx(&t);
    assert!(!gone.contains("mcp_servers.pyx"));
    // written in other ways, it is still Pyx's table: two would break the file
    for head in ["[mcp_servers.pyx] # mío", "[mcp_servers.\"pyx\"]", "[ mcp_servers . pyx ]"] {
        assert_eq!(toml_with_pyx(&format!("{head}\ncommand = \"v\"\n"), "p"), toml_with_pyx("", "p"), "{head}");
    }
    assert!(gone.contains("[mcp_servers.otro]"));
    assert_eq!(toml_with_pyx("", "p"), "[mcp_servers.pyx]\ncommand = \"p\"\nargs = [\"--mcp-stdio\"]\n");
}

#[test]
fn a_configuration_keeps_its_permissions_and_is_never_lost() {
    let dir = std::env::temp_dir().join(format!("pyx-ai-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("c.json");
    let c = Client { id: "x", files: vec![file.clone()], format: Format::Json("mcpServers"), installed: true, launch: Launch::None, restart: None };
    // a byte-order mark (Windows editors write it) is not an error
    std::fs::write(&file, "\u{feff}{\"clave\":\"s\"}").unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    set_pyx(&c, true).unwrap();
    assert!(connected(&c));
    assert!(std::fs::read_to_string(&file).unwrap().contains("clave"));
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&file).unwrap().permissions()) & 0o777, 0o600);
    // not UTF-8: it cannot be read, so it is not replaced
    std::fs::write(&file, [b'{', 0xff, b'}']).unwrap();
    assert!(set_pyx(&c, true).is_err());
    assert_eq!(std::fs::read(&file).unwrap(), [b'{', 0xff, b'}']);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn only_the_models_that_can_chat() {
    assert_eq!(model_ids(r#"{"object":"list","data":[{"id":"nomic-embed-text"},{"id":"qwen3:8b"},{"id":"llama3.1"}]}"#), vec!["qwen3:8b", "llama3.1"]);
    assert_eq!(model_ids(r#"{"models":[{"name":"gemma3:4b"}]}"#), vec!["gemma3:4b"]);
    assert!(model_ids("<html>").is_empty());
}

/// A server that answers each connection with the next of `answers`.
fn server(answers: Vec<String>) -> String {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for a in answers {
            let (mut s, _) = l.accept().unwrap();
            let _ = s.read(&mut [0u8; 4096]);
            // in small pieces: lines and characters come cut
            for piece in a.as_bytes().chunks(7) {
                let _ = s.write_all(piece);
                let _ = s.flush();
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    });
    base
}
fn answer(status: &str, kind: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len())
}

#[test]
fn asks_for_the_models_and_says_why_not() {
    let base = server(vec![
        answer("200 OK", "application/json", r#"{"data":[{"id":"modelo-a"}]}"#),
        answer("401 Unauthorized", "application/json", "{}"),
        answer("200 OK", "text/html", "<html>"),
    ]);
    let ask = |b: &str| tauri::async_runtime::block_on(models(b, "k", Duration::from_secs(5)));
    assert_eq!(ask(&base).unwrap(), vec!["modelo-a"]);
    assert_eq!(ask(&base).unwrap_err().0, 401);
    assert_eq!(ask(&base).unwrap_err().0, 404);
    let (status, why) = ask("http://127.0.0.1:1/v1").unwrap_err();
    assert!(status == 0 && why.contains("127.0.0.1:1"), "{why}");
    assert!(ask("no es una url").unwrap_err().1.contains("no es válida"));
}

#[test]
fn a_streamed_answer_comes_line_by_line() {
    let sse = "data: {\"a\":\"ñandú €\"}\n\ndata: {\"b\":1}\r\n\r\ndata: [DONE]"; // no last newline
    let base = server(vec![answer("200 OK", "text/event-stream", sse), answer("200 OK", "application/x-ndjson", "{\"a\":1}\n{\"b\":2}\n"), answer("400 Bad Request", "text/event-stream", "no")]);
    let ask = || {
        let mut lines = vec![];
        let res = tauri::async_runtime::block_on(post(&base, &HashMap::new(), "{}".into(), |l| {
            if !l.is_empty() {
                lines.push(l.to_string());
            }
        }))
        .unwrap();
        (res, lines)
    };
    assert_eq!(ask(), ((200, String::new()), vec!["data: {\"a\":\"ñandú €\"}".to_string(), "data: {\"b\":1}".into(), "data: [DONE]".into()]));
    assert_eq!(ask().1, vec!["{\"a\":1}", "{\"b\":2}"]);
    assert_eq!(ask(), ((400, "no".into()), vec![]));
}
