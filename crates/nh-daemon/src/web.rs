//! 같은 포트로 웹 화면(월드)의 정적 파일을 내준다.
//!
//! 월드는 브라우저 엔진으로 그리므로 페이지를 어디선가 받아 와야 한다. 데몬이 직접 내주면
//! 페이지의 출처가 데몬 자신(`http://127.0.0.1:<포트>`)이 되어, WebSocket 접속을 그 출처에만
//! 허용할 수 있다. 다른 웹사이트는 여전히 붙지 못한다.

use std::{
    collections::HashMap,
    io::Write as _,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

/// 요청 머리의 최대 크기.
const MAX_HEAD: usize = 8 * 1024;
/// 요청 머리를 기다리는 시간.
const HEAD_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Default)]
pub struct WebConfig {
    /// 정적 파일의 뿌리 폴더. 없으면 웹 화면을 내주지 않는다.
    pub root: Option<PathBuf>,
    pub port: u16,
    /// 데몬 자신 말고도 WebSocket 접속을 허용할 출처(개발 서버 등).
    /// 「원격 접속 켜기」 가 돌고 있는 데몬에 바로 더하므로 나눠 쓰는 목록이다.
    pub allowed_origins: Origins,
    /// 받은 파일 폴더(`<데이터>/inbox`). 채팅의 그림 미리보기를 위해 이 안의 그림만 `/inbox/...` 로 내준다.
    pub inbox: Option<PathBuf>,
    /// 리포트 폴더. HTML 리포트와 그 자료를 `/report-files/...` 로 내준다(이 폴더 안의 파일만).
    pub reports: Option<PathBuf>,
    /// 「파일」 화면이 둘러보는 뿌리 폴더들(열쇠, 폴더). `/files/<열쇠>/...` 로 그 안의 파일만 내준다.
    pub files: Vec<(String, PathBuf)>,
    /// 방 꾸미기로 저장한 배치 파일(`<데이터>/room.json`). `/room.json` 으로 내준다. 없으면 404(화면은 기본 배치).
    pub room: Option<PathBuf>,
    /// 위키 폴더(`<데이터>/wiki`). 위키 글에 넣은 그림과 장의 HTML 판만 `/wiki-files/<주제>/<파일>` 로 내준다.
    pub wiki: Option<PathBuf>,
}

/// 허용 출처 목록. 데몬이 도는 중에도 더하고 뺄 수 있다.
#[derive(Debug, Clone, Default)]
pub struct Origins(std::sync::Arc<std::sync::RwLock<Vec<String>>>);

impl Origins {
    pub fn new(list: Vec<String>) -> Self {
        Self(std::sync::Arc::new(std::sync::RwLock::new(list)))
    }

    pub fn list(&self) -> Vec<String> {
        self.0.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn contains(&self, origin: &str) -> bool {
        self.0.read().unwrap_or_else(|e| e.into_inner()).iter().any(|o| o == origin)
    }

    /// 없으면 더한다. 더했으면 참.
    pub fn add(&self, origin: &str) -> bool {
        let mut list = self.0.write().unwrap_or_else(|e| e.into_inner());
        if list.iter().any(|o| o == origin) {
            return false;
        }
        list.push(origin.to_owned());
        true
    }

    /// 있으면 뺀다. 뺐으면 참.
    pub fn remove(&self, origin: &str) -> bool {
        let mut list = self.0.write().unwrap_or_else(|e| e.into_inner());
        let before = list.len();
        list.retain(|o| o != origin);
        list.len() != before
    }
}

/// 아이폰 앱(ios/)이 앱 안에 넣은 화면의 출처.
pub const APP_ORIGIN: &str = "godambi://app";

impl WebConfig {
    /// 이 `Origin` 헤더를 단 WebSocket 접속을 받아도 되는가.
    ///
    /// 헤더가 없으면 네이티브 화면이다. 있으면 브라우저이고, 데몬이 내준 페이지이거나
    /// 설정에서 허용한 출처일 때만 받는다. WebSocket 은 교차 출처 제한을 받지 않아서,
    /// 이 검사가 없으면 아무 웹사이트나 에이전트에게 명령을 내릴 수 있다.
    ///
    /// 아이폰 앱은 화면을 앱 안에 넣어 [`APP_ORIGIN`] 출처로 띄운다. 웹사이트는 이 출처를 가질 수 없으니
    /// 함께 받는다(앱이 데몬에 닿는 길은 Tailscale 망 안이다).
    pub fn origin_allowed(&self, origin: Option<&str>) -> bool {
        let Some(origin) = origin else { return true };
        origin == APP_ORIGIN
            || self.is_own_host(origin.strip_prefix("http://").unwrap_or(""))
            || self.allowed_origins.contains(origin)
    }

