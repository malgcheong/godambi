//! 「원격 접속」: 이 데몬을 Tailscale 로 다른 기기(휴대폰, 다른 컴퓨터)에 연다.
//!
//! 데몬은 `127.0.0.1` 에만 붙어 있고, `tailscale serve` 가 Tailscale 망 안에서만 보이는 HTTPS 주소를
//! 이 포트로 이어 준다. 그 주소를 허용 출처(설정 파일과 돌고 있는 데몬 모두)에 넣어야 WebSocket 이 붙는다.
//!
//! 돌리는 명령은 정해져 있다: `tailscale version`, `status --json`, `serve status --json`,
//! `serve --bg --https=<포트> http://127.0.0.1:<데몬 포트>`, `serve --https=<포트> off`.
//! 로그인(`tailscale login`)은 「AI 연결」 의 로그인 일(`connect_job.rs`)로 돌린다.
//! 깔기는 운영체제 권한이 필요해서 내려받기 주소로 안내한다.

use crate::member::Shared;
use anyhow::{Result, bail};
use nh_proto::{RemoteActionKind, RemoteInfo, RemotePeer, ServerMsg};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

/// 「AI 연결」 로그인 일에서 Tailscale 을 가리키는 이름.
pub const JOB_ID: &str = "tailscale";
pub const INSTALL_URL: &str = "https://tailscale.com/download";
/// 상태를 묻는 명령 하나를 기다리는 시간.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
/// `serve` 를 기다리는 시간. 망에서 HTTPS 가 꺼져 있으면 켜는 주소를 내고 멈춰 있으므로 오래 기다리지 않는다.
const SERVE_TIMEOUT: Duration = Duration::from_secs(20);
/// 새로 열 때 고르는 HTTPS 포트(앞에서부터 비어 있는 것).
const PORTS: [u16; 6] = [443, 8443, 9444, 9445, 9446, 10443];

/// Tailscale CLI 를 찾는다. PATH 에 없으면 운영체제별 기본 자리를 본다(macOS 앱은 CLI 를 앱 안에 둔다).
pub fn find_tailscale() -> Option<PathBuf> {
    if let Some(found) = crate::connect::find_tool("tailscale") {
        return Some(found);
    }
    let fixed: &[&str] = if cfg!(target_os = "macos") {
        &["/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
    } else if cfg!(windows) {
        &[r"C:\Program Files\Tailscale\tailscale.exe", r"C:\Program Files (x86)\Tailscale\tailscale.exe"]
    } else {
        &["/usr/bin/tailscale", "/usr/sbin/tailscale"]
    };
    fixed.iter().map(PathBuf::from).find(|p| p.is_file())
}

/// 지금 상태를 잰다.
pub async fn probe(shared: &Arc<Shared>) -> RemoteInfo {
    let mut info = RemoteInfo { install_url: INSTALL_URL.into(), ..Default::default() };
    let Some(path) = find_tailscale() else { return info };
    info.installed = true;
    match run(&path, &["version"], PROBE_TIMEOUT).await {
        Ok((_, out)) => info.version = out.lines().next().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()),
        Err(e) => info.problem = Some(e),
    }
    // 꺼져 있거나 로그인 전이어도 JSON 은 나온다(끝 코드는 0 이 아닐 수 있다).
    match run(&path, &["status", "--json"], PROBE_TIMEOUT).await {
        Ok((_, out)) => read_status(&out, &mut info),
        Err(e) => {
            info.problem.get_or_insert(e);
        }
    }
    if info.logged_in == Some(true) {
        if let Ok((_, out)) = run(&path, &["serve", "status", "--json"], PROBE_TIMEOUT).await {
            info.url = served_url(&out, shared.port).map(|(url, _)| url);
        }
    }
    info.allowed = info.url.as_deref().is_some_and(|url| shared.web.allowed_origins.contains(url));
    info
}

