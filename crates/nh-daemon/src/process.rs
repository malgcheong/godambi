//! `claude` 프로세스 하나를 띄우고 stream-json 으로 주고받는다.
//!
//! 인자와 입력 형식은 실측으로 확정한 것이다. `docs/claude-cli-protocol.md` 참고.

use anyhow::{Context as _, Result, bail};
use nh_proto::PermissionDecision;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, Command},
    sync::{mpsc, oneshot},
};

/// 실패 사유로 보여 줄 stderr 마지막 줄 수.
const STDERR_TAIL_LINES: usize = 12;

#[derive(Debug, Clone)]
pub struct SpawnSpec {
    pub claude: PathBuf,
    pub cwd: PathBuf,
    pub model: Option<String>,
    /// 이어받을 세션. 없으면 새 세션.
    pub resume: Option<String>,
    /// `resume` 을 이어받되 새 세션 id 로 갈라 나간다(갈래 세션의 첫 실행).
    pub fork: bool,
    /// 시스템 프롬프트 뒤에 붙일 파일(PERSONA.md).
    pub persona_file: Option<PathBuf>,
    pub inherit_mcp: bool,
    /// `--chrome` 으로 Claude in Chrome 을 붙인다.
    pub chrome: bool,
    /// 자식 프로세스에 알려 줄 Git Bash 경로(Windows).
    pub git_bash: Option<PathBuf>,
    /// 덧붙일 환경변수(구성원 id, 데몬 주소).
    pub env: Vec<(String, String)>,
    /// 자동 메모리를 둘 폴더(`<데이터 폴더>/memory/…`). 없으면 Claude Code 가 정한 자리를 쓴다.
    pub memory_dir: Option<PathBuf>,
}

impl SpawnSpec {
    pub fn args(&self) -> Vec<String> {
        let mut args: Vec<String> = [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--replay-user-messages",
            // 사용자 전역 설정(훅, 플러그인)은 물려주지 않는다. 작업 폴더의 설정과 CLAUDE.md 만 읽는다.
            "--setting-sources",
            "project",
            // 파일 편집은 자동 허용, 그 밖의 승인 요청은 stdout 의 control_request 로 받는다.
            "--permission-mode",
            "acceptEdits",
            "--permission-prompt-tool",
            "stdio",
            // 선택지를 고르게 하는 질문 툴은 뺀다. 물어볼 것은 채팅에 글로 묻게 한다.
            "--disallowedTools",
            "AskUserQuestion",
        ]
        .map(str::to_owned)
        .into();
        if !self.inherit_mcp {
            args.push("--strict-mcp-config".into());
        }
        if self.chrome {
            args.push("--chrome".into());
        }
        if let Some(model) = &self.model {
            args.extend(["--model".into(), model.clone()]);
        }
        if let Some(session_id) = &self.resume {
            args.extend(["--resume".into(), session_id.clone()]);
            if self.fork {
                args.push("--fork-session".into());
            }
        }
        if let Some(file) = &self.persona_file {
            args.extend(["--append-system-prompt-file".into(), file.display().to_string()]);
        }
        // 설정 출처를 project 로 좁혀도 명령줄로 준 설정은 읽는다(2.1.330 에서 확인).
        // 기억 폴더로 가는 바로가기는 쓰기를 거절당해서, 폴더를 설정으로 정해 준다.
        if let Some(dir) = &self.memory_dir {
            let settings = serde_json::json!({ "autoMemoryDirectory": dir.display().to_string() });
            args.extend(["--settings".into(), settings.to_string()]);
        }
        args
    }
}

#[derive(Debug)]
pub enum ProcEvent {
    /// stdout 의 JSON 한 줄.
    Message(Value),
    /// 프로세스가 끝났다. 이 뒤로는 아무것도 오지 않는다.
    Exited { code: Option<i32>, stderr_tail: String },
}