    /// 페이지를 내줘도 되는 Host 인가: 데몬 자신의 주소이거나, 설정에서 허용한 출처의 주소
    /// (예: `tailscale serve` 가 넘겨주는 `기기이름.tailnet.ts.net:8600`).
    pub fn host_allowed(&self, host: &str) -> bool {
        self.is_own_host(host)
            || self.allowed_origins.list().iter().any(|origin| {
                let authority = origin.split_once("://").map_or(origin.as_str(), |(_, rest)| rest);
                // https 의 기본 포트는 Host 에 붙지 않을 수 있다.
                authority == host || authority.strip_suffix(":443") == Some(host)
            })
    }

    /// `host` 가 데몬 자신의 주소인가(`127.0.0.1:<포트>` 또는 `localhost:<포트>`).
    fn is_own_host(&self, host: &str) -> bool {
        host == format!("127.0.0.1:{}", self.port) || host == format!("localhost:{}", self.port)
    }
}

/// 실행 파일에서 위로 올라가며 빌드된 웹 화면을 찾는다.
pub fn find_root() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .map(|dir| dir.join("web").join("world").join("dist"))
        .find(|dist| dist.join("index.html").is_file())
}

#[derive(Debug, PartialEq, Eq)]
pub enum Kind {
    WebSocket,
    Http,
}

/// 접속의 첫 요청을 소비하지 않고 들여다봐서 WebSocket 인지 일반 HTTP 인지 가른다.
pub async fn sniff(stream: &TcpStream) -> Kind {
    let mut buf = vec![0u8; MAX_HEAD];
    let deadline = tokio::time::Instant::now() + HEAD_TIMEOUT;
    loop {
        let Ok(Ok(n)) = tokio::time::timeout_at(deadline, stream.peek(&mut buf)).await else {
            // 시간 초과나 오류. WebSocket 쪽으로 넘기면 거기서 실패로 끝난다.
            return Kind::WebSocket;
        };
        let head = &buf[..n];
        if n == 0 || n == buf.len() || head.windows(4).any(|w| w == b"\r\n\r\n") {
            return classify(head);
        }
        // peek 은 같은 바이트를 다시 돌려주므로 더 올 때까지 잠깐 쉰다.
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

fn classify(head: &[u8]) -> Kind {
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    let upgrade = text.lines().any(|line| {
        line.split_once(':').is_some_and(|(key, value)| key.trim() == "upgrade" && value.contains("websocket"))
    });
    if upgrade { Kind::WebSocket } else { Kind::Http }
}

struct Reply {
    status: &'static str,
    content_type: &'static str,
    body: Vec<u8>,
    /// 세션이 쓴 페이지는 앱과 다른(빈) 출처로 돌게 한다. 주소로 직접 열어도 데몬에 붙거나 화면을 건드리지 못한다.
    sandbox: bool,
    /// 파일이면 그 경로와, 크기·고친 시각으로 만든 표시(ETag). 브라우저가 가진 판과 표시가 같으면
    /// 몸통 없이 304 로 답해서, 휴대폰이 켤 때마다 모델·화면 파일을 처음부터 다시 받지 않게 한다.
    file: Option<(PathBuf, String)>,
    /// 오래 저장해도 되는 파일인가. 빌드가 이름에 내용 해시를 붙이는 `/assets/...` 만 그렇다
    /// (내용이 바뀌면 이름이 바뀌므로 옛 판을 쓸 일이 없다).
    immutable: bool,
}

impl Reply {
    fn text(status: &'static str, message: &str) -> Self {
        Self {
            status,
            content_type: "text/plain; charset=utf-8",
            body: message.as_bytes().to_vec(),
            sandbox: false,
            file: None,
            immutable: false,
        }
    }

    fn etag(&self) -> Option<&str> {
        self.file.as_ref().map(|(_, tag)| tag.as_str())
    }
}

/// 파일을 읽어 답을 만든다. 없으면 404.
async fn read_file(path: &Path, sandbox: bool) -> Reply {
    let (Ok(meta), Ok(body)) = (tokio::fs::metadata(path).await, tokio::fs::read(path).await) else {
        return Reply::text("404 Not Found", "찾을 수 없어요");
    };
    let nanos = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    let tag = format!("\"{:x}-{:x}\"", meta.len(), nanos);
    Reply { status: "200 OK", content_type: content_type(path), body, sandbox, file: Some((path.to_path_buf(), tag)), immutable: false }
}

/// 요청 머리에서 이름이 `name` 인 줄의 값.
fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines()
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.trim().eq_ignore_ascii_case(name))
        .map(|(_, value)| value.trim())
}

