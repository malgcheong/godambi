//! 「AI 연결」: 구성원을 돌릴 수 있는 AI 도구(Claude Code, Codex)가
//! 이 컴퓨터에 깔려 있고 로그인돼 있는지 살핀다.
//!
//! 깔기·로그인은 화면의 버튼으로 정해진 명령만 돌린다(`connect_job.rs`). 셸을 열지 않는다.
//! 계정 정보 가운데 화면에 보내는 것은 이 컴퓨터 로그인의 메일뿐이다(「계정」 줄에서 어느 계정인지 알아보게, `accounts.rs`).
//! 조직 이름 같은 나머지는 읽지 않는다.

use crate::{member::Shared, process::find_on_path};
use anyhow::{Context as _, bail};
use nh_proto::{EngineInfo, ModelOption};
use serde_json::Value;
use std::{path::Path, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader},
    process::Command,
};

/// 도구 하나에 명령 하나를 돌릴 때 기다리는 시간.
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

pub(crate) struct Tool {
    pub id: &'static str,
    name: &'static str,
    vendor: &'static str,
    pub supported: bool,
    pub bin: &'static str,
    install: &'static str,
    login: &'static str,
    /// `npm install -g` 로 깔 꾸러미.
    pub package: &'static str,
    /// 터미널 없이 로그인하는 명령의 인자. 주소(와 코드)를 출력하고 기다린다.
    pub login_args: &'static [&'static str],
}

pub(crate) fn tool(id: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.id == id)
}

/// 도구의 실행 파일. Claude 는 데몬이 쓰는 것을 먼저 본다.
pub(crate) fn tool_path(shared: &Shared, tool: &Tool) -> Option<std::path::PathBuf> {
    if tool.id == "claude" && shared.claude.is_file() { Some(shared.claude.clone()) } else { find_tool(tool.bin) }
}

const TOOLS: [Tool; 2] = [
    Tool {
        id: "claude",
        name: "Claude Code",
        vendor: "Anthropic",
        supported: true,
        bin: "claude",
        install: "npm install -g @anthropic-ai/claude-code",
        login: "claude auth login",
        package: "@anthropic-ai/claude-code",
        // 주소를 내고 「Paste code here if prompted >」 로 붙여 넣을 코드를 기다린다.
        login_args: &["auth", "login"],
    },
    Tool {
        id: "codex",
        name: "Codex CLI",
        vendor: "OpenAI",
        supported: true,
        bin: "codex",
        install: "npm install -g @openai/codex",
        login: "codex login",
        package: "@openai/codex",
        // 주소와 일회용 코드를 내고, 다른 기기에서 입력할 때까지 기다린다(15분).
        login_args: &["login", "--device-auth"],
    },
];

pub async fn probe(shared: &Arc<Shared>) -> Vec<EngineInfo> {
    let checks = TOOLS.iter().map(|tool| {
        let path = tool_path(shared, tool);
        async move { probe_one(tool, path.as_deref()).await }
    });
    let email_before = crate::accounts::local_email();
    let engines = futures_util::future::join_all(checks).await;
    if crate::accounts::local_email() != email_before {
        shared.broadcast(crate::accounts::msg(shared));
    }
    if let Some(codex) = engines.iter().find(|e| e.id == "codex") {
        codex_state_seen(shared, codex.logged_in, codex.version.clone());
    }
    engines
}

/// 마지막으로 본 Codex 로그인 상태와 버전. 바뀌면 기억해 둔 모델 목록을 버린다.
type CodexState = (Option<bool>, Option<String>);
static CODEX_STATE: std::sync::Mutex<Option<CodexState>> = std::sync::Mutex::new(None);

/// Codex 는 로그인 전에는 자기에게 든 기본 목록(옛 모델 포함)을, 로그인 뒤에는 계정이 쓸 수 있는 목록을 준다.
/// 옛 버전 Codex 는 새 모델을 모르니 업데이트하면 목록도 바뀐다.
/// 로그인 상태나 버전이 바뀌었는데 옛 목록을 계속 주면 계정이 못 쓰는 모델을 고르게 된다.
/// 그래서 바뀌면 목록을 버리고, 이미 목록을 받아 간 화면이 있을 수 있으니 새로 받아 모두에게 보낸다.
fn codex_state_seen(shared: &Arc<Shared>, logged_in: Option<bool>, version: Option<String>) {
    let now = (logged_in, version);
    let changed = {
        let mut last = CODEX_STATE.lock().unwrap_or_else(|p| p.into_inner());
        let changed = last.as_ref() != Some(&now);
        *last = Some(now.clone());
        changed
    };
    if !changed {
        return;
    }
    let had_list = CODEX_MODELS.lock().unwrap_or_else(|p| p.into_inner()).take().is_some();
    if !had_list {
        return;
    }
    tracing::info!(logged_in = ?now.0, version = ?now.1, "Codex 로그인 상태나 버전이 바뀌어 모델 목록을 다시 받아요");
    let shared = shared.clone();
    tokio::spawn(async move {
        let (models, default_model, problem) = match codex_models(true).await {
            Ok((models, default)) => (models, default, None),
            Err(e) => (Vec::new(), None, Some(format!("{e:#}"))),
        };
        shared.broadcast(nh_proto::ServerMsg::EngineModels {
            engine: nh_proto::Engine::Codex,
            models,
            default_model,
            problem,
        });
    });
}