pub struct ClaudeProcess {
    stdin: ChildStdin,
    /// 떨어뜨리면 읽기 작업이 프로세스를 죽인다.
    _kill: oneshot::Sender<()>,
}

impl ClaudeProcess {
    pub fn spawn(spec: &SpawnSpec) -> Result<(Self, mpsc::UnboundedReceiver<ProcEvent>)> {
        // 작업 폴더가 없어도 spawn 은 "No such file" 로 실패해서, claude 가 없는 것처럼 보인다. 먼저 가른다.
        if !spec.cwd.is_dir() {
            bail!("작업 폴더가 없어요: {} (구성원 편집에서 있는 폴더로 고쳐 주세요)", spec.cwd.display());
        }
        let mut command = Command::new(&spec.claude);
        command
            .args(spec.args())
            .current_dir(&spec.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // 헤드리스 세션은 백그라운드 작업 대기에 600초 상한이 있어, 넘으면 조용히 죽는다.
        command.env("CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS", "0");
        // 데몬 세션은 SDK(sdk-cli)로 판정돼 Artifact 도구가 기본으로 꺼진다. 켜 둔다(2026-11-27 사용자 결정).
        command.env("CLAUDE_CODE_ARTIFACT", "1");
        command.envs(spec.env.iter().map(|(key, value)| (key, value)));
        if let Some(git_bash) = &spec.git_bash {
            command.env("CLAUDE_CODE_GIT_BASH_PATH", git_bash);
        }
        // 데몬에 콘솔이 없어도 검은 창이 뜨지 않게 한다.
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);

        let mut child = command
            .spawn()
            .with_context(|| {
                format!(
                    "claude 실행 실패: {} (Claude Code 가 설치돼 있는지, PATH 나 config.toml 의 claude_path 로 찾을 수 있는지 확인해 주세요)",
                    spec.claude.display()
                )
            })?;
        let stdin = child.stdin.take().context("stdin 을 열지 못했어요")?;
        let stdout = child.stdout.take().context("stdout 을 열지 못했어요")?;
        let stderr = child.stderr.take().context("stderr 를 열지 못했어요")?;

        let tail = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL_LINES)));
        let stderr_task = tokio::spawn({
            let tail = tail.clone();
            async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    tracing::debug!(target: "claude_stderr", "{line}");
                    let mut tail = tail.lock().unwrap_or_else(|p| p.into_inner());
                    if tail.len() == STDERR_TAIL_LINES {
                        tail.pop_front();
                    }
                    tail.push_back(line);
                }
            }
        });

        let (tx, rx) = mpsc::unbounded_channel();
        let (kill_tx, mut kill_rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                tokio::select! {
                    line = lines.next_line() => match line {
                        Ok(Some(line)) => match serde_json::from_str::<Value>(&line) {
                            Ok(message) => {
                                if tx.send(ProcEvent::Message(message)).is_err() {
                                    break;
                                }
                            }
                            Err(_) => tracing::debug!(target: "claude_stdout", "JSON 이 아닌 줄: {line}"),
                        },
                        _ => break,
                    },
                    // 보낸 쪽이 사라졌거나 죽이라는 신호가 왔다.
                    _ = &mut kill_rx => {
                        let _ = child.start_kill();
                        break;
                    }
                }
            }
            let code = child.wait().await.ok().and_then(|status| status.code());
            // 손자 프로세스가 stderr 를 쥐고 있으면 끝나지 않을 수 있어 오래 기다리지 않는다.
            let _ = tokio::time::timeout(Duration::from_secs(1), stderr_task).await;
            let stderr_tail =
                tail.lock().unwrap_or_else(|p| p.into_inner()).iter().cloned().collect::<Vec<_>>().join("\n");
            let _ = tx.send(ProcEvent::Exited { code, stderr_tail });
        });

        Ok((Self { stdin, _kill: kill_tx }, rx))
    }

    async fn write(&mut self, value: &Value) -> Result<()> {
        let mut line = serde_json::to_vec(value)?;
        line.push(b'\n');
        self.stdin.write_all(&line).await.context("claude stdin 쓰기 실패")?;
        self.stdin.flush().await.context("claude stdin 비우기 실패")?;
        Ok(())
    }

    pub async fn send_user(&mut self, text: &str) -> Result<()> {
        self.write(&user_message(text)).await
    }

    pub async fn send_interrupt(&mut self) -> Result<()> {
        self.write(&interrupt_request(&uuid::Uuid::new_v4().to_string())).await
    }

    pub async fn send_permission(
        &mut self,
        request_id: &str,
        decision: &PermissionDecision,
        input: &Value,
    ) -> Result<()> {
        self.write(&permission_response(request_id, decision, input)).await
    }
}

