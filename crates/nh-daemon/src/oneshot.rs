//! 한 번 묻고 답을 받는 짧은 모델 호출(분류기 등). 툴은 읽기만 남기고 막는다.

use crate::member::Shared;
use anyhow::{Context as _, Result, bail};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt as _, process::Command};

/// 호출 한 번의 시간 상한.
const TIMEOUT: Duration = Duration::from_secs(120);

pub async fn ask(shared: &Shared, model: &str, prompt: &str) -> Result<String> {
    // 세션과 같은 Claude 계정으로 묻는다.
    ask_with(shared, model, prompt, &crate::accounts::env(&shared.data_dir)).await
}

/// 환경변수를 덧붙여 묻는다(계정 토큰).
pub async fn ask_with(shared: &Shared, model: &str, prompt: &str, env: &[(String, String)]) -> Result<String> {
    let mut command = Command::new(&shared.claude);
    command
        .args([
            "-p",
            "--output-format",
            "text",
            "--model",
            model,
            "--setting-sources",
            "project",
            "--strict-mcp-config",
            "--disallowedTools",
            "Bash,PowerShell,Edit,Write,NotebookEdit,WebFetch,WebSearch,Task,Agent,AskUserQuestion",
        ])
        .current_dir(&shared.data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command.envs(env.iter().map(|(key, value)| (key, value)));
    if let Some(git_bash) = &shared.git_bash {
        command.env("CLAUDE_CODE_GIT_BASH_PATH", git_bash);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().with_context(|| format!("claude 실행 실패: {}", shared.claude.display()))?;
    let mut stdin = child.stdin.take().context("stdin을 열지 못했어요")?;
    stdin.write_all(prompt.as_bytes()).await?;
    drop(stdin);
    let output = tokio::time::timeout(TIMEOUT, child.wait_with_output()).await.context("모델 답이 너무 오래 걸려요")??;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        bail!("claude가 실패했어요({}): {}", output.status, err.trim().chars().take(400).collect::<String>());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}