/// 브라우저가 gzip 으로 받겠다고 했는가(`gzip;q=0` 은 싫다는 뜻).
fn accepts_gzip(head: &str) -> bool {
    header(head, "accept-encoding").is_some_and(|value| {
        value.split(',').any(|item| {
            let mut parts = item.split(';').map(str::trim);
            let named = parts.next().is_some_and(|name| name.eq_ignore_ascii_case("gzip") || name == "*");
            let refused = parts
                .filter_map(|p| p.strip_prefix("q="))
                .any(|q| q.trim().parse::<f32>().is_ok_and(|q| q <= 0.0));
            named && !refused
        })
    })
}

/// 줄여 보낼 값이 있는 종류인가. 그림·글꼴(woff2)은 이미 줄어 있다.
fn compressible(content_type: &str) -> bool {
    content_type.starts_with("text/")
        || content_type.starts_with("application/json")
        || matches!(content_type, "image/svg+xml" | "model/gltf-binary" | "model/gltf+json" | "application/wasm")
}

/// 줄인 판을 파일마다 한 번만 만들어 둔다(2MB 화면 코드를 요청마다 줄이지 않게).
/// 열쇠는 경로와 표시라서 파일이 바뀌면 새로 만든다.
fn gzip_store() -> &'static Mutex<HashMap<(PathBuf, String), Arc<Vec<u8>>>> {
    static STORE: OnceLock<Mutex<HashMap<(PathBuf, String), Arc<Vec<u8>>>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn gzip(file: Option<&(PathBuf, String)>, body: Vec<u8>) -> std::io::Result<Arc<Vec<u8>>> {
    if let Some(found) = file.and_then(|key| gzip_store().lock().unwrap_or_else(|e| e.into_inner()).get(key).cloned()) {
        return Ok(found);
    }
    let packed = tokio::task::spawn_blocking(move || {
        let mut encoder = flate2::write::GzEncoder::new(Vec::with_capacity(body.len() / 3), flate2::Compression::default());
        encoder.write_all(&body)?;
        encoder.finish()
    })
    .await
    .map_err(std::io::Error::other)??;
    let packed = Arc::new(packed);
    if let Some(key) = file {
        let mut store = gzip_store().lock().unwrap_or_else(|e| e.into_inner());
        // 빌드를 여러 번 하면 옛 판이 쌓인다. 많아지면 비우고 다시 만든다.
        if store.len() >= 128 {
            store.clear();
        }
        store.insert(key.clone(), packed.clone());
    }
    Ok(packed)
}

/// 리포트 페이지에 붙이는 CSP. 스크립트는 돌지만 출처가 비어 데몬·화면과 떨어진다.
const REPORT_CSP: &str = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/// 일반 HTTP 요청 하나를 처리하고 접속을 닫는다.
pub async fn serve_http(mut stream: TcpStream, config: &WebConfig) -> std::io::Result<()> {
    let mut head = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let read = async {
        while !head.windows(4).any(|w| w == b"\r\n\r\n") && head.len() < MAX_HEAD {
            let n = stream.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            head.extend_from_slice(&chunk[..n]);
        }
        Ok::<_, std::io::Error>(())
    };
    if tokio::time::timeout(HEAD_TIMEOUT, read).await.is_err() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&head).into_owned();
    let head_only = text.starts_with("HEAD ");
    let mut reply = respond(&text, config).await;

    let not_modified = reply.etag().is_some_and(|tag| {
        header(&text, "if-none-match").is_some_and(|value| value.split(',').any(|t| t.trim().trim_start_matches("W/") == tag))
    });
    let shrink = reply.status == "200 OK" && compressible(reply.content_type);
    let mut encoding = "";
    let body: Arc<Vec<u8>> = if not_modified {
        reply.status = "304 Not Modified";
        Arc::new(Vec::new())
    } else if shrink && reply.body.len() >= 1024 && accepts_gzip(&text) {
        encoding = "Content-Encoding: gzip\r\n";
        gzip(reply.file.as_ref(), std::mem::take(&mut reply.body)).await?
    } else {
        Arc::new(std::mem::take(&mut reply.body))
    };
    let cache = if reply.immutable { "public, max-age=31536000, immutable" } else { "no-cache" };

    let mut out = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: {cache}\r\n{}{encoding}{}\
         X-Content-Type-Options: nosniff\r\n{}Connection: close\r\n\r\n",
        reply.status,
        reply.content_type,
        body.len(),
        reply.etag().map(|tag| format!("ETag: {tag}\r\n")).unwrap_or_default(),
        if shrink { "Vary: Accept-Encoding\r\n" } else { "" },
        if reply.sandbox { format!("Content-Security-Policy: {REPORT_CSP}\r\n") } else { String::new() }
    )
    .into_bytes();
    if !head_only {
        out.extend_from_slice(&body);
    }
    stream.write_all(&out).await?;
    stream.shutdown().await
}