pub fn user_message(text: &str) -> Value {
    json!({
        "type": "user",
        "message": { "role": "user", "content": text },
        "parent_tool_use_id": null,
    })
}

pub fn interrupt_request(request_id: &str) -> Value {
    json!({
        "type": "control_request",
        "request_id": request_id,
        "request": { "subtype": "interrupt" },
    })
}

/// 허용할 때는 요청에 실려 온 입력을 그대로 돌려줘야 한다.
pub fn permission_response(request_id: &str, decision: &PermissionDecision, input: &Value) -> Value {
    let body = match decision {
        PermissionDecision::Allow => json!({ "behavior": "allow", "updatedInput": input }),
        PermissionDecision::Deny { message } => json!({ "behavior": "deny", "message": message }),
    };
    json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": body },
    })
}

/// PATH 에서 실행 파일을 찾는다.
pub fn find_on_path(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|candidate| candidate.is_file())
}

/// claude 실행 파일. Windows 에서는 `.cmd` 래퍼를 직접 실행할 수 없어 `.exe` 만 찾는다.
///
/// 못 찾아도 데몬은 뜬다(처음 받은 사람이 화면의 「AI 연결」 안내를 볼 수 있어야 한다). 그때는 경고만 남기고
/// 이름 `claude` 를 돌려준다. 실제로 claude 를 띄우는 일만 「claude 실행 실패」 로 실패하고,
/// AI 연결 화면은 연결 안 됨으로 보인다(connect.rs 는 `is_file()` 로 다시 본다).
pub fn find_claude(configured: Option<&Path>) -> PathBuf {
    let names: &[&str] = if cfg!(windows) { &["claude.exe"] } else { &["claude"] };
    if let Some(path) = configured {
        if path.is_file() {
            return path.to_owned();
        }
        tracing::warn!("설정의 claude_path 에 파일이 없어요: {}. PATH 에서 찾아볼게요", path.display());
    }
    find_on_path(names).unwrap_or_else(|| {
        tracing::warn!("PATH 에서 claude 를 찾지 못했어요. Claude Code 를 설치하거나 config.toml 의 claude_path 로 지정해 주세요");
        PathBuf::from(names[0])
    })
}

