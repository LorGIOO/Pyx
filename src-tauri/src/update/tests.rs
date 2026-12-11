use super::*;

#[test]
fn versions_compare_numerically() {
    assert!(version_gt("1.6.10", "1.6.9"));
    assert!(version_gt("v2.0.0", "1.9.9"));
    assert!(!version_gt("1.6.5", "1.6.5"));
    assert!(!version_gt("1.6.4", "1.6.5"));
}

fn gh() -> Endpoints {
    Endpoints::github()
}

fn rel(tag: &str, pre: bool, draft: bool) -> serde_json::Value {
    serde_json::json!({ "tag_name": tag, "prerelease": pre, "draft": draft })
}

/// A stable install never gets a test version; a test install keeps
/// following the newest release (test or stable); drafts never count.
#[test]
fn the_channel_follows_what_is_installed() {
    let list = vec![
        rel("v2.0.3", true, true), // draft: never
        rel("v2.0.2", true, false),
        rel("v2.0.1", true, false),
        rel("v2.0.0", false, false),
    ];
    let tag = |r: Option<&serde_json::Value>| r.map(|r| r["tag_name"].as_str().unwrap().to_string());
    // Installed 2.0.0 (stable): stays on stable.
    let (r, pre) = choose(&list, "2.0.0", "auto");
    assert_eq!((tag(r).as_deref(), pre), (Some("v2.0.0"), false));
    // Installed 2.0.1 (a pre-release): gets 2.0.2. This is what failed.
    let (r, pre) = choose(&list, "2.0.1", "auto");
    assert_eq!((tag(r).as_deref(), pre), (Some("v2.0.2"), true));
    // Forced channels.
    assert_eq!(tag(choose(&list, "2.0.0", "beta").0).as_deref(), Some("v2.0.2"));
    assert_eq!(tag(choose(&list, "2.0.1", "stable").0).as_deref(), Some("v2.0.0"));
    // A stable release newer than the test versions wins for testers too.
    let mut l2 = list.clone();
    l2.insert(0, rel("v2.1.0", false, false));
    assert_eq!(tag(choose(&l2, "2.0.1", "auto").0).as_deref(), Some("v2.1.0"));
}