async fn respond(head: &str, config: &WebConfig) -> Reply {
    let mut lines = head.lines();
    let mut request = lines.next().unwrap_or("").split(' ');
    let (method, target) = (request.next().unwrap_or(""), request.next().unwrap_or(""));
    if method != "GET" && method != "HEAD" {
        return Reply::text("405 Method Not Allowed", "GET만 받아요");
    }
    // 다른 이름으로 이 주소를 가리키게 만든 접속(DNS 리바인딩)은 받지 않는다.
    let host = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.trim().eq_ignore_ascii_case("host"))
        .map(|(_, value)| value.trim().to_owned());
    if !host.as_deref().is_some_and(|h| config.host_allowed(h)) {
        return Reply::text("403 Forbidden", "이 주소로는 접속할 수 없어요");
    }
    // 받은 그림(채팅 미리보기). 받은 파일 폴더 안의 그림 파일만 내준다.
    if let Some(rest) = target.split(['?', '#']).next().and_then(|p| p.strip_prefix("/inbox/")) {
        let Some(path) = config.inbox.as_deref().and_then(|dir| resolve_inbox(dir, rest)) else {
            return Reply::text("404 Not Found", "찾을 수 없어요");
        };
        return read_file(&path, false).await;
    }
    // HTML 리포트와 그 자료(그림, CSS, 스크립트). 리포트 폴더 안의 파일만, 늘 따로 떨어진 출처로.
    if let Some(rest) = target.split(['?', '#']).next().and_then(|p| p.strip_prefix("/report-files/")) {
        let Some(path) = config.reports.as_deref().and_then(|dir| resolve_report_file(dir, rest)) else {
            return Reply::text("404 Not Found", "찾을 수 없어요");
        };
        return read_file(&path, true).await;
    }
    // 위키 글 속의 그림과 장의 HTML 판. 위키 폴더 안의 그 파일들만, 리포트처럼 따로 떨어진 출처로.
    if let Some(rest) = target.split(['?', '#']).next().and_then(|p| p.strip_prefix("/wiki-files/")) {
        let found = config.wiki.as_deref().and_then(|dir| resolve_report_file(dir, rest)).filter(|path| is_picture(path) || path.extension().is_some_and(|e| e == "html"));
        let Some(path) = found else {
            return Reply::text("404 Not Found", "찾을 수 없어요");
        };
        return read_file(&path, true).await;
    }
    // 「파일」 화면의 미리보기와 내려받기. 뿌리 폴더 안의 파일만, 리포트처럼 따로 떨어진 출처로.
    if let Some(rest) = target.split(['?', '#']).next().and_then(|p| p.strip_prefix("/files/")) {
        let found = rest.split_once('/').and_then(|(key, rest)| {
            let (_, dir) = config.files.iter().find(|(k, _)| k == key)?;
            // 숨은 파일은 목록에도 없으니 내주지도 않는다.
            if rest.split('/').any(|part| part.starts_with('.') || part.starts_with("%2E") || part.starts_with("%2e")) {
                return None;
            }
            resolve_report_file(dir, rest)
        });
        let Some(path) = found else {
            return Reply::text("404 Not Found", "찾을 수 없어요");
        };
        return read_file(&path, true).await;
    }
    if target.split(['?', '#']).next() == Some("/room.json") {
        return match config.room.as_deref() {
            Some(path) => match tokio::fs::read(path).await {
                Ok(body) => Reply { content_type: "application/json", body, ..Reply::text("200 OK", "") },
                Err(_) => Reply::text("404 Not Found", "저장한 배치가 없어요"),
            },
            None => Reply::text("404 Not Found", "저장한 배치가 없어요"),
        };
    }
    let Some(root) = &config.root else {
        return Reply::text(
            "404 Not Found",
            "웹 화면이 아직 빌드되지 않았어요. web/world에서 npm run build를 실행해 주세요.",
        );
    };
    let Some(path) = resolve(root, target) else {
        return Reply::text("404 Not Found", "찾을 수 없어요");
    };
    let mut reply = read_file(&path, false).await;
    reply.immutable = reply.status == "200 OK" && target.starts_with("/assets/");
    reply
}