/// 자식 프로세스에 넘겨줄 Git Bash 경로.
///
/// 데몬이 띄운 claude 는 Git Bash 를 스스로 찾지 못해 셸 툴이 PowerShell 로 돌았다(실측).
/// 이미 환경변수가 있으면 그대로 물려받으므로 `None` 을 돌려준다.
pub fn find_git_bash() -> Option<PathBuf> {
    if !cfg!(windows) || std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH").is_some() {
        return None;
    }
    // git.exe 는 <Git>/cmd 나 <Git>/mingw64/bin 에 있고, bash.exe 는 <Git>/bin 에 있다.
    let git = find_on_path(&["git.exe"])?;
    git.ancestors().map(|dir| dir.join("bin").join("bash.exe")).find(|bash| bash.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> SpawnSpec {
        SpawnSpec {
            claude: "claude".into(),
            cwd: ".".into(),
            model: None,
            resume: None,
            fork: false,
            persona_file: None,
            inherit_mcp: false,
            chrome: false,
            git_bash: None,
            env: Vec::new(),
            memory_dir: None,
        }
    }

    #[test]
    fn 작업_폴더가_없으면_claude_탓을_하지_않는다() {
        let missing = std::env::temp_dir().join(format!("nh-no-such-dir-{}", uuid::Uuid::new_v4()));
        let err = ClaudeProcess::spawn(&SpawnSpec { cwd: missing.clone(), ..spec() }).err().unwrap().to_string();
        assert!(err.contains("작업 폴더가 없어요"), "{err}");
        assert!(err.contains(&missing.display().to_string()), "{err}");
    }

    #[test]
    fn 기본_인자() {
        let args = spec().args();
        for pair in [
            ["--input-format", "stream-json"],
            ["--output-format", "stream-json"],
            ["--setting-sources", "project"],
            ["--permission-mode", "acceptEdits"],
            ["--permission-prompt-tool", "stdio"],
            ["--disallowedTools", "AskUserQuestion"],
        ] {
            assert!(args.windows(2).any(|w| w == pair), "{pair:?} 가 없음: {args:?}");
        }
        assert!(args.contains(&"--strict-mcp-config".to_owned()));
        assert!(!args.iter().any(|a| a == "--resume" || a == "--model" || a == "--bare" || a == "--chrome"));
    }

    #[test]
    fn 선택_인자() {
        let args = SpawnSpec {
            model: Some("sonnet".into()),
            resume: Some("abc".into()),
            persona_file: Some("p.md".into()),
            inherit_mcp: true,
            chrome: true,
            ..spec()
        }
        .args();
        assert!(args.windows(2).any(|w| w == ["--model", "sonnet"]));
        assert!(args.windows(2).any(|w| w == ["--resume", "abc"]));
        assert!(args.windows(2).any(|w| w == ["--append-system-prompt-file", "p.md"]));
        assert!(!args.contains(&"--strict-mcp-config".to_owned()));
        assert!(args.contains(&"--chrome".to_owned()));
        assert!(!args.contains(&"--settings".to_owned()), "기억 폴더를 안 주면 설정도 안 넘긴다");
        let args = SpawnSpec { memory_dir: Some("/d/memory/ops".into()), ..spec() }.args();
        assert!(args.windows(2).any(|w| w == ["--settings", r#"{"autoMemoryDirectory":"/d/memory/ops"}"#]), "{args:?}");
    }

    #[test]
    fn 갈래는_이어받으며_새_id() {
        let args = SpawnSpec { resume: Some("abc".into()), fork: true, ..spec() }.args();
        assert!(args.windows(2).any(|w| w == ["--resume", "abc"]));
        assert!(args.contains(&"--fork-session".to_owned()));
        // 이어받을 세션이 없으면 갈래 표시는 아무 일도 하지 않는다.
        assert!(!SpawnSpec { fork: true, ..spec() }.args().contains(&"--fork-session".to_owned()));
    }

    #[test]
    fn 입력_메시지_모양은_실측과_같다() {
        // 값으로 비교한다. 키 순서는 다른 크레이트가 켜는 serde_json 기능에 따라 달라진다.
        assert_eq!(
            user_message("안녕"),
            json!({"type":"user","message":{"role":"user","content":"안녕"},"parent_tool_use_id":null})
        );
        assert_eq!(
            interrupt_request("r1"),
            json!({"type":"control_request","request_id":"r1","request":{"subtype":"interrupt"}})
        );
        let input = json!({"file_path": "a.txt"});
        assert_eq!(
            permission_response("r2", &PermissionDecision::Allow, &input)["response"],
            json!({"subtype":"success","request_id":"r2","response":{"behavior":"allow","updatedInput":{"file_path":"a.txt"}}})
        );
        assert_eq!(
            permission_response("r3", &PermissionDecision::Deny { message: "안 돼".into() }, &input)["response"]
                ["response"],
            json!({"behavior":"deny","message":"안 돼"})
        );
    }
}