/// A package is only ever installed with a SHA-256 to check it against:
/// no digest, a malformed one, a foreign URL or a wrong name all stop
/// before any download.
#[test]
fn the_same_version_built_again_is_an_update() {
    let ep = gh();
    let m = br#"{"version":"2.4.1","build":200,"assets":[]}"#;
    let same = from_manifest_at(&ep, m, "2.4.1", None, 100).unwrap();
    assert!(same.newer && same.rebuild);
    let own = from_manifest_at(&ep, m, "2.4.1", None, 200).unwrap();
    assert!(!own.newer && !own.rebuild);
    // a build that does not know its number never sees its own version as new
    let unknown = from_manifest_at(&ep, m, "2.4.1", None, 0).unwrap();
    assert!(!unknown.newer);
    // and without a build number in the manifest, the version decides
    let old = from_manifest_at(&ep, br#"{"version":"2.4.1","assets":[]}"#, "2.4.1", None, 100).unwrap();
    assert!(!old.newer);
}

#[test]
fn a_package_without_a_valid_digest_is_refused() {
    let good = Asset {
        name: "Pyx_1.7.0_x64-setup.exe".into(),
        url: "https://github.com/LorGIOO/Pyx/releases/download/v1.7.0/Pyx_1.7.0_x64-setup.exe".into(),
        size: 3,
        sha256: Some("AB".repeat(32)),
        kind: "nsis".into(),
    };
    assert_eq!(verified_digest(&gh(), &good).unwrap(), (Kind::Nsis, "ab".repeat(32)));
    let none = Asset { sha256: None, ..good.clone() };
    assert!(verified_digest(&gh(), &none).unwrap_err().contains("SHA-256"));
    let short = Asset { sha256: Some("abcd".into()), ..good.clone() };
    assert!(verified_digest(&gh(), &short).is_err());
    let not_hex = Asset { sha256: Some("zz".repeat(32)), ..good.clone() };
    assert!(verified_digest(&gh(), &not_hex).is_err());
    let foreign = Asset { url: "https://evil.example/Pyx_1.7.0_x64-setup.exe".into(), ..good.clone() };
    assert_eq!(verified_digest(&gh(), &foreign).unwrap_err(), "Instalador no reconocido.");
    let traversal = Asset { name: "..\\Pyx_x64-setup.exe".into(), ..good.clone() };
    assert!(verified_digest(&gh(), &traversal).is_err());
    let wrong_kind = Asset { kind: "mac-app".into(), ..good.clone() };
    assert!(verified_digest(&gh(), &wrong_kind).is_err());
    let unknown = Asset { kind: "script".into(), ..good.clone() };
    assert!(verified_digest(&gh(), &unknown).is_err());
    // The refusal happens before the network is touched.
    assert!(download(none).is_err());
}

#[test]
fn each_system_picks_its_own_package_of_this_repository() {
    let base = "https://github.com/LorGIOO/Pyx/releases/download/v2.0.2/";
    let assets = serde_json::json!([
        {"name": "Pyx_2.0.2_x64_en-US.msi", "browser_download_url": format!("{base}Pyx_2.0.2_x64_en-US.msi"), "size": 1},
        {"name": "Pyx_2.0.2_x64-setup.exe", "browser_download_url": "https://evil.example/Pyx_2.0.2_x64-setup.exe", "size": 2},
        {"name": "Pyx_2.0.2_x64-setup.exe", "browser_download_url": format!("{base}Pyx_2.0.2_x64-setup.exe"), "size": 3, "digest": "sha256:ABCD"},
        {"name": "Pyx_universal.app.tar.gz", "browser_download_url": format!("{base}Pyx_universal.app.tar.gz"), "size": 4, "digest": "sha256:01"},
        {"name": "Pyx_2.0.2_universal.dmg", "browser_download_url": format!("{base}Pyx_2.0.2_universal.dmg"), "size": 5},
        {"name": "Pyx_2.0.2_amd64.AppImage", "browser_download_url": format!("{base}Pyx_2.0.2_amd64.AppImage"), "size": 6, "digest": "sha256:02"},
        {"name": "Pyx_2.0.2_amd64.deb", "browser_download_url": format!("{base}Pyx_2.0.2_amd64.deb"), "size": 7}
    ]);
    let a = assets.as_array().unwrap();
    let w = pick_asset_for(&gh(), Some(Kind::Nsis), a).unwrap();
    assert_eq!((w.size, w.sha256.as_deref(), w.kind.as_str()), (3, Some("abcd"), "nsis"));
    let m = pick_asset_for(&gh(), Some(Kind::MacApp), a).unwrap();
    assert_eq!((m.size, m.kind.as_str()), (4, "mac-app"));
    if !cfg!(target_arch = "aarch64") {
        let l = pick_asset_for(&gh(), Some(Kind::AppImage), a).unwrap();
        assert_eq!((l.size, l.kind.as_str()), (6, "appimage"));
    }
    // A .deb/.rpm install: nothing to install by itself (page instead).
    assert!(pick_asset_for(&gh(), None, a).is_none());
}

#[test]
fn sha256_of_a_file() {
    let p = std::env::temp_dir().join(format!("pyx-sha-{}", std::process::id()));
    std::fs::write(&p, b"abc").unwrap();
    assert_eq!(
        sha256_of(&p).unwrap(),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    let _ = std::fs::remove_file(&p);
}

// ---- against a local server standing in for GitHub ---------------------

use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

/// A tiny HTTP server: `routes(path)` gives `(status, body)`. Returns its
/// address and the list of paths it was asked for.
fn serve(routes: impl Fn(&str) -> (u16, Vec<u8>) + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            log.lock().unwrap().push(path.clone());
            let (code, body) = routes(&path);
            let _ = write!(s, "HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = s.write_all(&body);
        }
    });
    (addr, seen)
}

fn at(addr: &str) -> Endpoints {
    Endpoints { api: addr.to_string(), web: addr.to_string() }
}

