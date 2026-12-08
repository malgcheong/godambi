//! Claude 계정 여럿을 등록해 두고 바꿔 쓴다.
//!
//! 이 컴퓨터의 로그인(`claude auth login`)은 그대로 두고, 더 쓰는 계정은 `claude setup-token` 이 주는
//! 1년짜리 토큰으로 등록한다. 쓰는 계정이 등록한 계정이면 세션을 띄울 때 그 토큰을 환경변수로 넘긴다.
//! 설정 폴더(대화 기록·스킬)는 계정이 바뀌어도 같아서, 하던 대화를 그대로 이어받는다.
//!
//! `setup-token` 은 터미널 화면(TUI)이라 가상 터미널에서 돌리고, 그 출력에서 로그인 주소와 토큰을 골라낸다.
//! 토큰은 데이터 폴더의 `claude-accounts.json`(내 계정만 읽기)에 두고 화면·로그에는 내보내지 않는다.

use crate::{
    connect,
    connect_job::{self, Slot},
    member::{Cmd, Shared},
};
use anyhow::{Context as _, Result, bail};
use nh_proto::{ClaudeAccount, EngineJob, RateLimitInfo, ServerMsg};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read as _, Write as _},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

/// 계정 등록 로그인의 [`EngineJob::engine`] 이름.
pub const JOB_ID: &str = "claude-account";
/// Claude Code 가 로그인 대신 쓰는 토큰 환경변수.
const TOKEN_ENV: &str = "CLAUDE_CODE_OAUTH_TOKEN";
const TOKEN_PREFIX: &str = "sk-ant-oat";
/// 로그인을 기다리는 시간.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// 토큰이 보인 뒤 출력이 이만큼 조용하면 다 그려진 것으로 본다(그리다 만 토큰을 집지 않으려는 것).
const SETTLE: Duration = Duration::from_millis(700);
/// 등록할 수 있는 계정 수.
const MAX_ACCOUNTS: usize = 8;
/// 한도 값을 적어 둘 때 「이 컴퓨터의 로그인」 을 가리키는 열쇠.
const LOCAL_KEY: &str = "";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    /// 지금 쓰는 계정. 없으면 이 컴퓨터의 로그인.
    #[serde(default)]
    active: Option<String>,
    #[serde(default)]
    accounts: Vec<Entry>,
    /// 계정마다 마지막으로 받은 한도 값.
    #[serde(default)]
    limits: HashMap<String, RateLimitInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    id: String,
    name: String,
    /// 어느 계정인지 알아보려고 사용자가 적어 둔 메일.
    #[serde(default)]
    email: Option<String>,
    token: String,
    added_ms: i64,
}

/// 이 컴퓨터 로그인의 메일: (물어본 적이 있는지, 받은 값). `claude auth status` 를 돌릴 때마다 채운다(connect.rs).
static LOCAL_EMAIL: Mutex<(bool, Option<String>)> = Mutex::new((false, None));

/// 이 컴퓨터 로그인의 메일(아직 모르면 없음).
pub fn local_email() -> Option<String> {
    LOCAL_EMAIL.lock().unwrap_or_else(|p| p.into_inner()).1.clone()
}

/// 이 컴퓨터 로그인의 메일을 한 번이라도 물어봤는지.
pub fn local_email_asked() -> bool {
    LOCAL_EMAIL.lock().unwrap_or_else(|p| p.into_inner()).0
}

/// `claude auth status` 가 알려 준 메일을 적어 둔다.
pub fn note_local_email(email: Option<String>) {
    *LOCAL_EMAIL.lock().unwrap_or_else(|p| p.into_inner()) = (true, email);
}

/// 읽고 고쳐 쓰는 동안 다른 요청이 끼어들지 않게 한다.
static WRITE: Mutex<()> = Mutex::new(());

fn file(data_dir: &Path) -> PathBuf {
    data_dir.join("claude-accounts.json")
}

