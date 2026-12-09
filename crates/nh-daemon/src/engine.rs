//! 구성원을 돌리는 AI 도구(엔진)의 경계.
//!
//! 구성원 쪽(`member`)은 이 모듈의 [`AgentProcess`] 와 [`AgentTranslator`] 만 안다.
//! 엔진마다 프로세스를 띄우고 말을 주고받는 법(`process` 는 Claude, `codex_process` 는 Codex)과,
//! 출력을 구성원 사건([`Effect`])으로 바꾸는 법(`translate`, `codex_translate`)이 따로 있고, 여기서 엔진에 따라 고른다.

use crate::{
    codex_process::CodexProcess,
    codex_translate::CodexTranslator,
    process::{ClaudeProcess, ProcEvent, SpawnSpec},
    translate::{Effect, Translator},
};
use anyhow::Result;
use nh_proto::{ContextUsage, Engine, MemberStatus, PermissionDecision};
use serde_json::Value;
use tokio::sync::mpsc;

/// 엔진 하나의 살아 있는 프로세스. 떨어뜨리면 프로세스가 죽는다.
pub enum AgentProcess {
    Claude(ClaudeProcess),
    Codex(CodexProcess),
}

impl AgentProcess {
    pub fn spawn(engine: Engine, spec: &SpawnSpec) -> Result<(Self, mpsc::UnboundedReceiver<ProcEvent>)> {
        match engine {
            Engine::Claude => ClaudeProcess::spawn(spec).map(|(proc, events)| (Self::Claude(proc), events)),
            Engine::Codex => CodexProcess::spawn(spec).map(|(proc, events)| (Self::Codex(proc), events)),
        }
    }

    pub async fn send_user(&mut self, text: &str) -> Result<()> {
        match self {
            Self::Claude(proc) => proc.send_user(text).await,
            Self::Codex(proc) => proc.send_user(text).await,
        }
    }

    pub async fn send_interrupt(&mut self) -> Result<()> {
        match self {
            Self::Claude(proc) => proc.send_interrupt().await,
            Self::Codex(proc) => proc.send_interrupt().await,
        }
    }

    /// 승인 요청에 답한다. `input` 은 요청에 실려 온 툴 입력이다.
    pub async fn send_permission(&mut self, request_id: &str, decision: &PermissionDecision, input: &Value) -> Result<()> {
        match self {
            Self::Claude(proc) => proc.send_permission(request_id, decision, input).await,
            Self::Codex(proc) => proc.send_permission(request_id, decision, input).await,
        }
    }
}

/// 엔진의 출력 한 줄을 구성원 사건으로 바꾸는 상태 기계.
#[derive(Debug)]
pub enum AgentTranslator {
    Claude(Translator),
    Codex(CodexTranslator),
}

impl AgentTranslator {
    pub fn new(engine: Engine, context: Option<ContextUsage>) -> Self {
        match engine {
            Engine::Claude => Self::Claude(Translator::new(context)),
            Engine::Codex => Self::Codex(CodexTranslator::new(context)),
        }
    }

    pub fn process_started(&mut self) {
        match self {
            Self::Claude(t) => t.process_started(),
            Self::Codex(t) => t.process_started(),
        }
    }

    pub fn mark_interrupt_requested(&mut self) {
        match self {
            Self::Claude(t) => t.mark_interrupt_requested(),
            Self::Codex(t) => t.mark_interrupt_requested(),
        }
    }

    pub fn background_tasks(&self) -> u32 {
        match self {
            Self::Claude(t) => t.background_tasks(),
            Self::Codex(t) => t.background_tasks(),
        }
    }

    pub fn force_status(&mut self, status: MemberStatus) -> bool {
        match self {
            Self::Claude(t) => t.force_status(status),
            Self::Codex(t) => t.force_status(status),
        }
    }

    pub fn handle(&mut self, raw: &Value) -> Vec<Effect> {
        match self {
            Self::Claude(t) => t.handle(raw),
            Self::Codex(t) => t.handle(raw),
        }
    }
}