/// `/report-files/` 뒤의 경로를 리포트 폴더 안의 파일로 바꾼다. 폴더 밖이면 `None`.
fn resolve_report_file(root: &Path, rest: &str) -> Option<PathBuf> {
    let parts: Vec<String> = rest.split('/').map(percent_decode).collect::<Option<_>>()?;
    let ok = |part: &String| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && !part.chars().any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
    };
    if parts.is_empty() || !parts.iter().all(ok) {
        return None;
    }
    let full = parts.iter().fold(root.to_path_buf(), |dir, part| dir.join(part));
    let (real, real_root) = (full.canonicalize().ok()?, root.canonicalize().ok()?);
    (real.starts_with(&real_root) && real.is_file()).then_some(real)
}

/// 퍼센트 인코딩을 푼다(받은 파일 이름에는 한글이 들어간다). 잘못된 인코딩이면 `None`.
fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `/inbox/` 뒤의 `<날짜>/<파일>` 을 받은 파일 폴더 안의 그림 경로로 바꾼다. 폴더 밖이거나 그림이 아니면 `None`.
fn resolve_inbox(inbox: &Path, rest: &str) -> Option<PathBuf> {
    let parts: Vec<String> = rest.split('/').map(percent_decode).collect::<Option<_>>()?;
    let [day, file] = parts.as_slice() else { return None };
    let day_ok = day.len() == 10 && day.chars().all(|c| c.is_ascii_digit() || c == '-');
    let file_ok = !file.is_empty()
        && !file.starts_with('.')
        && !file.chars().any(|c| c.is_control() || "/\\:<>\"|?*".contains(c));
    if !day_ok || !file_ok {
        return None;
    }
    let ext = Path::new(file).extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif") {
        return None;
    }
    let (real, real_root) = (inbox.join(day).join(file).canonicalize().ok()?, inbox.canonicalize().ok()?);
    (real.starts_with(&real_root) && real.is_file()).then_some(real)
}

/// 요청 경로를 뿌리 폴더 안의 파일 경로로 바꾼다. 폴더 밖을 가리키면 `None`.
fn resolve(root: &Path, target: &str) -> Option<PathBuf> {
    let path = target.split(['?', '#']).next()?;
    let path = path.strip_prefix('/')?;
    let path = if path.is_empty() { "index.html" } else { path };
    // 이름은 평범한 글자만 받는다. 퍼센트 인코딩, 역슬래시, 드라이브 문자는 쓸 일이 없다.
    let plain = |part: &str| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    };
    if !path.split('/').all(plain) {
        return None;
    }
    let full = path.split('/').fold(root.to_path_buf(), |dir, part| dir.join(part));
    // 심볼릭 링크로 밖을 가리키는 경우까지 막는다.
    let (real, real_root) = (full.canonicalize().ok()?, root.canonicalize().ok()?);
    (real.starts_with(&real_root) && real.is_file()).then_some(real)
}

