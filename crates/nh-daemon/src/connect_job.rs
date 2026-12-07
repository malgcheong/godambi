//! 「AI 연결」 화면의 「설치」·「로그인」 버튼.
//!
//! 정해진 명령만 돌린다: `npm install -g <꾸러미>` 와 도구마다 터미널 없이 되는 로그인 명령.
//! 셸을 거치지 않고, 화면이 보낸 글은 명령줄에 넣지 않는다(인증 코드만 그 명령의 입력으로 넘긴다).
//! 출력에서 로그인 주소와 일회용 코드를 골라 화면에 보낸다.

use crate::{
    connect::{self, find_tool},
    member::Shared,
};
use anyhow::{bail, Result};
use nh_proto::{EngineActionKind, EngineJob, ServerMsg};
use std::{
    collections::HashMap,
    path::Path,
    process::Stdio,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::{mpsc, oneshot},
};

/// 이만큼 지나도 안 끝나면 그만둔다(Codex 일회용 코드가 15분 간다).
const JOB_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// 화면에 보내는 출력의 끝부분 길이(글자).
const LOG_CHARS: usize = 6000;

pub(crate) struct Slot {
    pub(crate) job: EngineJob,
    pub(crate) input: Option<mpsc::UnboundedSender<String>>,
    pub(crate) cancel: Option<oneshot::Sender<()>>,
}

static JOBS: LazyLock<Mutex<HashMap<String, Slot>>> = LazyLock::new(Default::default);

pub(crate) fn jobs() -> std::sync::MutexGuard<'static, HashMap<String, Slot>> {
    JOBS.lock().unwrap_or_else(|e| e.into_inner())
}

/// 지금 알고 있는 일들(새로 연 화면에 보여 주려고).
pub fn snapshot() -> Vec<EngineJob> {
    jobs().values().map(|s| s.job.clone()).collect()
}