const MANIFEST: &str = r#"{"version":"2.1.0","notes":"n","assets":[
    {"name":"Pyx_2.1.0_x64-setup.exe","size":3,"sha256":"BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"},
    {"name":"Pyx_2.1.0_amd64.AppImage","size":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}]}"#;

fn api_list() -> String {
    serde_json::json!([
        {"tag_name": "v2.1.1", "prerelease": true, "draft": false, "html_url": "p", "body": "", "assets": []},
        {"tag_name": "v2.1.0", "prerelease": false, "draft": false, "html_url": "p", "body": "", "assets": []}
    ])
    .to_string()
}

/// A stable install is answered by the manifest alone: the API — and its
/// 60 requests an hour per address — is never touched.
#[test]
fn a_stable_install_never_asks_the_api() {
    let (addr, seen) = serve(|p| {
        if p.ends_with("/releases/latest/download/pyx-update.json") { (200, MANIFEST.as_bytes().to_vec()) } else { (500, vec![]) }
    });
    let info = check_at(&at(&addr), "auto", "2.0.0", Some(Kind::Nsis)).unwrap();
    assert!(info.newer);
    assert_eq!((info.latest.as_str(), info.channel.as_str(), info.prerelease), ("2.1.0", "stable", false));
    let a = info.asset.unwrap();
    // The URL is built from the tag and the name, under this repository.
    assert_eq!(a.url, format!("{addr}/LorGIOO/Pyx/releases/download/v2.1.0/Pyx_2.1.0_x64-setup.exe"));
    assert_eq!(a.sha256.as_deref(), Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
    assert_eq!(info.page, format!("{addr}/LorGIOO/Pyx/releases/tag/v2.1.0"));
    assert!(seen.lock().unwrap().iter().all(|p| !p.starts_with("/repos/")), "the API was asked");
    // Up to date: also without the API.
    let same = check_at(&at(&addr), "auto", "2.1.0", Some(Kind::Nsis)).unwrap();
    assert!(!same.newer);
    // A .deb install (nothing installable by itself) still learns of it.
    let deb = check_at(&at(&addr), "stable", "2.0.0", None).unwrap();
    assert!(deb.newer && deb.asset.is_none());
}

/// The API refusing (rate limit) does not break a stable install, and
/// when there is nothing else to go by the message says what happened.
#[test]
fn a_rate_limited_api_is_said_in_words_and_survived() {
    // Releases older than the manifest: 404 there, 403 from the API.
    let (addr, _) = serve(|p| (if p.ends_with("pyx-update.json") { 404 } else { 403 }, b"{\"message\":\"API rate limit exceeded\"}".to_vec()));
    let err = check_at(&at(&addr), "auto", "2.0.0", Some(Kind::Nsis)).err().unwrap();
    assert!(err.contains("limitado"), "{err}");
    assert!(!err.contains("conexión a Internet"), "{err}");
    // A tester (newer than the newest stable) with the API refusing: the
    // manifest's answer stands — no error, nothing newer.
    let (addr, _) = serve(|p| if p.ends_with("pyx-update.json") { (200, MANIFEST.as_bytes().to_vec()) } else { (429, vec![]) });
    let info = check_at(&at(&addr), "auto", "2.1.1", Some(Kind::Nsis)).unwrap();
    assert!(!info.newer);
    // Nothing listening at all: that IS a connection problem.
    let dead = Endpoints { api: "http://127.0.0.1:9".into(), web: "http://127.0.0.1:9".into() };
    assert!(check_at(&dead, "auto", "2.0.0", Some(Kind::Nsis)).err().unwrap().contains("conexión"));
}

/// Test versions come from the API: a tester, or the «beta» channel.
#[test]
fn test_versions_are_listed_by_the_api() {
    let (addr, seen) = serve(|p| {
        if p.ends_with("pyx-update.json") { (200, MANIFEST.as_bytes().to_vec()) }
        else if p.starts_with("/repos/LorGIOO/Pyx/releases") { (200, api_list().into_bytes()) }
        else { (404, vec![]) }
    });
    // «beta»: straight to the API.
    let b = check_at(&at(&addr), "beta", "2.1.0", Some(Kind::Nsis)).unwrap();
    assert_eq!((b.latest.as_str(), b.prerelease), ("2.1.1", true));
    assert!(seen.lock().unwrap().iter().all(|p| !p.ends_with("pyx-update.json")));
    // No manifest in the release (every release before this one): the API.
    let (addr, _) = serve(|p| if p.starts_with("/repos/") { (200, api_list().into_bytes()) } else { (404, b"Not Found".to_vec()) });
    let old = check_at(&at(&addr), "auto", "2.0.0", Some(Kind::Nsis)).unwrap();
    assert_eq!(old.latest, "2.1.0");
}

/// A manifest cannot send the download anywhere else, whatever it says.
#[test]
fn a_manifest_cannot_redirect_the_download() {
    let ep = gh();
    let evil = br#"{"version":"9.9.9","assets":[
        {"name":"../../evil_x64-setup.exe","sha256":"aa","url":"https://evil.example/x.exe"},
        {"name":"Pyx_9.9.9_x64-setup.exe","sha256":"bb","url":"https://evil.example/x.exe","browser_download_url":"https://evil.example/x.exe"}]}"#;
    let info = from_manifest(&ep, evil, "2.0.0", Some(Kind::Nsis)).unwrap();
    let a = info.asset.unwrap();
    assert_eq!(a.url, "https://github.com/LorGIOO/Pyx/releases/download/v9.9.9/Pyx_9.9.9_x64-setup.exe");
    // A version that is not a version, or not JSON: no manifest at all.
    assert!(from_manifest(&ep, br#"{"version":"1.0/../x"}"#, "2.0.0", Some(Kind::Nsis)).is_none());
    assert!(from_manifest(&ep, b"<html>Not Found</html>", "2.0.0", Some(Kind::Nsis)).is_none());
}

/// Download → verify → ready; a wrong hash or a cut download leaves
/// nothing behind; a package already downloaded is not fetched again.
#[test]
fn a_download_is_verified_and_reused() {
    let (addr, seen) = serve(|p| {
        if p.ends_with("/Pyx_2.1.0_x64-setup.exe") { (200, b"abc".to_vec()) }
        else if p.ends_with("/Pyx_2.1.1_x64-setup.exe") { (200, b"abd".to_vec()) }
        else { (404, vec![]) }
    });
    let ep = at(&addr);
    let dir = std::env::temp_dir().join(format!("pyx-upd-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let asset = |v: &str, size: u64| Asset {
        name: format!("Pyx_{v}_x64-setup.exe"),
        url: format!("{addr}/LorGIOO/Pyx/releases/download/v{v}/Pyx_{v}_x64-setup.exe"),
        size,
        sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into()),
        kind: "nsis".into(),
    };
    // The right bytes.
    download_at(&ep, &dir, asset("2.1.0", 3)).unwrap();
    let file = dir.join("Pyx_2.1.0_x64-setup.exe");
    assert_eq!(std::fs::read(&file).unwrap(), b"abc");
    assert_eq!(READY.lock().unwrap().clone(), Some((Kind::Nsis, file.clone())));
    // Asked again (Pyx restarted): no second download.
    let before = seen.lock().unwrap().len();
    download_at(&ep, &dir, asset("2.1.0", 3)).unwrap();
    assert_eq!(seen.lock().unwrap().len(), before);
    // Other bytes under the published hash: refused, nothing kept, and
    // the older package is gone too (one version at a time).
    let err = download_at(&ep, &dir, asset("2.1.1", 3)).unwrap_err();
    assert!(err.contains("SHA-256"), "{err}");
    assert!(READY.lock().unwrap().is_none());
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    // A size that does not match what was announced.
    assert!(download_at(&ep, &dir, asset("2.1.0", 99)).unwrap_err().contains("incompleta"));
    // A package that is not there.
    assert!(download_at(&ep, &dir, asset("2.0.9", 3)).unwrap_err().contains("descargar"));
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}