async fn probe_one(tool: &Tool, path: Option<&Path>) -> EngineInfo {
    let mut info = EngineInfo {
        id: tool.id.into(),
        name: tool.name.into(),
        vendor: tool.vendor.into(),
        supported: tool.supported,
        path: path.map(|p| p.display().to_string()),
        version: None,
        latest: None,
        outdated: false,
        logged_in: None,
        login_method: None,
        install: tool.install.into(),
        login: tool.login.into(),
        problem: None,
    };
    let Some(path) = path else { return info };
    let (version, latest) = tokio::join!(run(path, &["--version"]), latest_version(tool.package));
    match version {
        Ok((_, out)) => info.version = out.lines().next().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()),
        Err(e) => info.problem = Some(e),
    }
    info.outdated = match (info.version.as_deref().and_then(parse_version), latest.as_deref().and_then(parse_version)) {
        (Some(have), Some(newest)) => have < newest,
        _ => false,
    };
    info.latest = latest;
    let (logged_in, method) = match tool.id {
        "claude" => match run(path, &["auth", "status"]).await {
            Ok((_, out)) => {
                crate::accounts::note_local_email(read_claude_email(&out));
                read_claude_status(&out)
            }
            Err(e) => {
                info.problem.get_or_insert(e);
                (None, None)
            }
        },
        "codex" => match run(path, &["login", "status"]).await {
            Ok((ok, out)) => read_codex_status(ok, &out),
            Err(e) => {
                info.problem.get_or_insert(e);
                (None, None)
            }
        },
        _ => (None, None),
    };
    // 구성원으로 못 쓰는 도구는 로그인 흔적이 있어도 「연결됨」 으로 보이지 않게 한다.
    if !tool.supported {
        return info;
    }
    info.logged_in = logged_in;
    info.login_method = method;
    info
}

/// npm 에 올라 있는 꾸러미의 최신 버전. npm 이 없거나 인터넷이 안 되면 `None`.
async fn latest_version(package: &str) -> Option<String> {
    let npm = find_tool("npm")?;
    match run(&npm, &["view", package, "version"]).await {
        Ok((true, out)) => out.lines().map(str::trim).find(|l| parse_version(l).is_some()).map(str::to_owned),
        _ => None,
    }
}

/// 「codex-cli 0.162.1」, 「2.1.3 (Claude Code)」 같은 글에서 처음 나오는 x.y.z 를 숫자로 꺼낸다.
fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    text.split(|c: char| c.is_whitespace() || c == '(' || c == ')' || c == 'v').find_map(|word| {
        let core = word.split(['-', '+']).next()?;
        let mut parts = core.split('.');
        let v = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
        parts.next().is_none().then_some(v)
    })
}

/// 이 컴퓨터 로그인의 메일을 다시 물어본다(계정 목록을 처음 달라고 할 때). 달라졌으면 모든 화면에 계정 목록을 다시 보낸다.
pub async fn refresh_local_email(shared: Arc<Shared>) {
    let Some(path) = tool("claude").and_then(|tool| tool_path(&shared, tool)) else {
        crate::accounts::note_local_email(None);
        return;
    };
    let before = crate::accounts::local_email();
    match run(&path, &["auth", "status"]).await {
        Ok((_, out)) => crate::accounts::note_local_email(read_claude_email(&out)),
        Err(e) => tracing::warn!("Claude 로그인 상태를 읽지 못했어요: {e}"),
    }
    if crate::accounts::local_email() != before {
        shared.broadcast(crate::accounts::msg(&shared));
    }
}

/// `claude auth status` 의 JSON 에서 로그인한 계정의 메일만 꺼낸다. 로그인하지 않았으면 없다.
fn read_claude_email(out: &str) -> Option<String> {
    let value = serde_json::from_str::<serde_json::Value>(out).ok()?;
    if value.get("loggedIn").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    let email = value.get("email")?.as_str()?.trim();
    (!email.is_empty() && email.len() <= 200).then(|| email.to_owned())
}