fn load(data_dir: &Path) -> Saved {
    let Ok(text) = std::fs::read_to_string(file(data_dir)) else { return Saved::default() };
    serde_json::from_str(&text).unwrap_or_else(|e| {
        tracing::warn!("claude-accounts.json 을 읽지 못했어요(등록한 계정 없이 실행해요): {e}");
        Saved::default()
    })
}

fn save(data_dir: &Path, saved: &Saved) -> Result<()> {
    let path = file(data_dir);
    // 토큰이 들어 있으니 처음부터 나만 읽게 만든다.
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut out = options.open(&tmp).with_context(|| format!("{} 쓰기 실패", tmp.display()))?;
    out.write_all(serde_json::to_string_pretty(saved)?.as_bytes())?;
    out.sync_all().ok();
    drop(out);
    std::fs::rename(&tmp, &path).with_context(|| format!("{} 쓰기 실패", path.display()))
}

/// 세션을 띄울 때 덧붙일 환경변수. 등록한 계정을 쓰는 중이면 그 토큰, 아니면 없음.
pub fn env(data_dir: &Path) -> Vec<(String, String)> {
    let saved = load(data_dir);
    saved
        .active
        .as_deref()
        .and_then(|id| saved.accounts.iter().find(|a| a.id == id))
        .map(|a| vec![(TOKEN_ENV.to_owned(), a.token.clone())])
        .unwrap_or_default()
}

/// 화면에 보낼 계정 목록(토큰은 빼고).
pub fn msg(shared: &Shared) -> ServerMsg {
    let saved = load(&shared.data_dir);
    let active = saved.active.filter(|id| saved.accounts.iter().any(|a| &a.id == id));
    ServerMsg::ClaudeAccounts {
        accounts: saved
            .accounts
            .iter()
            .map(|a| ClaudeAccount { id: a.id.clone(), name: a.name.clone(), email: a.email.clone(), added_ms: a.added_ms })
            .collect(),
        active,
        local_email: local_email(),
        rate_limit: shared.rate_limit.lock().unwrap_or_else(|p| p.into_inner()).clone(),
    }
}

/// 쓰는 계정을 바꾼다. 일하는 중인 세션은 그 응답까지 앞 계정으로 하고, 다음 응답부터 새 계정으로 다시 띄운다.
pub fn use_account(shared: &Shared, id: Option<String>) -> Result<()> {
    let id = id.filter(|id| !id.is_empty());
    {
        let _guard = WRITE.lock().unwrap_or_else(|p| p.into_inner());
        let mut saved = load(&shared.data_dir);
        if let Some(id) = &id
            && !saved.accounts.iter().any(|a| &a.id == id)
        {
            bail!("등록되지 않은 계정이에요");
        }
        if saved.active == id {
            return Ok(());
        }
        switch(shared, &mut saved, id);
        save(&shared.data_dir, &saved)?;
    }
    tracing::info!("Claude 계정을 바꿨어요. 세션은 다음 응답부터 새 계정으로 실행돼요");
    changed(shared);
    Ok(())
}

/// 등록한 계정을 지운다. 쓰는 중이었으면 이 컴퓨터의 로그인으로 돌아간다.
pub fn remove(shared: &Shared, id: &str) -> Result<()> {
    {
        let _guard = WRITE.lock().unwrap_or_else(|p| p.into_inner());
        let mut saved = load(&shared.data_dir);
        if !saved.accounts.iter().any(|a| a.id == id) {
            bail!("등록되지 않은 계정이에요");
        }
        if saved.active.as_deref() == Some(id) {
            switch(shared, &mut saved, None);
        }
        saved.accounts.retain(|a| a.id != id);
        saved.limits.remove(id);
        save(&shared.data_dir, &saved)?;
    }
    changed(shared);
    Ok(())
}