/// 켜거나 끄고, 새 상태를 모든 화면에 보낸다.
pub async fn act(shared: &Arc<Shared>, action: RemoteActionKind) -> Result<()> {
    let Some(path) = find_tailscale() else { bail!("Tailscale이 설치되어 있지 않아요. 먼저 설치해 주세요: {INSTALL_URL}") };
    let (_, status) = run(&path, &["status", "--json"], PROBE_TIMEOUT).await.map_err(anyhow::Error::msg)?;
    let mut info = RemoteInfo::default();
    read_status(&status, &mut info);
    if info.logged_in != Some(true) {
        bail!("Tailscale에 먼저 로그인해 주세요");
    }
    let (_, serve) = run(&path, &["serve", "status", "--json"], PROBE_TIMEOUT).await.map_err(anyhow::Error::msg)?;
    let served = served_url(&serve, shared.port);
    match action {
        RemoteActionKind::Enable => {
            let url = match served {
                Some((url, _)) => url,
                None => {
                    let Some(host) = info.host.clone() else { bail!("Tailscale이 이 기기 이름을 알려 주지 않았어요") };
                    let Some(port) = PORTS.into_iter().find(|p| !port_taken(&serve, *p)) else {
                        bail!("Tailscale에서 열 HTTPS 포트가 남아 있지 않아요");
                    };
                    let https = format!("--https={port}");
                    let target = format!("http://127.0.0.1:{}", shared.port);
                    let (ok, out) = run(&path, &["serve", "--bg", &https, &target], SERVE_TIMEOUT).await.map_err(anyhow::Error::msg)?;
                    if !ok {
                        bail!("{}", serve_failure(&out));
                    }
                    origin_of(&host, port)
                }
            };
            shared.web.allowed_origins.add(&url);
            crate::config::set_allowed_origin(&shared.data_dir, &url, true)?;
            tracing::info!(%url, "원격 접속을 켰어요");
        }
        RemoteActionKind::Disable => {
            let Some((url, port)) = served else { bail!("원격 접속이 켜져 있지 않아요") };
            let https = format!("--https={port}");
            let (ok, out) = run(&path, &["serve", &https, "off"], SERVE_TIMEOUT).await.map_err(anyhow::Error::msg)?;
            if !ok {
                bail!("원격 접속을 끄지 못했어요: {}", out.trim());
            }
            shared.web.allowed_origins.remove(&url);
            crate::config::set_allowed_origin(&shared.data_dir, &url, false)?;
            tracing::info!(%url, "원격 접속을 껐어요");
        }
    }
    let info = probe(shared).await;
    shared.broadcast(ServerMsg::Remote { info });
    Ok(())
}

/// `tailscale status --json` 에서 상태·이 기기 이름·다른 기기를 읽는다. 계정(메일)은 읽지 않는다.
fn read_status(out: &str, info: &mut RemoteInfo) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(out) else { return };
    let state = value.get("BackendState").and_then(|v| v.as_str()).map(str::to_owned);
    info.logged_in = state.as_deref().map(|s| s == "Running");
    info.state = state;
    let host = |node: &serde_json::Value| {
        node.get("DNSName").and_then(|v| v.as_str()).map(|s| s.trim_end_matches('.').to_owned()).filter(|s| !s.is_empty())
    };
    info.host = value.get("Self").and_then(host);
    let mut peers: Vec<RemotePeer> = value
        .get("Peer")
        .and_then(|v| v.as_object())
        .into_iter()
        .flat_map(|map| map.values())
        .filter_map(|peer| {
            Some(RemotePeer {
                name: peer.get("HostName").and_then(|v| v.as_str()).unwrap_or_default().to_owned(),
                host: host(peer)?,
                os: peer.get("OS").and_then(|v| v.as_str()).unwrap_or_default().to_owned(),
                online: peer.get("Online").and_then(|v| v.as_bool()).unwrap_or(false),
            })
        })
        .collect();
    peers.sort_by(|a, b| b.online.cmp(&a.online).then_with(|| a.host.cmp(&b.host)));
    info.peers = peers;
}

/// `tailscale serve status --json` 에서 데몬 포트로 이어지는 주소와 그 HTTPS 포트를 찾는다.
fn served_url(out: &str, daemon_port: u16) -> Option<(String, u16)> {
    let value: serde_json::Value = serde_json::from_str(out).ok()?;
    let targets = [format!("http://127.0.0.1:{daemon_port}"), format!("http://localhost:{daemon_port}")];
    value.get("Web")?.as_object()?.iter().find_map(|(host_port, site)| {
        let proxy = site.get("Handlers")?.get("/")?.get("Proxy")?.as_str()?.trim_end_matches('/');
        if !targets.iter().any(|t| t == proxy) {
            return None;
        }
        let (host, port) = host_port.rsplit_once(':')?;
        let port: u16 = port.parse().ok()?;
        Some((origin_of(host, port), port))
    })
}

/// 이 HTTPS 포트를 이미 무언가가 쓰고 있는가.
fn port_taken(serve_json: &str, port: u16) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(serve_json) else { return false };
    value.get("TCP").and_then(|tcp| tcp.get(port.to_string())).is_some()
}

/// 브라우저가 보내는 `Origin` 꼴. https 기본 포트는 붙지 않는다.
fn origin_of(host: &str, port: u16) -> String {
    if port == 443 { format!("https://{host}") } else { format!("https://{host}:{port}") }
}