pub fn act(shared: &Arc<Shared>, engine: &str, action: EngineActionKind) -> Result<()> {
    if action == EngineActionKind::Cancel {
        if let Some(cancel) = jobs().get_mut(engine).and_then(|s| s.cancel.take()) {
            let _ = cancel.send(());
        }
        return Ok(());
    }
    if jobs().get(engine).is_some_and(|s| s.job.state == "running") {
        bail!("이미 진행 중이에요");
    }
    let (program, args, label): (std::path::PathBuf, Vec<String>, &str) = if engine == crate::remote::JOB_ID {
        // 원격 접속: Tailscale 로그인만 여기서 돌린다(깔기는 운영체제 권한이 필요해 내려받기 주소로 안내한다).
        if action != EngineActionKind::Login {
            bail!("Tailscale은 다운로드 페이지에서 설치해 주세요");
        }
        let Some(path) = crate::remote::find_tailscale() else { bail!("Tailscale이 설치되어 있지 않아요") };
        (path, vec!["login".into()], "login")
    } else {
    let Some(tool) = connect::tool(engine) else { bail!("모르는 AI 도구예요: {engine}") };
    if !tool.supported {
        bail!("이 도구는 아직 세션에 쓸 수 없어요");
    }
    match action {
        EngineActionKind::Install => {
            let Some(npm) = find_tool("npm") else {
                bail!("npm이 없어요. Node.js(https://nodejs.org)를 먼저 설치해 주세요.");
            };
            // 이미 깔려 있으면 업데이트가 된다. 버전을 붙이지 않으면 npm 이 옛 버전을 그대로 둘 수 있다.
            let mut args = vec!["install".to_owned(), "-g".to_owned(), format!("{}@latest", tool.package)];
            // npm 이 전역으로 까는 곳에 쓸 수 없으면(관리자 폴더) 내 폴더에 깐다.
            if let Some(prefix) = user_prefix(&npm) {
                args.push("--prefix".into());
                args.push(prefix.to_string_lossy().into_owned());
            }
            (npm, args, "install")
        }
        EngineActionKind::Login => {
            let Some(path) = connect::tool_path(shared, tool) else { bail!("먼저 설치해 주세요") };
            (path, tool.login_args.iter().map(|a| (*a).to_owned()).collect(), "login")
        }
        EngineActionKind::Cancel => unreachable!(),
    }
    };
    let shown = format!(
        "{} {}",
        program.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        args.join(" ")
    );

    let mut command = Command::new(&program);
    command
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("NO_COLOR", "1")
        .env("PATH", path_with(&program));
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|e| anyhow::anyhow!("`{shown}` 명령을 실행하지 못했어요: {e}"))?;
    tracing::info!(engine, command = %shown, "AI 연결: 명령을 돌려요");

    let (input_tx, mut input_rx) = mpsc::unbounded_channel::<String>();
    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
    let job = EngineJob {
        engine: engine.to_owned(),
        action: label.to_owned(),
        state: "running".into(),
        command: shown,
        log: String::new(),
        url: None,
        user_code: None,
        wants_code: false,
        message: None,
    };
    jobs().insert(engine.to_owned(), Slot { job: job.clone(), input: Some(input_tx), cancel: Some(cancel_tx) });
    shared.broadcast(ServerMsg::EngineJob { job });

    if let Some(mut stdin) = child.stdin.take() {
        tokio::spawn(async move {
            while let Some(line) = input_rx.recv().await {
                if stdin.write_all(format!("{line}\n").as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
    }
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    if let Some(out) = child.stdout.take() {
        tokio::spawn(pump(out, out_tx.clone()));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(pump(err, out_tx.clone()));
    }
    drop(out_tx);

    let shared = shared.clone();
    let engine = engine.to_owned();
    let wants_code = engine == "claude" && label == "login";
    tokio::spawn(async move {
        let mut raw = String::new();
        let deadline = tokio::time::sleep(JOB_TIMEOUT);
        tokio::pin!(deadline);
        let mut cancel_rx = cancel_rx;
        let mut out_open = true;
        let outcome: (&str, Option<String>) = loop {
            tokio::select! {
                chunk = out_rx.recv(), if out_open => match chunk {
                    Some(bytes) => {
                        raw.push_str(&String::from_utf8_lossy(&bytes));
                        update(&shared, &engine, |job| {
                            job.log = tail(&strip_ansi(&raw), LOG_CHARS);
                            job.url = find_url(&job.log);
                            job.user_code = find_user_code(&job.log);
                            // 코드가 틀리면 Claude 가 이유를 내고 다시 기다리므로, 도는 동안은 계속 받는다.
                            job.wants_code = wants_code && job.url.is_some();
                        });
                    }
                    None => out_open = false,
                },
                status = child.wait(), if !out_open => break match status {
                    Ok(s) if s.success() => ("done", None),
                    Ok(s) => ("failed", Some(format!("명령이 실패했어요(종료 코드 {})", s.code().unwrap_or(-1)))),
                    Err(e) => ("failed", Some(format!("명령을 기다리지 못했어요: {e}"))),
                },
                _ = &mut cancel_rx => {
                    let _ = child.kill().await;
                    break ("cancelled", None);
                }
                _ = &mut deadline => {
                    let _ = child.kill().await;
                    break ("failed", Some(format!("{}분 안에 끝나지 않아 중단했어요", JOB_TIMEOUT.as_secs() / 60)));
                }
            }
        };
        let (state, message) = outcome;
        tracing::info!(engine = %engine, state, "AI 연결: 명령이 끝났어요");
        if let Some(slot) = jobs().get_mut(&engine) {
            slot.input = None;
            slot.cancel = None;
        }
        update(&shared, &engine, |job| {
            job.state = state.into();
            job.wants_code = false;
            job.message = match state {
                "done" => Some(if job.action == "install" { "설치했어요".into() } else { "로그인했어요".into() }),
                _ => message,
            };
        });
        // 깔기·로그인이 끝났으니 상태를 다시 재서 모든 화면에 보낸다.
        if engine == crate::remote::JOB_ID {
            let info = crate::remote::probe(&shared).await;
            shared.broadcast(ServerMsg::Remote { info });
        } else {
            let engines = connect::probe(&shared).await;
            shared.broadcast(ServerMsg::Engines { engines });
        }
    });
    Ok(())
}

/// 로그인 중인 명령에 인증 코드를 넘긴다.
pub fn send_code(engine: &str, code: &str) -> Result<()> {
    let code = code.trim();
    if code.is_empty() || code.len() > 2000 || code.contains(['\n', '\r']) {
        bail!("코드가 올바르지 않아요");
    }
    let mut jobs = jobs();
    let Some(slot) = jobs.get_mut(engine).filter(|s| s.job.state == "running" && s.job.action == "login") else {
        bail!("로그인 중이 아니에요. 「로그인」을 다시 눌러 주세요.");
    };
    let Some(input) = &slot.input else { bail!("로그인 명령이 이미 끝났어요") };
    input.send(code.to_owned()).map_err(|_| anyhow::anyhow!("로그인 명령이 이미 끝났어요"))?;
    slot.job.message = Some("코드를 넘겼어요. 확인하는 중이에요.".into());
    Ok(())
}

pub(crate) fn update(shared: &Shared, engine: &str, f: impl FnOnce(&mut EngineJob)) {
    let job = {
        let mut jobs = jobs();
        let Some(slot) = jobs.get_mut(engine) else { return };
        f(&mut slot.job);
        slot.job.clone()
    };
    shared.broadcast(ServerMsg::EngineJob { job });
}

async fn pump(mut reader: impl AsyncRead + Unpin, tx: mpsc::UnboundedSender<Vec<u8>>) {
    let mut buf = vec![0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        }
    }
}

/// `npm install -g` 가 까는 곳(`npm config get prefix`)에 이 사용자가 쓸 수 없을 때 대신 쓸 곳(`~/.local`).
/// macOS 의 Node.js 공식 설치본과 Linux 배포판 꾸러미는 `/usr/local`·`/usr` 에 깔려서, 관리자 권한 없이는
/// `npm install -g` 가 `EACCES` 로 실패한다. `~/.local/bin` 은 데몬이 도구를 찾는 곳이라 깔면 바로 잡힌다.
/// 쓸 수 있거나 알 수 없으면 `None`(npm 이 정한 곳 그대로).
fn user_prefix(npm: &Path) -> Option<std::path::PathBuf> {
    // Windows 는 `%APPDATA%\npm` 이라 늘 쓸 수 있다.
    if !cfg!(unix) {
        return None;
    }
    let out = std::process::Command::new(npm)
        .args(["config", "get", "prefix"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .env("PATH", path_with(npm))
        .output()
        .ok()?;
    let prefix = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if !out.status.success() || prefix.is_empty() || prefix_writable(Path::new(&prefix)) {
        return None;
    }
    let home = std::env::var_os("HOME").filter(|h| !h.is_empty())?;
    Some(Path::new(&home).join(".local"))
}

/// npm 이 이 prefix 에 꾸러미(`lib/node_modules`)와 실행 파일(`bin`)을 놓을 수 있는가.
fn prefix_writable(prefix: &Path) -> bool {
    can_write(&prefix.join("lib").join("node_modules")) && can_write(&prefix.join("bin"))
}

/// 이 폴더에(없으면 만들어질 자리의 가장 가까운 위 폴더에) 파일을 만들 수 있는가. 직접 만들어 보고 지운다.
fn can_write(dir: &Path) -> bool {
    let Some(base) = dir.ancestors().find(|p| p.is_dir()) else { return false };
    let probe = base.join(format!(".godambi-write-{}", std::process::id()));
    let made = std::fs::File::create(&probe).is_ok();
    let _ = std::fs::remove_file(&probe);
    made
}

/// 실행 파일이 있는 폴더를 PATH 앞에 붙인다. npm·codex·claude 는 `#!/usr/bin/env node` 라서
/// 데몬(launchd)의 짧은 PATH 로는 node 를 못 찾을 수 있다. node 는 보통 npm 과 같은 폴더에 있다.
pub(crate) fn path_with(program: &Path) -> std::ffi::OsString {
    let mut dirs: Vec<std::path::PathBuf> = program.parent().map(|d| vec![d.to_path_buf()]).unwrap_or_default();
    if let Some(npm) = find_tool("npm").and_then(|p| p.parent().map(Path::to_path_buf)) {
        dirs.push(npm);
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// 터미널 색·커서 코드를 뺀다.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        chars.next();
                        if ('@'..='~').contains(&n) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // OSC: BEL 이나 ESC \ 까지.
                    chars.next();
                    while let Some(n) = chars.next() {
                        if n == '\u{7}' || (n == '\u{1b}' && chars.peek() == Some(&'\\')) {
                            if n == '\u{1b}' {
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
        } else if c == '\r' {
            // 같은 줄을 다시 쓰는 진행 표시는 줄바꿈으로 본다.
            if chars.peek() != Some(&'\n') {
                out.push('\n');
            }
        } else if c == '\n' || c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

pub(crate) fn tail(text: &str, chars: usize) -> String {
    let count = text.chars().count();
    if count <= chars {
        return text.to_owned();
    }
    text.chars().skip(count - chars).collect()
}

/// 출력에서 처음 나온 https 주소.
pub(crate) fn find_url(text: &str) -> Option<String> {
    let start = text.find("https://")?;
    let url: String = text[start..].chars().take_while(|c| !c.is_whitespace() && *c != '"' && *c != '\'').collect();
    let url = url.trim_end_matches(['.', ',', ')', '>']);
    (url.len() > "https://".len()).then(|| url.to_owned())
}

/// Codex 의 일회용 코드: 「XXXX-XXXXX」 처럼 대문자·숫자와 `-` 하나로 된 한 줄.
fn find_user_code(text: &str) -> Option<String> {
    text.lines().map(str::trim).find(|line| {
        let Some((a, b)) = line.split_once('-') else { return false };
        let ok = |p: &str| (3..=6).contains(&p.len()) && p.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
        ok(a) && ok(b)
    })
    .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_출력에서_주소와_코드를_찾는다() {
        let out = "\nWelcome to Codex [v0.162.1]\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n\
                   1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device\n\n\
                   2. Enter this one-time code (expires in 15 minutes)\n   UZBK-JQUVX\n";
        assert_eq!(find_url(out).as_deref(), Some("https://auth.openai.com/codex/device"));
        assert_eq!(find_user_code(out).as_deref(), Some("UZBK-JQUVX"));
    }

    #[test]
    fn claude_출력에서_주소를_찾고_코드는_없다() {
        let out = "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?z-Ha_vT35\nPaste code here if prompted > ";
        assert_eq!(find_url(out).as_deref(), Some("https://claude.ai/oauth/authorize?z-Ha_vT35"));
        assert_eq!(find_user_code(out), None);
    }

    #[test]
    fn 색_코드와_되돌림을_뺀다() {
        assert_eq!(strip_ansi("\u{1b}[31m빨강\u{1b}[0m\r\n줄\r진행"), "빨강\n줄\n진행");
        assert_eq!(strip_ansi("\u{1b}]0;제목\u{7}본문"), "본문");
    }

    #[test]
    fn 쓸_수_있는_prefix_인지_본다() {
        let dir = std::env::temp_dir().join(format!("nh-npm-prefix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // 아직 `lib/node_modules`·`bin` 이 없어도, 만들 수 있는 자리면 쓸 수 있는 것이다.
        assert!(prefix_writable(&dir));
        assert!(std::fs::read_dir(&dir).unwrap().next().is_none(), "시험 파일을 남기면 안 된다");
        // 읽기 전용 폴더에는 못 쓴다(관리자는 어디든 쓸 수 있으니 그때는 보지 않는다).
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let locked = dir.join("locked");
            std::fs::create_dir_all(locked.join("lib")).unwrap();
            std::fs::set_permissions(locked.join("lib"), std::fs::Permissions::from_mode(0o555)).unwrap();
            std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
            if std::fs::File::create(locked.join("x")).is_err() {
                assert!(!prefix_writable(&locked));
            }
            let _ = std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755));
            let _ = std::fs::set_permissions(locked.join("lib"), std::fs::Permissions::from_mode(0o755));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn 끝부분만_남긴다() {
        assert_eq!(tail("가나다라", 2), "다라");
        assert_eq!(tail("ab", 5), "ab");
    }
}
