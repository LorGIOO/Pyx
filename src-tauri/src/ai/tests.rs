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
    assert!(json_has_pyx(&t, Format::Json("mcpServers")));
    let gone = json_with_pyx(Some(&t), Format::Json("mcpServers"), None).unwrap();
    assert!(!json_has_pyx(&gone, Format::Json("mcpServers")));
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
    assert!(toml_has_pyx(&t));
    let gone = toml_without_pyx(&t);
    assert!(!toml_has_pyx(&gone));
    assert!(gone.contains("[mcp_servers.otro]"));
    assert_eq!(toml_with_pyx("", "p"), "[mcp_servers.pyx]\ncommand = \"p\"\nargs = [\"--mcp-stdio\"]\n");
}

#[test]
fn urls_and_model_lists() {
    assert_eq!(split_url("http://127.0.0.1:11434/v1/chat/completions").unwrap(), ("127.0.0.1".into(), 11434, "/v1/chat/completions".into()));
    assert_eq!(split_url("http://localhost/v1").unwrap(), ("localhost".into(), 80, "/v1".into()));
    assert_eq!(split_url("http://[::1]:1234/x").unwrap(), ("::1".into(), 1234, "/x".into()));
    assert!(split_url("https://api.openai.com/v1").is_err());
    assert_eq!(model_ids(r#"{"object":"list","data":[{"id":"qwen3:8b"},{"id":"llama3.1"}]}"#), vec!["qwen3:8b", "llama3.1"]);
    assert_eq!(model_ids(r#"{"models":[{"name":"gemma3:4b"}]}"#), vec!["gemma3:4b"]);
}

#[test]
fn a_local_server_is_found_and_streams() {
    use std::net::TcpListener;
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for s in l.incoming().take(1).flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            while r.read_line(&mut line).unwrap_or(0) > 2 {
                line.clear();
            }
            let body = r#"{"data":[{"id":"modelo-a"}]}"#;
            let mut w = s;
            write!(w, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n{:x}\r\n{body}\r\n0\r\n\r\n", body.len()).unwrap();
        }
    });
    let v = probe_local(vec![format!("http://127.0.0.1:{port}/v1")]);
    let found = v.as_array().unwrap().iter().find(|x| x["base"].as_str().unwrap().contains(&port.to_string())).cloned().unwrap();
    assert_eq!(found["models"][0], "modelo-a");
}