/// `serve` 가 실패했거나 멈춰 있을 때의 설명. 망에서 HTTPS 를 켜라는 안내면 그 주소를 앞에 둔다.
fn serve_failure(out: &str) -> String {
    let url = out.split_whitespace().find(|w| w.starts_with("https://login.tailscale.com/"));
    match url {
        Some(url) => format!("Tailscale 관리 화면에서 HTTPS 인증서를 켜 주세요: {url} (켠 뒤 다시 눌러 주세요)"),
        None if out.trim().is_empty() => "tailscale serve가 답하지 않았어요".into(),
        None => format!("tailscale serve가 실패했어요: {}", out.trim().chars().take(400).collect::<String>()),
    }
}

/// 명령을 돌려 (성공했는지, stdout+stderr) 를 돌려준다. 시간을 넘기면 그때까지의 출력을 실패로 돌려준다.
async fn run(path: &Path, args: &[&str], timeout: Duration) -> Result<(bool, String), String> {
    let mut command = Command::new(path);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|e| format!("`{}` 명령을 실행하지 못했어요: {e}", path.display()))?;
    let mut stdout = child.stdout.take().expect("stdout");
    let mut stderr = child.stderr.take().expect("stderr");
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let work = async {
        let _ = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err));
        child.wait().await
    };
    let status = tokio::time::timeout(timeout, work).await;
    let text = format!("{}{}", String::from_utf8_lossy(&out), String::from_utf8_lossy(&err));
    match status {
        Ok(Ok(status)) => Ok((status.success(), text)),
        Ok(Err(e)) => Err(format!("`{}` 명령이 실패했어요: {e}", path.display())),
        // 멈춘 명령은 kill_on_drop 으로 끝난다. 그때까지의 출력(HTTPS 켜는 주소 등)을 돌려준다.
        Err(_) => Ok((false, text)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATUS: &str = r#"{
        "BackendState": "Running",
        "Self": {"HostName": "Mac mini", "DNSName": "macmini.tail1234.ts.net.", "OS": "macOS"},
        "User": {"1": {"LoginName": "x@example.com"}},
        "Peer": {
            "a": {"HostName": "phone", "DNSName": "phone.tail1234.ts.net.", "OS": "iOS", "Online": false},
            "b": {"HostName": "laptop", "DNSName": "laptop.tail1234.ts.net.", "OS": "windows", "Online": true},
            "c": {"HostName": "nameless", "DNSName": "", "OS": "linux", "Online": true}
        }
    }"#;

    const SERVE: &str = r#"{
        "TCP": {"9443": {"HTTPS": true}, "9444": {"HTTPS": true}},
        "Web": {
            "macmini.tail1234.ts.net:9443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8090"}}},
            "macmini.tail1234.ts.net:9444": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:47610"}}}
        }
    }"#;

    #[test]
    fn 상태에서_이름과_기기를_읽고_메일은_읽지_않는다() {
        let mut info = RemoteInfo::default();
        read_status(STATUS, &mut info);
        assert_eq!(info.logged_in, Some(true));
        assert_eq!(info.host.as_deref(), Some("macmini.tail1234.ts.net"));
        // 이름 없는 기기는 빼고, 켜진 기기가 앞에 온다.
        let hosts: Vec<_> = info.peers.iter().map(|p| (p.host.as_str(), p.online)).collect();
        assert_eq!(hosts, [("laptop.tail1234.ts.net", true), ("phone.tail1234.ts.net", false)]);
        assert!(!format!("{info:?}").contains("example.com"));

        let mut info = RemoteInfo::default();
        read_status(r#"{"BackendState": "NeedsLogin", "Self": {"DNSName": ""}}"#, &mut info);
        assert_eq!((info.logged_in, info.host), (Some(false), None));
    }

    #[test]
    fn 데몬으로_이어지는_주소를_찾는다() {
        assert_eq!(served_url(SERVE, 47610), Some(("https://macmini.tail1234.ts.net:9444".into(), 9444)));
        assert_eq!(served_url(SERVE, 47600), None);
        assert_eq!(served_url("{}", 47610), None);
        let on443 = r#"{"Web": {"pc.t.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:47600/"}}}}}"#;
        assert_eq!(served_url(on443, 47600), Some(("https://pc.t.ts.net".into(), 443)));
    }

    #[test]
    fn 비어_있는_포트를_고른다() {
        assert!(port_taken(SERVE, 9444));
        assert!(!port_taken(SERVE, 443));
        assert!(!port_taken("{}", 443));
    }

    #[test]
    fn https_를_켜라는_안내는_주소를_앞에_둔다() {
        let out = "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc\n";
        assert!(serve_failure(out).contains("https://login.tailscale.com/f/serve?node=abc"));
        assert!(serve_failure("").contains("답하지"));
    }
}