/// `claude auth status` 는 JSON 을 낸다. 여기서는 메일·조직 이름을 읽지 않는다(엔진 카드에는 보내지 않는다).
fn read_claude_status(out: &str) -> (Option<bool>, Option<String>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(out) else { return (None, None) };
    let logged_in = value.get("loggedIn").and_then(|v| v.as_bool());
    let method = value.get("authMethod").and_then(|v| v.as_str()).map(|m| match m {
        "claude.ai" => "Claude 구독".to_owned(),
        "console" | "api_key" | "apiKey" => "API 키".to_owned(),
        other => other.to_owned(),
    });
    (logged_in, if logged_in == Some(true) { method } else { None })
}

/// `codex login status` 는 로그인돼 있으면 「Logged in using ChatGPT」 같은 한 줄을 내고 0 으로 끝난다.
fn read_codex_status(ok: bool, out: &str) -> (Option<bool>, Option<String>) {
    let line = out.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if !ok || line.to_ascii_lowercase().contains("not logged in") {
        return (Some(false), None);
    }
    // API 키로 로그인했으면 줄 뒤에 가린 키 조각이 붙으므로 방식 이름만 남긴다.
    let method = line.strip_prefix("Logged in using ").map(|m| {
        if m.contains("API key") { "API 키".to_owned() } else { m.trim().to_owned() }
    });
    (Some(true), method)
}

/// 명령을 돌려 (성공했는지, stdout) 을 돌려준다. 실행조차 못 하면 이유를 글로.
async fn run(path: &Path, args: &[&str]) -> Result<(bool, String), String> {
    let mut command = Command::new(path);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(PROBE_TIMEOUT, command.output())
        .await
        .map_err(|_| format!("`{} {}` 명령이 {}초 안에 끝나지 않았어요", path.display(), args.join(" "), PROBE_TIMEOUT.as_secs()))?
        .map_err(|e| format!("`{}` 명령을 실행하지 못했어요: {e}", path.display()))?;
    // codex 는 상태를 stderr 로 내기도 해서 둘을 이어 읽는다.
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.trim().is_empty() {
        text = String::from_utf8_lossy(&output.stderr).into_owned();
    }
    Ok((output.status.success(), text))
}

/// Codex 모델 목록과 기본 모델 id. 데몬이 도는 동안 기억해 둔다.
type CodexModels = (Vec<ModelOption>, Option<String>);
static CODEX_MODELS: std::sync::Mutex<Option<CodexModels>> = std::sync::Mutex::new(None);

/// Codex 가 로그인한 계정으로 쓸 수 있는 모델(`codex app-server` 의 `model/list`)과 기본 모델.
/// 한 번 받으면 기억해 두고, `refresh` 면 다시 묻는다.
pub async fn codex_models(refresh: bool) -> anyhow::Result<CodexModels> {
    if !refresh && let Some(cached) = CODEX_MODELS.lock().unwrap_or_else(|p| p.into_inner()).clone() {
        return Ok(cached);
    }
    let got = tokio::time::timeout(PROBE_TIMEOUT, fetch_codex_models())
        .await
        .context("Codex가 모델 목록을 제때 주지 않았어요")??;
    *CODEX_MODELS.lock().unwrap_or_else(|p| p.into_inner()) = Some(got.clone());
    Ok(got)
}