/// 등록한 계정에 적어 둔 메일을 고친다(비우면 지운다). 표시만 바뀌고 세션은 그대로 돈다.
pub fn set_email(shared: &Shared, id: &str, email: Option<&str>) -> Result<()> {
    let email = clean_email(email)?;
    {
        let _guard = WRITE.lock().unwrap_or_else(|p| p.into_inner());
        let mut saved = load(&shared.data_dir);
        let Some(entry) = saved.accounts.iter_mut().find(|a| a.id == id) else { bail!("등록되지 않은 계정이에요") };
        entry.email = email;
        save(&shared.data_dir, &saved)?;
    }
    shared.broadcast(msg(shared));
    Ok(())
}

/// 쓰는 계정을 `next` 로 바꾸며 화면의 한도 값도 그 계정 것으로 바꾼다(저장은 부르는 쪽이 한다).
fn switch(shared: &Shared, saved: &mut Saved, next: Option<String>) {
    let mut limit = shared.rate_limit.lock().unwrap_or_else(|p| p.into_inner());
    let was = saved.active.clone().unwrap_or_else(|| LOCAL_KEY.to_owned());
    match limit.take() {
        Some(info) => saved.limits.insert(was, info),
        None => saved.limits.remove(&was),
    };
    *limit = saved.limits.get(next.as_deref().unwrap_or(LOCAL_KEY)).cloned();
    saved.active = next;
    drop(limit);
    shared.save_limits();
}

/// 계정이 바뀌었다: 모든 화면에 알리고, 세션들이 다음 응답에서 새 계정으로 다시 뜨게 한다.
fn changed(shared: &Shared) {
    shared.broadcast(msg(shared));
    let routes: Vec<_> = shared.routes.lock().unwrap_or_else(|p| p.into_inner()).values().cloned().collect();
    for route in routes {
        let _ = route.send(Cmd::RefreshPrompt);
    }
}

fn clean_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        bail!("계정 이름을 입력해 주세요");
    }
    if name.chars().count() > 30 || name.chars().any(char::is_control) {
        bail!("계정 이름은 30자 안으로 입력해 주세요");
    }
    Ok(name.to_owned())
}

/// 적어 둘 메일을 다듬는다. 비어 있으면 없는 것으로 본다.
fn clean_email(email: Option<&str>) -> Result<Option<String>> {
    let email = email.unwrap_or_default().trim();
    if email.is_empty() {
        return Ok(None);
    }
    if email.chars().count() > 100 || !email.contains('@') || email.chars().any(|c| c.is_control() || c.is_whitespace()) {
        bail!("이메일 주소를 확인해 주세요");
    }
    Ok(Some(email.to_owned()))
}

