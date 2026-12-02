//! 웹 월드(three.js 디오라마)와 이야기하는 데 필요한, 화면과 무관한 조각들:
//! 주소 만들기, 페이지가 있는지 확인하기, 선택을 주고받는 스크립트와 메시지.

use std::{
    io::{Read as _, Write as _},
    net::{TcpStream, ToSocketAddrs as _},
    time::Duration,
};

use serde::Deserialize;

const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);

/// 데몬이 내주는 월드 페이지의 위치.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebTarget {
    pub host: String,
    pub port: u16,
    /// WebView 에 넣을 주소. 페이지가 되돌아 접속할 WebSocket 주소를 `ws` 로 싣는다.
    pub page_url: String,
}

/// 데몬의 WebSocket 주소에서 월드 페이지 주소를 만든다.
/// 페이지는 반드시 데몬에서 받아야 한다(데몬이 자기 Origin 의 브라우저 접속만 받는다).
pub fn web_target(ws_url: &str) -> Option<WebTarget> {
    let rest = ws_url.trim().strip_prefix("ws://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = match authority.rsplit_once(':') {
        // IPv6 주소 `[::1]:47600` 의 대괄호 안 쌍점은 포트 구분이 아니다.
        Some((host, port)) if !port.contains(']') => (host, port.parse().ok()?),
        _ => (authority, 80),
    };
    if host.is_empty() {
        return None;
    }
    let page_url = format!("http://{host}:{port}/?ws={}", encode_query_value(ws_url.trim()));
    Some(WebTarget { host: host.trim_matches(['[', ']']).to_string(), port, page_url })
}

/// 주소 매개변수 값으로 안전하게 퍼센트 인코딩한다.
fn encode_query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 3);
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeError {
    /// 데몬에 붙지 못했다.
    Unreachable(String),
    /// 데몬은 있는데 페이지를 내주지 않는다(웹 빌드가 없으면 404).
    Status(u16),
}

impl ProbeError {
    /// 월드 판에 보일 안내 문구.
    pub fn message(&self) -> String {
        match self {
            Self::Unreachable(reason) => format!("데몬에 연결되지 않아 월드를 불러오지 못했습니다 · {reason}"),
            Self::Status(404) => {
                "데몬에 월드 웹 빌드가 없습니다 · web/world 에서 npm run build 를 실행해 주세요".to_string()
            }
            Self::Status(code) => format!("데몬이 월드 페이지를 내주지 않습니다 · HTTP {code}"),
        }
    }
}

/// 페이지가 실제로 있는지 가볍게 물어본다. WebView 는 실패해도 알려 주지 않기 때문이다.
/// 막히는 호출이니 화면 스레드 밖에서 부른다.
pub fn probe(target: &WebTarget) -> Result<(), ProbeError> {
    let unreachable = |err: std::io::Error| ProbeError::Unreachable(err.to_string());
    let address = (target.host.as_str(), target.port)
        .to_socket_addrs()
        .map_err(unreachable)?
        .next()
        .ok_or_else(|| ProbeError::Unreachable("주소를 풀지 못함".into()))?;
    let mut stream = TcpStream::connect_timeout(&address, PROBE_TIMEOUT).map_err(unreachable)?;
    stream.set_read_timeout(Some(PROBE_TIMEOUT)).map_err(unreachable)?;
    stream.set_write_timeout(Some(PROBE_TIMEOUT)).map_err(unreachable)?;
    let request = format!("GET / HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n", target.host, target.port);
    stream.write_all(request.as_bytes()).map_err(unreachable)?;

    let mut head = [0u8; 64];
    let mut filled = 0;
    while filled < head.len() && !head[..filled].contains(&b'\n') {
        match stream.read(&mut head[filled..]) {
            Ok(0) => break,
            Ok(read) => filled += read,
            Err(err) => return Err(unreachable(err)),
        }
    }
    match parse_status_line(&String::from_utf8_lossy(&head[..filled])) {
        Some(200) => Ok(()),
        Some(code) => Err(ProbeError::Status(code)),
        None => Err(ProbeError::Unreachable("HTTP 답이 아님".into())),
    }
}

