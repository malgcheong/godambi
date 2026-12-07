//! `dambi`: 구성원(에이전트)이 Bash 로 부르는 명령. 데몬에 붙어 팀을 보고 일을 넘긴다.
//!
//! 데몬 주소는 `NH_DAEMON_URL`, 부르는 구성원은 `NH_MEMBER_ID` 로 받는다. 둘 다 데몬이
//! 에이전트 프로세스를 띄울 때 넣어 준다. `NH_MEMBER_ID` 가 없으면 사용자가 부른 것으로 본다.

use nh_proto::{ClientMsg, DEFAULT_PORT, MemberStatus, ServerMsg};
use std::{
    io::{IsTerminal, Read, Write},
    net::TcpStream,
    process::ExitCode,
    time::{Duration, Instant},
};
use tungstenite::{Message, WebSocket, stream::MaybeTlsStream};

const USAGE: &str = "사용법:
  dambi team                               누가 있고 지금 무엇을 하는지 본다
  dambi assign <id> [--repo <저장소>] [글]  일을 넘긴다. 글을 적지 않으면 표준 입력에서 읽는다
  dambi manuals                            매뉴얼 목록을 본다
  dambi --version                          버전을 본다

일을 넘길 때는 카드에 목표, 범위 밖, 할 일, 검증 방법, 멈출 지점을 적는다.
--repo 를 주면 그 저장소의 worktree 를 새로 만들어 작업 폴더로 알려 준다.
넘긴 뒤에는 기다리지 않는다. 결과는 나중에 메시지로 온다.";

/// worktree 를 만드는 데 걸리는 시간까지 기다린다.
const REPLY_TIMEOUT: Duration = Duration::from_secs(150);

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(text) => {
            // 콘솔 코드 페이지와 상관없이 UTF-8 바이트를 그대로 낸다.
            let _ = std::io::stdout().write_all(text.as_bytes());
            let _ = std::io::stdout().write_all(b"\n");
            ExitCode::SUCCESS
        }
        Err(message) => {
            let _ = std::io::stderr().write_all(format!("{message}\n").as_bytes());
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[String]) -> Result<String, String> {
    match args.first().map(String::as_str) {
        Some("team") => team(),
        Some("assign") => assign(&args[1..]),
        Some("manuals") => manuals(),
        Some("--version") | Some("-V") => Ok(format!("dambi {}", env!("CARGO_PKG_VERSION"))),
        Some("--help") | Some("-h") | None => Ok(USAGE.to_owned()),
        Some(other) => Err(format!("모르는 명령이에요: {other}\n\n{USAGE}")),
    }
}

fn daemon_url() -> String {
    std::env::var("NH_DAEMON_URL").unwrap_or_else(|_| format!("ws://127.0.0.1:{DEFAULT_PORT}"))
}

/// 데몬에 붙어 첫 인사를 받는다.
fn connect() -> Result<(Socket, ServerMsg), String> {
    let url = daemon_url();
    let (mut socket, _) =
        tungstenite::connect(&url).map_err(|e| format!("고담비({url})에 연결하지 못했어요: {e}"))?;
    if let MaybeTlsStream::Plain(stream) = socket.get_ref() {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    }
    let hello = read_msg(&mut socket)?;
    Ok((socket, hello))
}

fn read_msg(socket: &mut Socket) -> Result<ServerMsg, String> {
    loop {
        match socket.read().map_err(|e| format!("고담비의 답을 받지 못했어요: {e}"))? {
            Message::Text(body) => {
                return serde_json::from_str(body.as_str()).map_err(|e| format!("고담비의 답을 읽지 못했어요: {e}"));
            }
            Message::Close(_) => return Err("고담비가 접속을 끊었어요".into()),
            _ => {}
        }
    }
}

fn send(socket: &mut Socket, msg: &ClientMsg) -> Result<(), String> {
    let body = serde_json::to_string(msg).map_err(|e| e.to_string())?;
    socket.send(Message::Text(body.into())).map_err(|e| format!("고담비에 보내지 못했어요: {e}"))
}

/// 내 요청의 답이 올 때까지 다른 소식은 흘려보낸다.
fn wait_for<T>(socket: &mut Socket, mut pick: impl FnMut(ServerMsg) -> Option<Result<T, String>>) -> Result<T, String> {
    let deadline = Instant::now() + REPLY_TIMEOUT;
    while Instant::now() < deadline {
        match read_msg(socket) {
            Ok(msg) => {
                if let Some(result) = pick(msg) {
                    return result;
                }
            }
            // 읽기 시간 초과는 아직 답이 없다는 뜻이다. 계속 기다린다.
            Err(e) if e.contains("timed out") || e.contains("시간") || e.contains("os error 10060") => {}
            Err(e) => return Err(e),
        }
    }
    Err("고담비가 답하지 않아요".into())
}