async fn fetch_codex_models() -> anyhow::Result<CodexModels> {
    let codex = find_tool("codex").context("codex를 찾지 못했어요. 「AI 연결」에서 Codex를 설치해 주세요")?;
    let mut command = Command::new(&codex);
    command.arg("app-server").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().with_context(|| format!("codex 실행 실패: {}", codex.display()))?;
    let mut stdin = child.stdin.take().context("stdin을 열지 못했어요")?;
    let stdout = child.stdout.take().context("stdout을 열지 못했어요")?;
    for line in [
        r#"{"id":1,"method":"initialize","params":{"clientInfo":{"name":"godambi-daemon","version":"0"}}}"#,
        r#"{"method":"initialized"}"#,
        r#"{"id":2,"method":"model/list","params":{}}"#,
    ] {
        stdin.write_all(line.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
    }
    stdin.flush().await?;
    let mut lines = BufReader::new(stdout).lines();
    while let Some(line) = lines.next_line().await? {
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        if message["id"].as_i64() != Some(2) {
            continue;
        }
        if let Some(error) = message.get("error") {
            bail!("Codex가 모델 목록을 거절했어요: {}", error["message"].as_str().unwrap_or("까닭 모름"));
        }
        return Ok(read_codex_models(&message["result"]));
    }
    bail!("Codex가 모델 목록을 주지 않고 끝났어요")
}

/// `model/list` 결과에서 숨김이 아닌 모델과 기본 모델 id 를 꺼낸다.
fn read_codex_models(result: &Value) -> CodexModels {
    let mut default = None;
    let models = result["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| !m["hidden"].as_bool().unwrap_or(false))
        .filter_map(|m| {
            let id = m["model"].as_str().or_else(|| m["id"].as_str())?.to_owned();
            if m["isDefault"].as_bool() == Some(true) {
                default = Some(id.clone());
            }
            let label = m["displayName"].as_str().unwrap_or(&id).to_owned();
            Some(ModelOption { id, label })
        })
        .collect();
    (models, default)
}

/// PATH 와, 데몬이 로그인 셸 밖에서 떠서 PATH 에 빠지기 쉬운 흔한 설치 폴더에서 찾는다.
pub(crate) fn find_tool(bin: &str) -> Option<std::path::PathBuf> {
    let names: Vec<String> =
        if cfg!(windows) { vec![format!("{bin}.exe"), format!("{bin}.cmd")] } else { vec![bin.to_owned()] };
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    if let Some(found) = find_on_path(&refs) {
        return Some(found);
    }
    let home = home_dir()?;
    // Windows 에서 npm -g 가 까는 곳. 고담비보다 Node.js 를 나중에 깔면 데몬의 PATH 에 없다.
    #[cfg(windows)]
    if let Some(found) = std::env::var_os("APPDATA")
        .map(|d| std::path::PathBuf::from(d).join("npm"))
        .and_then(|dir| names.iter().map(|n| dir.join(n)).find(|p| p.is_file()))
    {
        return Some(found);
    }
    let extra = [
        home.join(".local/bin"),
        home.join(".npm-global/bin"),
        home.join(".bun/bin"),
        home.join(".volta/bin"),
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
    ];
    extra.iter().flat_map(|dir| names.iter().map(move |n| dir.join(n))).find(|p| p.is_file())
}

fn home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_versions() {
        assert_eq!(parse_version("codex-cli 0.162.1"), Some((0, 162, 1)));
        assert_eq!(parse_version("2.1.3 (Claude Code)"), Some((2, 1, 3)));
        assert_eq!(parse_version("0.163.0-alpha.2"), Some((0, 163, 0)));
        assert_eq!(parse_version("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version("Error: config"), None);
        assert!(parse_version("codex-cli 0.98.0") < parse_version("0.162.1"));
    }

    #[test]
    fn claude_상태에서_메일은_읽지_않는다() {
        let out = r#"{"loggedIn":true,"authMethod":"claude.ai","email":"x@example.com","orgName":"o"}"#;
        assert_eq!(read_claude_status(out), (Some(true), Some("Claude 구독".into())));
        assert_eq!(read_claude_status(r#"{"loggedIn":false}"#), (Some(false), None));
        assert_eq!(read_claude_status("not json"), (None, None));
        // 메일은 「계정」 줄에 쓸 것만 따로 꺼낸다.
        assert_eq!(read_claude_email(out), Some("x@example.com".into()));
        assert_eq!(read_claude_email(r#"{"loggedIn":false,"email":"x@example.com"}"#), None);
        assert_eq!(read_claude_email(r#"{"loggedIn":true,"authMethod":"oauth_token"}"#), None);
        assert_eq!(read_claude_email("not json"), None);
    }

    #[test]
    fn codex_모델_목록을_읽는다() {
        let result = serde_json::json!({"data": [
            {"id": "gpt-6.1-terra", "model": "gpt-6.1-terra", "displayName": "GPT-6.1 Terra", "hidden": false, "isDefault": true},
            {"id": "x", "model": "secret", "displayName": "숨김", "hidden": true},
            {"id": "gpt-6-luna", "model": "gpt-6-luna", "hidden": false, "isDefault": false},
        ], "nextCursor": null});
        let (models, default) = read_codex_models(&result);
        assert_eq!(
            models.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(),
            [("gpt-6.1-terra", "GPT-6.1 Terra"), ("gpt-6-luna", "gpt-6-luna")]
        );
        assert_eq!(default.as_deref(), Some("gpt-6.1-terra"));
    }

    #[test]
    fn codex_상태를_읽는다() {
        assert_eq!(read_codex_status(true, "Logged in using ChatGPT\n"), (Some(true), Some("ChatGPT".into())));
        assert_eq!(read_codex_status(true, "Logged in using an API key - sk-***\n"), (Some(true), Some("API 키".into())));
        assert_eq!(read_codex_status(false, "Not logged in\n"), (Some(false), None));
    }
}