/// 그림 파일인가(확장자로 본다).
fn is_picture(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg")
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" | "htm" => "text/html; charset=utf-8",
        "md" | "txt" | "log" | "csv" => "text/plain; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(root: Option<PathBuf>) -> WebConfig {
        WebConfig { root, port: 47600, allowed_origins: Origins::new(vec!["http://localhost:5173".into()]), inbox: None, reports: None, files: Vec::new(), room: None, wiki: None }
    }

    #[tokio::test]
    async fn 위키_폴더는_그림과_html_판만_내준다() {
        let base = std::env::temp_dir().join(format!("nh-web-wiki-{}", std::process::id()));
        let wiki = base.join("wiki");
        std::fs::create_dir_all(wiki.join("app")).unwrap();
        std::fs::write(wiki.join("app").join("architecture.svg"), b"<svg/>").unwrap();
        std::fs::write(wiki.join("app").join("index.md"), b"# x").unwrap();
        std::fs::write(wiki.join("app").join("index.html"), b"<!doctype html>").unwrap();
        let c = WebConfig { wiki: Some(wiki), ..config(None) };
        let get = |path: &str| format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:47600\r\n\r\n");
        let ok = respond(&get("/wiki-files/app/architecture.svg"), &c).await;
        assert_eq!((ok.status, ok.content_type, ok.sandbox), ("200 OK", "image/svg+xml", true));
        let page = respond(&get("/wiki-files/app/index.html?v=1"), &c).await;
        assert_eq!((page.status, page.sandbox), ("200 OK", true));
        for bad in ["/wiki-files/app/index.md", "/wiki-files/app/../../secret.png", "/wiki-files/app/none.png"] {
            assert_eq!(respond(&get(bad), &c).await.status, "404 Not Found", "{bad}");
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn 리포트_폴더_안의_파일만_내준다() {
        let base = std::env::temp_dir().join(format!("nh-web-reports-{}", std::process::id()));
        let reports = base.join("reports");
        std::fs::create_dir_all(reports.join("2026-11").join("구조도")).unwrap();
        std::fs::write(reports.join("2026-11").join("구조도").join("index.html"), b"<html>").unwrap();
        std::fs::write(base.join("secret.txt"), b"no").unwrap();
        let found = resolve_report_file(&reports, "2026-11/%EA%B5%AC%EC%A1%B0%EB%8F%84/index.html").unwrap();
        assert!(found.ends_with("index.html"));
        for bad in ["../secret.txt", "2026-11/..%2F..%2Fsecret.txt", "2026-11/%2E%2E/%2E%2E/secret.txt", "", "2026-11", "C:%5Cx"] {
            assert!(resolve_report_file(&reports, bad).is_none(), "{bad}");
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn 받은_그림만_내준다() {
        let base = std::env::temp_dir().join(format!("nh-web-inbox-{}", std::process::id()));
        let inbox = base.join("inbox");
        std::fs::create_dir_all(inbox.join("2026-11-19")).unwrap();
        std::fs::write(inbox.join("2026-11-19").join("153000_캡처.png"), b"png").unwrap();
        std::fs::write(inbox.join("2026-11-19").join("153001_memo.txt"), b"txt").unwrap();
        std::fs::write(base.join("secret.png"), b"no").unwrap();
        let found = resolve_inbox(&inbox, "2026-11-19/153000_%EC%BA%A1%EC%B2%98.png").unwrap();
        assert!(found.ends_with("153000_캡처.png"));
        assert!(resolve_inbox(&inbox, "2026-11-19/153001_memo.txt").is_none());
        for bad in ["../secret.png", "2026-11-19/..%2F..%2Fsecret.png", "2026-11-19/%2E%2E/secret.png", "x/153000_a.png", "2026-11-19", "%ZZ/a.png"] {
            assert!(resolve_inbox(&inbox, bad).is_none(), "{bad}");
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[tokio::test]
    async fn 파일_화면의_뿌리_안만_내준다() {
        let base = std::env::temp_dir().join(format!("nh-web-files-{}", std::process::id()));
        std::fs::create_dir_all(base.join("memory").join("ops")).unwrap();
        std::fs::write(base.join("memory").join("ops").join("a.md"), b"note").unwrap();
        std::fs::write(base.join("memory").join(".hidden"), b"no").unwrap();
        std::fs::write(base.join("config.toml"), b"no").unwrap();
        let c = WebConfig { files: vec![("memory".into(), base.join("memory"))], ..config(None) };
        let get = |path: &str| format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:47600\r\n\r\n");
        let ok = respond(&get("/files/memory/ops/a.md"), &c).await;
        assert_eq!((ok.status, ok.body.as_slice(), ok.sandbox), ("200 OK", b"note".as_slice(), true));
        for bad in ["/files/memory/.hidden", "/files/memory/../config.toml", "/files/memory/%2E%2E/config.toml", "/files/data/config.toml", "/files/memory", "/files/memory/ops"] {
            assert_eq!(respond(&get(bad), &c).await.status, "404 Not Found", "{bad}");
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn 허용한_출처의_주소로_온_페이지_요청은_받는다() {
        let c = WebConfig {
            root: None,
            port: 47600,
            allowed_origins: Origins::new(vec!["https://pc.tail.ts.net:8600".into(), "https://other.ts.net".into()]),
            inbox: None, reports: None, files: Vec::new(), room: None, wiki: None,
        };
        assert!(c.host_allowed("127.0.0.1:47600"));
        assert!(c.host_allowed("pc.tail.ts.net:8600"));
        assert!(c.host_allowed("other.ts.net"));
        for bad in ["pc.tail.ts.net", "pc.tail.ts.net:8601", "evil.example", "pc.tail.ts.net:8600.evil.example", ""] {
            assert!(!c.host_allowed(bad), "{bad}");
        }
    }

    #[test]
    fn 출처_검사() {
        let c = config(None);
        // 네이티브 화면은 Origin 을 붙이지 않는다.
        assert!(c.origin_allowed(None));
        // 데몬이 내준 페이지.
        assert!(c.origin_allowed(Some("http://127.0.0.1:47600")));
        assert!(c.origin_allowed(Some("http://localhost:47600")));
        // 설정에서 허용한 개발 서버.
        assert!(c.origin_allowed(Some("http://localhost:5173")));
        // 아이폰 앱 안의 화면.
        assert!(c.origin_allowed(Some("godambi://app")));
        // 그 밖의 웹사이트, 다른 포트, https, 비슷하게 생긴 이름.
        for bad in [
            "https://evil.example",
            "http://127.0.0.1:8080",
            "https://127.0.0.1:47600",
            "http://127.0.0.1:47600.evil.example",
            "http://evil.example:47600",
            "godambi://app.evil.example",
            "godambi://other",
            "null",
            "",
        ] {
            assert!(!c.origin_allowed(Some(bad)), "{bad}");
        }
    }

    #[test]
    fn gzip_로_받겠다는지_읽는다() {
        let with = |value: &str| format!("GET / HTTP/1.1\r\nHost: x\r\nAccept-Encoding: {value}\r\n\r\n");
        assert!(accepts_gzip(&with("gzip, deflate, br")));
        assert!(accepts_gzip(&with("br;q=1.0, GZIP;q=0.5")));
        assert!(accepts_gzip(&with("*")));
        for bad in ["br", "gzip;q=0", "gzip; q=0.0", "identity"] {
            assert!(!accepts_gzip(&with(bad)), "{bad}");
        }
        assert!(!accepts_gzip("GET / HTTP/1.1\r\nHost: x\r\n\r\n"));
    }

    /// 실제 접속으로 보내 본다: 해시 이름 파일은 오래 저장, 나머지는 ETag 로 확인, 같으면 304, gzip 은 풀면 원본.
    #[tokio::test]
    async fn 받아_둔_판을_다시_쓰고_줄여_보낸다() {
        use std::io::Read as _;
        let base = std::env::temp_dir().join(format!("nh-web-cache-{}", uuid::Uuid::new_v4()));
        let root = base.join("dist");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("index.html"), "<p>hi</p>").unwrap();
        let script = "console.log('고담비');\n".repeat(200);
        std::fs::write(root.join("assets").join("app-1a2b.js"), &script).unwrap();
        std::fs::write(root.join("model.glb"), vec![7u8; 4096]).unwrap();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let c = WebConfig { root: Some(root), port, ..WebConfig::default() };
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let c = c.clone();
                tokio::spawn(async move { serve_http(stream, &c).await.ok() });
            }
        });
        let ask = |request: String| async move {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut out = Vec::new();
            stream.read_to_end(&mut out).await.unwrap();
            let split = out.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
            (String::from_utf8_lossy(&out[..split]).into_owned(), out[split + 4..].to_vec())
        };
        let get = |path: &str, extra: &str| format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n");

        // 해시 이름 파일: 오래 저장, gzip 으로 줄여 보내고 풀면 원본.
        let (head, body) = ask(get("/assets/app-1a2b.js", "Accept-Encoding: gzip\r\n")).await;
        assert!(head.contains("Cache-Control: public, max-age=31536000, immutable"), "{head}");
        assert!(head.contains("Content-Encoding: gzip") && head.contains("Vary: Accept-Encoding"), "{head}");
        assert!(body.len() < script.len() / 4, "{}", body.len());
        let mut plain = String::new();
        flate2::read::GzDecoder::new(body.as_slice()).read_to_string(&mut plain).unwrap();
        assert_eq!(plain, script);
        // gzip 을 안 받는 쪽에는 원본 그대로.
        let (head, body) = ask(get("/assets/app-1a2b.js", "")).await;
        assert!(!head.contains("Content-Encoding"), "{head}");
        assert_eq!(body, script.as_bytes());

        // 이름이 그대로인 파일(index.html, 모델): 매번 확인하되, 같으면 304 로 몸통 없이.
        let (head, _) = ask(get("/model.glb", "")).await;
        assert!(head.contains("Cache-Control: no-cache"), "{head}");
        let tag = head.lines().find_map(|l| l.strip_prefix("ETag: ")).unwrap().to_owned();
        let (head, body) = ask(get("/model.glb", &format!("If-None-Match: {tag}\r\n"))).await;
        assert!(head.starts_with("HTTP/1.1 304 Not Modified"), "{head}");
        assert!(body.is_empty() && head.contains(&format!("ETag: {tag}")));
        let (head, _) = ask(get("/model.glb", "If-None-Match: \"other\"\r\n")).await;
        assert!(head.starts_with("HTTP/1.1 200 OK"), "{head}");
        // 짧은 파일은 줄이지 않는다.
        let (head, _) = ask(get("/", "Accept-Encoding: gzip\r\n")).await;
        assert!(head.starts_with("HTTP/1.1 200 OK") && !head.contains("Content-Encoding"), "{head}");
        // 404 에는 표시를 붙이지 않는다.
        let (head, _) = ask(get("/none.js", "")).await;
        assert!(head.starts_with("HTTP/1.1 404") && !head.contains("ETag"), "{head}");

        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn 요청_종류를_가른다() {
        let ws = b"GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
        let http = b"GET /index.html HTTP/1.1\r\nHost: x\r\nUser-Agent: upgrade websocket\r\n\r\n";
        assert_eq!(classify(ws), Kind::WebSocket);
        assert_eq!(classify(http), Kind::Http);
        assert_eq!(classify(b""), Kind::Http);
    }

    #[tokio::test]
    async fn 폴더_밖은_내주지_않는다() {
        let base = std::env::temp_dir().join(format!("nh-web-test-{}", uuid::Uuid::new_v4()));
        let root = base.join("dist");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("index.html"), "<p>hi</p>").unwrap();
        std::fs::write(root.join("assets").join("app-1.js"), "x").unwrap();
        std::fs::write(base.join("secret.txt"), "비밀").unwrap();

        assert_eq!(resolve(&root, "/").unwrap().file_name().unwrap(), "index.html");
        assert_eq!(resolve(&root, "/?ws=1#x").unwrap().file_name().unwrap(), "index.html");
        assert!(resolve(&root, "/assets/app-1.js").is_some());
        for bad in ["/../secret.txt", "/assets/../../secret.txt", "/..%2fsecret.txt", "/assets\\x", "/C:/x", "//x", "/none.js", "/assets", "x"] {
            assert!(resolve(&root, bad).is_none(), "{bad}");
        }

        let c = config(Some(root.clone()));
        let get = |target: &str, host: &str| format!("GET {target} HTTP/1.1\r\nHost: {host}\r\n\r\n");
        let ok = respond(&get("/", "127.0.0.1:47600"), &c).await;
        assert_eq!((ok.status, ok.content_type, ok.body.as_slice()), ("200 OK", "text/html; charset=utf-8", &b"<p>hi</p>"[..]));
        assert_eq!(respond(&get("/assets/app-1.js", "localhost:47600"), &c).await.content_type, "text/javascript; charset=utf-8");
        assert_eq!(respond(&get("/", "evil.example"), &c).await.status, "403 Forbidden");
        assert_eq!(respond(&get("/../secret.txt", "127.0.0.1:47600"), &c).await.status, "404 Not Found");
        assert_eq!(respond("POST / HTTP/1.1\r\nHost: 127.0.0.1:47600\r\n\r\n", &c).await.status, "405 Method Not Allowed");
        assert_eq!(respond(&get("/", "127.0.0.1:47600"), &config(None)).await.status, "404 Not Found");

        std::fs::remove_dir_all(&base).unwrap();
    }
}