fn status_label(status: &MemberStatus) -> String {
    match status {
        MemberStatus::Offline => "쉬는 중(일을 주면 깨어남)".into(),
        MemberStatus::Starting => "깨어나는 중".into(),
        MemberStatus::Idle => "대기 중".into(),
        MemberStatus::Background { count } => format!("백그라운드에서 일하는 중({count}건)"),
        MemberStatus::Thinking => "생각 중".into(),
        MemberStatus::Responding => "답하는 중".into(),
        MemberStatus::UsingTool { tool } => format!("일하는 중({tool})"),
        MemberStatus::WaitingPermission => "승인 기다리는 중".into(),
        MemberStatus::Failed { .. } => "방금 실패함(일을 주면 다시 시작)".into(),
    }
}

fn team() -> Result<String, String> {
    let (_, hello) = connect()?;
    let ServerMsg::Hello { members, .. } = hello else { return Err("고담비에서 세션 목록을 받지 못했어요".into()) };
    let me = std::env::var("NH_MEMBER_ID").ok();
    let lines: Vec<String> = members
        .iter()
        .map(|m| {
            let mark = if me.as_deref() == Some(m.id.as_str()) { "  ← 나" } else { "" };
            format!("{}\t{}\t{}\t{}{mark}", m.id, m.name, m.role, status_label(&m.status))
        })
        .collect();
    Ok(format!("id\t이름\t역할\t지금\n{}", lines.join("\n")))
}

fn assign(args: &[String]) -> Result<String, String> {
    let mut to = None;
    let mut repo = None;
    let mut words = Vec::new();
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--repo" => repo = Some(it.next().ok_or("--repo 뒤에 저장소 경로가 필요해요")?.clone()),
            _ if to.is_none() => to = Some(arg.clone()),
            _ => words.push(arg.clone()),
        }
    }
    let to = to.ok_or_else(|| format!("받을 세션의 id가 필요해요\n\n{USAGE}"))?;
    let mut text = words.join(" ");
    if text.trim().is_empty() && !std::io::stdin().is_terminal() {
        let mut bytes = Vec::new();
        std::io::stdin().read_to_end(&mut bytes).map_err(|e| format!("표준 입력을 읽지 못했어요: {e}"))?;
        text = String::from_utf8_lossy(&bytes).into_owned();
    }
    if text.trim().is_empty() {
        return Err("넘길 일의 내용이 없어요. 글을 인자로 적거나 표준 입력으로 주세요".into());
    }

    let (mut socket, _) = connect()?;
    let from = std::env::var("NH_MEMBER_ID").ok().filter(|id| !id.is_empty());
    send(&mut socket, &ClientMsg::Assign { from, to: to.clone(), text, repo })?;
    wait_for(&mut socket, |msg| match msg {
        ServerMsg::Assigned { task_id, to, worktree } => {
            let mut out = format!("업무 #{task_id}번을 `{to}`에게 넘겼어요.");
            if let Some(path) = worktree {
                out.push_str(&format!("\n작업 폴더(worktree): {path}"));
            }
            out.push_str("\n기다리지 말고 턴을 끝내세요. 결과는 메시지로 와요.");
            Some(Ok(out))
        }
        ServerMsg::Error { message } => Some(Err(format!("넘기지 못했어요: {message}"))),
        _ => None,
    })
}

fn manuals() -> Result<String, String> {
    let (mut socket, _) = connect()?;
    send(&mut socket, &ClientMsg::ListManuals)?;
    wait_for(&mut socket, |msg| match msg {
        ServerMsg::Manuals { manuals } if manuals.is_empty() => Some(Ok("매뉴얼이 아직 없어요.".to_owned())),
        ServerMsg::Manuals { manuals } => Some(Ok(manuals
            .iter()
            .map(|m| {
                let owner = m.owner.as_ref().map_or(String::new(), |id| format!(" (담당: {id})"));
                format!("{}: {}{owner}\n  {}", m.name, m.description, m.path)
            })
            .collect::<Vec<_>>()
            .join("\n"))),
        ServerMsg::Error { message } => Some(Err(message)),
        _ => None,
    })
}