/// `HTTP/1.1 200 OK` 에서 상태 번호를 꺼낸다.
pub fn parse_status_line(line: &str) -> Option<u16> {
    let mut parts = line.split_whitespace();
    parts.next().filter(|version| version.starts_with("HTTP/"))?;
    parts.next()?.parse().ok()
}

/// 호스트가 보낸 선택임을 알리는 표시. 페이지 쪽 전달 스크립트가 이것을 보고 되돌려 보내지 않는다.
const FROM_HOST: &str = "host";

/// 페이지에 선택을 알리는 스크립트. 아이디는 JSON 문자열로 넣어 따옴표나 역슬래시가 깨지 않게 한다.
pub fn select_script(member_id: Option<&str>) -> String {
    let id = match member_id {
        // JSON 문자열은 그대로 자바스크립트 문자열이다. 줄 구분 문자만 따로 막는다.
        Some(id) => serde_json::to_string(id)
            .unwrap_or_else(|_| "null".into())
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029"),
        None => "null".into(),
    };
    format!("window.postMessage({{type:'select',memberId:{id},from:'{FROM_HOST}'}},'*');")
}

/// 페이지가 뜨기 전에 심는 스크립트.
/// - 페이지는 아바타를 누르면 `window.parent.postMessage({type:'select', …})` 를 한다. 최상위 창에서는
///   그것이 자기 자신에게 오므로, 받아서 호스트(IPC)로 넘긴다. 호스트가 보낸 것은 넘기지 않는다.
/// - 페이지가 다 뜨고 두 프레임이 지나면 캔버스가 그려졌는지 알린다.
pub const INIT_SCRIPT: &str = r#"(() => {
  if (!window.ipc || window.__nhBridge) return;
  window.__nhBridge = true;
  const send = (message) => window.ipc.postMessage(JSON.stringify(message));
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'select' || data.from === 'host') return;
    if (data.memberId === null || typeof data.memberId === 'string') send({ type: 'select', memberId: data.memberId });
  });
  const report = () => requestAnimationFrame(() => requestAnimationFrame(() => {
    const canvas = document.querySelector('canvas');
    send({ type: 'ready', canvas: !!canvas, width: canvas ? canvas.width : 0, height: canvas ? canvas.height : 0 });
  }));
  if (document.readyState === 'complete') report(); else window.addEventListener('load', report);
})();"#;

/// 페이지가 호스트로 보내는 메시지.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HostMessage {
    /// 페이지에서 구성원을 골랐다(`None` 이면 선택을 풀었다).
    Select {
        #[serde(rename = "memberId")]
        member_id: Option<String>,
    },
    /// 페이지가 다 떴다.
    Ready { canvas: bool, width: u32, height: u32 },
    /// 페이지 맨 위의 색(`#rrggbb`). 창 제목 줄을 이 색에 맞춘다.
    TitleColor { color: String },
    /// 일이 끝났거나 막혔다. 창이 뒤에 있으면 Windows 알림을 띄운다.
    Notify { title: String, body: String },
}