/// 계정을 하나 더 등록한다: 가상 터미널에서 `claude setup-token` 을 돌려 로그인 주소를 화면에 보내고,
/// 화면이 넘긴 코드를 입력해 토큰을 받는다.
pub fn add(shared: &Arc<Shared>, name: &str, email: Option<&str>) -> Result<()> {
    let name = clean_name(name)?;
    let email = clean_email(email)?;
    let saved = load(&shared.data_dir);
    if saved.accounts.len() >= MAX_ACCOUNTS {
        bail!("계정은 {MAX_ACCOUNTS}개까지 등록할 수 있어요");
    }
    if saved.accounts.iter().any(|a| a.name == name) {
        bail!("같은 이름의 계정이 이미 있어요");
    }
    if connect_job::jobs().get(JOB_ID).is_some_and(|s| s.job.state == "running") {
        bail!("이미 진행 중이에요");
    }
    let claude = connect::tool("claude").and_then(|tool| connect::tool_path(shared, tool)).context("먼저 Claude Code를 설치해 주세요")?;

    // 주소와 토큰이 줄바꿈으로 잘리지 않게 아주 넓은 화면으로 연다.
    let pty = native_pty_system()
        .openpty(PtySize { rows: 50, cols: 1000, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| anyhow::anyhow!("가상 터미널을 열지 못했어요: {e}"))?;
    let mut command = CommandBuilder::new(&claude);
    command.arg("setup-token");
    command.cwd(&shared.data_dir);
    command.env("PATH", connect_job::path_with(&claude));
    command.env("TERM", "xterm-256color");
    command.env("NO_COLOR", "1");
    // 이 컴퓨터의 브라우저를 저절로 열지 않는다. 열리면 거기 로그인된 계정으로 바로 끝나 버려, 다른 계정을 고를 수 없다.
    // Windows 에는 `true` 명령이 없을 수 있지만, 그때도 Claude Code 는 이 값을 부르다 그만둘 뿐 브라우저를 열지 않는다.
    command.env("BROWSER", "true");
    command.env_remove(TOKEN_ENV);
    let mut child = pty.slave.spawn_command(command).map_err(|e| anyhow::anyhow!("`claude setup-token` 명령을 실행하지 못했어요: {e}"))?;
    drop(pty.slave);
    let mut reader = pty.master.try_clone_reader().map_err(|e| anyhow::anyhow!("가상 터미널을 읽지 못했어요: {e}"))?;
    let writer = pty.master.take_writer().map_err(|e| anyhow::anyhow!("가상 터미널에 쓰지 못했어요: {e}"))?;
    // 코드를 넣는 쪽과 커서 위치를 답하는 쪽이 같이 쓴다.
    let writer = Arc::new(Mutex::new(writer));
    let mut killer = child.clone_killer();
    tracing::info!("Claude 계정 등록: claude setup-token 을 실행해요");

    let (input_tx, mut input_rx) = mpsc::unbounded_channel::<String>();
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    let job = EngineJob {
        engine: JOB_ID.to_owned(),
        action: "login".into(),
        state: "running".into(),
        command: "claude setup-token".into(),
        log: String::new(),
        url: None,
        user_code: None,
        wants_code: false,
        message: None,
    };
    connect_job::jobs().insert(JOB_ID.to_owned(), Slot { job: job.clone(), input: Some(input_tx), cancel: Some(cancel_tx) });
    shared.broadcast(ServerMsg::EngineJob { job });

    // 가상 터미널은 막히는 입출력이라 스레드로 돌리고 통로로 잇는다.
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let answer = writer.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut asks = CursorAsk::default();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    // Windows 의 가상 터미널(ConPTY)은 시작하며 커서 위치를 묻고, 답이 올 때까지 명령의 출력을 내보내지 않는다.
                    // 답하지 않으면 로그인 주소가 영영 오지 않아 「등록하는 중」 에서 멈춘다.
                    for _ in 0..asks.count(&buf[..n]) {
                        if cfg!(windows) {
                            let mut writer = answer.lock().unwrap_or_else(|p| p.into_inner());
                            let _ = writer.write_all(CURSOR_AT_HOME).and_then(|()| writer.flush());
                        }
                    }
                    if out_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    std::thread::spawn(move || {
        let send = |bytes: &[u8]| {
            let mut writer = writer.lock().unwrap_or_else(|p| p.into_inner());
            writer.write_all(bytes).and_then(|()| writer.flush())
        };
        while let Some(code) = input_rx.blocking_recv() {
            // 글자를 넣고 잠깐 뒤 엔터를 친다(붙여 넣은 글과 엔터가 한 덩어리로 가면 입력 칸이 엔터를 글자로 받기도 한다).
            if send(code.as_bytes()).is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
            if send(b"\r").is_err() {
                break;
            }
        }
    });
    let (exit_tx, mut exit_rx) = oneshot::channel::<bool>();
    std::thread::spawn(move || {
        let _ = exit_tx.send(child.wait().map(|s| s.success()).unwrap_or(false));
    });

    let shared = shared.clone();
    let master = pty.master;
    tokio::spawn(async move {
        let mut raw = String::new();
        let deadline = tokio::time::sleep(LOGIN_TIMEOUT);
        tokio::pin!(deadline);
        let mut exited = false;
        let mut out_open = true;
        // 토큰이 보이면 출력이 잠잠해질 때까지 조금 더 읽는다.
        let outcome: Result<String, (&str, Option<String>)> = loop {
            let token_seen = find_token(&plain(&raw)).is_some();
            tokio::select! {
                chunk = out_rx.recv(), if out_open => match chunk {
                    Some(bytes) => {
                        raw.push_str(&String::from_utf8_lossy(&bytes));
                        let text = plain(&raw);
                        let url = connect_job::find_url(&text);
                        connect_job::update(&shared, JOB_ID, |job| {
                            if job.url != url {
                                job.url = url;
                            }
                            job.wants_code = job.url.is_some();
                        });
                    }
                    None => out_open = false,
                },
                _ = tokio::time::sleep(SETTLE), if token_seen => break Ok(find_token(&plain(&raw)).unwrap_or_default()),
                ok = &mut exit_rx, if !exited => {
                    exited = true;
                    let _ = ok;
                }
                // 명령이 끝났으면 남은 출력을 잠깐 더 받고 마친다.
                _ = tokio::time::sleep(if out_open { Duration::from_secs(2) } else { Duration::ZERO }), if exited => {
                    break find_token(&plain(&raw)).ok_or(("failed", Some(last_words(&raw))));
                }
                _ = &mut cancel_rx => break Err(("cancelled", None)),
                _ = &mut deadline => break Err(("failed", Some(format!("{}분 안에 끝나지 않아 중단했어요", LOGIN_TIMEOUT.as_secs() / 60)))),
            }
        };
        let _ = killer.kill();
        drop(master);
        if let Some(slot) = connect_job::jobs().get_mut(JOB_ID) {
            slot.input = None;
            slot.cancel = None;
        }
        let (state, message) = match outcome {
            Ok(token) => {
                connect_job::update(&shared, JOB_ID, |job| {
                    job.wants_code = false;
                    job.url = None;
                    job.message = Some("로그인했어요. 계정을 확인하는 중이에요.".into());
                });
                match register(&shared, &name, email, token).await {
                    Ok(()) => ("done", Some(format!("「{name}」 계정을 등록했어요. 「이 계정 쓰기」를 누르면 전환돼요."))),
                    Err(e) => ("failed", Some(format!("{e:#}"))),
                }
            }
            Err((state, message)) => (state, message),
        };
        tracing::info!(state, "Claude 계정 등록: 끝났어요");
        connect_job::update(&shared, JOB_ID, |job| {
            job.state = state.into();
            job.wants_code = false;
            job.url = None;
            job.message = message;
        });
        shared.broadcast(msg(&shared));
    });
    Ok(())
}

/// 받은 토큰으로 한 번 물어봐서 쓸 수 있는지 확인하고 적어 둔다.
async fn register(shared: &Shared, name: &str, email: Option<String>, token: String) -> Result<()> {
    let env = vec![(TOKEN_ENV.to_owned(), token.clone())];
    if let Err(e) = crate::oneshot::ask_with(shared, "haiku", "ok 라고만 답해 줘.", &env).await {
        let text = format!("{e:#}");
        // 로그인이 틀린 것만 막는다. 망 문제나 한도로 실패한 것이면 토큰은 멀쩡할 수 있다.
        if text.contains("401") || text.to_ascii_lowercase().contains("authenticat") {
            bail!("받은 토큰으로 로그인하지 못했어요. 다시 시도해 주세요.");
        }
        tracing::warn!("새 계정 확인 호출이 실패했어요(등록은 해요): {}", redact(&text));
    }
    let _guard = WRITE.lock().unwrap_or_else(|p| p.into_inner());
    let mut saved = load(&shared.data_dir);
    if saved.accounts.iter().any(|a| a.token == token) {
        bail!("이미 등록한 계정이에요");
    }
    saved.accounts.push(Entry {
        id: format!("a{}", uuid::Uuid::new_v4().simple().to_string().chars().take(8).collect::<String>()),
        name: name.to_owned(),
        email,
        token,
        added_ms: crate::store::now_ms(),
    });
    save(&shared.data_dir, &saved)
}

/// 터미널 제어 코드를 뺀 글. 색 코드는 그냥 빼고, 커서를 옮기는 코드는 빈칸으로 바꾼다(낱말이 붙지 않게).
fn plain(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    let mut last = ' ';
                    for n in chars.by_ref() {
                        if ('@'..='~').contains(&n) {
                            last = n;
                            break;
                        }
                    }
                    if last != 'm' {
                        out.push(' ');
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(n) = chars.next() {
                        if n == '\u{7}' {
                            break;
                        }
                        if n == '\u{1b}' {
                            if chars.peek() == Some(&'\\') {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            }
        } else if c == '\r' || c == '\n' {
            out.push('\n');
        } else if c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

/// 터미널에게 커서 위치를 묻는 코드(DSR).
const CURSOR_ASK: &[u8] = b"\x1b[6n";
/// 그 답: 맨 윗줄 첫 칸.
const CURSOR_AT_HOME: &[u8] = b"\x1b[1;1R";

/// 출력에 커서 위치 물음이 몇 번 나왔는지 센다. 물음이 읽는 덩어리 사이에 걸쳐 와도 놓치지 않는다.
#[derive(Default)]
struct CursorAsk {
    /// 앞 덩어리의 끝(물음의 앞부분일 수 있는 만큼만).
    tail: Vec<u8>,
}

impl CursorAsk {
    fn count(&mut self, bytes: &[u8]) -> usize {
        self.tail.extend_from_slice(bytes);
        let found = self.tail.windows(CURSOR_ASK.len()).filter(|w| *w == CURSOR_ASK).count();
        let keep = self.tail.len().min(CURSOR_ASK.len() - 1);
        self.tail.drain(..self.tail.len() - keep);
        found
    }
}

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-' || c == '_'
}

/// 출력에서 가장 길게 이어진 토큰. 화면을 다시 그리며 여러 번 나올 수 있다.
fn find_token(text: &str) -> Option<String> {
    text.match_indices(TOKEN_PREFIX)
        .map(|(at, _)| text[at..].chars().take_while(|c| token_char(*c)).collect::<String>())
        .filter(|t| t.len() >= 40)
        .max_by_key(String::len)
}

/// 토큰처럼 보이는 글을 가린다.
fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(TOKEN_PREFIX) {
        out.push_str(&rest[..at]);
        out.push_str("(토큰 가림)");
        let skip: usize = rest[at..].chars().take_while(|c| token_char(*c)).map(char::len_utf8).sum();
        rest = &rest[at + skip..];
    }
    out.push_str(rest);
    out
}

/// 실패했을 때 보여 줄, 명령이 마지막으로 낸 말(빈 줄·테두리·진행 표시는 빼고).
fn last_words(raw: &str) -> String {
    let text = redact(&plain(raw));
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| l.chars().filter(|c| c.is_alphanumeric()).count() >= 4 && !l.starts_with("https://"))
        .collect();
    let mut tail: Vec<&str> = Vec::new();
    for line in lines.iter().rev() {
        if !tail.contains(line) {
            tail.push(line);
        }
        if tail.len() == 3 {
            break;
        }
    }
    tail.reverse();
    if tail.is_empty() { "로그인 명령이 토큰을 주지 않고 끝났어요".into() } else { connect_job::tail(&tail.join(" / "), 400) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdEfGhIjKlMnOp";

    #[test]
    fn 화면_출력에서_주소와_토큰을_찾는다() {
        let raw = format!(
            "\u{1b}[2J\u{1b}[H Browser didn't open? Use the URL below to sign in\r\nhttps://claude.ai/oauth/authorize?code=true&x=1\r\n\u{1b}[3A Paste code here if prompted\r\n\
             \u{1b}[32m✓\u{1b}[0m Long-lived authentication token created successfully!\r\n\r\nYour OAuth token (valid for 1 year):\r\n\r\n\u{1b}[33m{TOKEN}\u{1b}[0m\r\n\r\nStore this token securely."
        );
        let text = plain(&raw);
        assert_eq!(connect_job::find_url(&text).as_deref(), Some("https://claude.ai/oauth/authorize?code=true&x=1"));
        assert_eq!(find_token(&text).as_deref(), Some(TOKEN));
        // 그리다 만 짧은 조각보다 다 그린 것을 고른다.
        assert_eq!(find_token(&format!("{} \n{TOKEN}", &TOKEN[..45])).as_deref(), Some(TOKEN));
        assert_eq!(find_token("sk-ant-oat01-short"), None);
    }

    #[test]
    fn 실패_글에_토큰이_남지_않는다() {
        let words = last_words(&format!("Something went wrong\r\ntoken {TOKEN} rejected by server\r\n"));
        assert!(!words.contains("sk-ant-oat01-Ab"), "{words}");
        assert!(words.contains("(토큰 가림)") && words.contains("Something went wrong"));
    }

    #[test]
    fn 쓰는_계정의_토큰만_환경변수로_넘긴다() {
        let dir = std::env::temp_dir().join(format!("nh-accounts-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(env(&dir).is_empty());
        let entry = |id: &str, token: &str| Entry { id: id.into(), name: id.into(), email: None, token: token.into(), added_ms: 1 };
        let mut saved = Saved { active: None, accounts: vec![entry("a1", "t1"), entry("a2", "t2")], limits: HashMap::new() };
        save(&dir, &saved).unwrap();
        assert!(env(&dir).is_empty(), "이 컴퓨터의 로그인을 쓰면 토큰을 넘기지 않는다");
        saved.active = Some("a2".into());
        save(&dir, &saved).unwrap();
        assert_eq!(env(&dir), [(TOKEN_ENV.to_owned(), "t2".to_owned())]);
        // 지워진 계정을 가리키면 이 컴퓨터의 로그인으로 돈다.
        saved.active = Some("gone".into());
        save(&dir, &saved).unwrap();
        assert!(env(&dir).is_empty());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(std::fs::metadata(file(&dir)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 적어_둔_메일을_다듬고_옛_파일도_읽는다() {
        assert_eq!(clean_email(None).unwrap(), None);
        assert_eq!(clean_email(Some("   ")).unwrap(), None);
        assert_eq!(clean_email(Some(" me@example.com ")).unwrap(), Some("me@example.com".into()));
        assert!(clean_email(Some("메일 아님")).is_err());
        assert!(clean_email(Some("a b@example.com")).is_err());
        assert!(clean_email(Some(&format!("{}@example.com", "a".repeat(100)))).is_err());
        // 메일 칸이 생기기 전에 적은 파일도 그대로 읽힌다.
        let saved: Saved = serde_json::from_str(r#"{"accounts":[{"id":"a1","name":"회사","token":"t","added_ms":1}]}"#).unwrap();
        assert_eq!(saved.accounts[0].email, None);
        let saved: Saved = serde_json::from_str(r#"{"accounts":[{"id":"a1","name":"회사","email":"me@example.com","token":"t","added_ms":1}]}"#).unwrap();
        assert_eq!(saved.accounts[0].email.as_deref(), Some("me@example.com"));
    }

    #[test]
    fn 커서_위치_물음을_덩어리에_걸쳐도_센다() {
        let mut asks = CursorAsk::default();
        assert_eq!(asks.count(b"\x1b[6n\x1b[?9001h"), 1);
        assert_eq!(asks.count(b"hello \x1b["), 0);
        assert_eq!(asks.count(b"6n world \x1b[6n\x1b[6"), 2);
        assert_eq!(asks.count(b"n"), 1);
        // 이미 센 것을 다시 세지 않는다.
        assert_eq!(asks.count(b""), 0);
        assert_eq!(asks.count(b"\x1b[6m"), 0);
    }

    #[test]
    fn 계정_이름을_거른다() {
        assert_eq!(clean_name("  회사 ").unwrap(), "회사");
        assert!(clean_name(" ").is_err());
        assert!(clean_name(&"가".repeat(31)).is_err());
    }
}