pub fn parse_host_message(body: &str) -> Option<HostMessage> {
    serde_json::from_str(body).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn 데몬_주소에서_페이지_주소를_만든다() {
        let target = web_target("ws://127.0.0.1:47600").unwrap();
        assert_eq!((target.host.as_str(), target.port), ("127.0.0.1", 47600));
        assert_eq!(target.page_url, "http://127.0.0.1:47600/?ws=ws%3A%2F%2F127.0.0.1%3A47600");

        let target = web_target(" ws://localhost:1234/path?x=1 ").unwrap();
        assert_eq!((target.host.as_str(), target.port), ("localhost", 1234));
        assert_eq!(target.page_url, "http://localhost:1234/?ws=ws%3A%2F%2Flocalhost%3A1234%2Fpath%3Fx%3D1");

        assert_eq!(web_target("ws://example.com").unwrap().port, 80);
        let v6 = web_target("ws://[::1]:9000").unwrap();
        assert_eq!((v6.host.as_str(), v6.port), ("::1", 9000));
        assert!(v6.page_url.starts_with("http://[::1]:9000/?ws="));

        // 페이지를 내줄 수 없는 주소.
        assert_eq!(web_target("wss://127.0.0.1:47600"), None);
        assert_eq!(web_target("http://127.0.0.1:47600"), None);
        assert_eq!(web_target("ws://"), None);
        assert_eq!(web_target("ws://host:notaport"), None);
    }

    #[test]
    fn 선택_스크립트는_아이디를_안전하게_넣는다() {
        assert_eq!(select_script(Some("mom")), "window.postMessage({type:'select',memberId:\"mom\",from:'host'},'*');");
        assert_eq!(select_script(None), "window.postMessage({type:'select',memberId:null,from:'host'},'*');");
        // 따옴표, 역슬래시, 줄바꿈, 닫는 괄호로 스크립트를 빠져나가지 못한다.
        let nasty = "a\"});alert('x');//\\\n\u{2028}";
        let script = select_script(Some(nasty));
        assert_eq!(
            script,
            "window.postMessage({type:'select',memberId:\"a\\\"});alert('x');//\\\\\\n\\u2028\",from:'host'},'*');"
        );
        // 문자열 부분을 JSON 으로 다시 읽으면 원래 아이디가 나온다.
        let start = script.find("memberId:").unwrap() + "memberId:".len();
        let end = script.rfind(",from:").unwrap();
        assert_eq!(serde_json::from_str::<String>(&script[start..end]).unwrap(), nasty);
    }

    #[test]
    fn 페이지가_보낸_메시지를_읽는다() {
        assert_eq!(
            parse_host_message(r#"{"type":"select","memberId":"dad"}"#),
            Some(HostMessage::Select { member_id: Some("dad".into()) })
        );
        assert_eq!(
            parse_host_message(r#"{"type":"select","memberId":null}"#),
            Some(HostMessage::Select { member_id: None })
        );
        assert_eq!(
            parse_host_message(r#"{"type":"ready","canvas":true,"width":800,"height":600}"#),
            Some(HostMessage::Ready { canvas: true, width: 800, height: 600 })
        );
        assert_eq!(parse_host_message(r#"{"type":"other"}"#), None);
        assert_eq!(parse_host_message("not json"), None);
    }

    #[test]
    fn 상태_줄을_읽는다() {
        assert_eq!(parse_status_line("HTTP/1.1 200 OK\r\n"), Some(200));
        assert_eq!(parse_status_line("HTTP/1.0 404 Not Found"), Some(404));
        assert_eq!(parse_status_line("SSH-2.0-OpenSSH"), None);
        assert_eq!(parse_status_line(""), None);
    }

    /// 한 번만 답하는 작은 HTTP 서버.
    fn serve_once(response: &'static str) -> WebTarget {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 512];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        web_target(&format!("ws://127.0.0.1:{port}")).unwrap()
    }

    #[test]
    fn 페이지가_있는지_물어본다() {
        assert_eq!(probe(&serve_once("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")), Ok(()));
        let missing = probe(&serve_once("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")).unwrap_err();
        assert_eq!(missing, ProbeError::Status(404));
        assert!(missing.message().contains("npm run build"));

        // 아무도 듣지 않는 포트.
        let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let down = probe(&web_target(&format!("ws://127.0.0.1:{free}")).unwrap()).unwrap_err();
        assert!(matches!(down, ProbeError::Unreachable(_)));
        assert!(down.message().contains("데몬에 연결되지 않아"));
    }
}
