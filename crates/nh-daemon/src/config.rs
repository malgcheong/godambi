//! 데이터 폴더와 설정 파일.
//!
//! ```text
//! <데이터 폴더>/
//!   config.toml                포트, 모델 목록 같은 데몬 설정
//!   godambi.db               채팅 기록, 세션 이력, 넘긴 일
//!   members/order.json         구성원 순서(방 안의 자리 순서)
//!   members/<id>/member.toml   구성원 한 명의 설정 (데몬이 쓴다. `roster` 모듈)
//!   members/<id>/PERSONA.md    성격과 규칙
//!   manuals/<이름>.md          매뉴얼 (`manuals` 모듈)
//!   memory/<서랍 열쇠>/        서랍마다 쌓는 기억 (`memory` 모듈. 서랍이 아니면 작업 폴더 이름)
//!   reports/<연-월>/           리포트 (`reports` 모듈)
//!   inbox/<날짜>/              채팅에 붙여 받은 파일 (`inbox` 모듈)
//!   workspace/                 기본 작업 폴더
//! ```

use anyhow::{Context as _, Result, bail};
pub use nh_proto::Approval;
use nh_proto::Engine;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(default = "default_port")]
    pub port: u16,
    /// claude 실행 파일 경로. 없으면 PATH 에서 찾는다.
    pub claude_path: Option<PathBuf>,
    /// 데몬이 내준 페이지 말고도 WebSocket 접속을 허용할 웹 출처(예: 개발 서버 `http://localhost:5173`).
    #[serde(default)]
    pub allowed_origins: Vec<String>,
    /// 웹 화면(월드)의 빌드 폴더. 없으면 실행 파일 위쪽에서 `web/world/dist` 를 찾는다.
    pub web_dir: Option<PathBuf>,
    /// 컨텍스트가 이 토큰 수를 넘으면 턴 사이에 세션을 새것으로 갈아 끼운다. 0 이면 하지 않는다.
    #[serde(default = "default_rotate_tokens")]
    pub rotate_tokens: u64,
    /// 세션이 만든 git worktree 가 이 시간(시간 단위) 동안 안 쓰이고 커밋 안 한 변경이 없으면 폴더를 지운다(브랜치는 남긴다).
    /// 0 이면 지우지 않는다(`tidy` 모듈).
    #[serde(default = "default_worktree_idle_hours")]
    pub worktree_idle_hours: u64,
    /// 세션이 쉴 때 그 사이 사용자 글을 살펴 기억할 것을 주제의 기억으로 남긴다(`memory_watch` 모듈). 끄려면 false.
    #[serde(default = "default_auto_memory")]
    pub auto_memory: bool,
    /// 리포트를 모아 두는 폴더. 없으면 데이터 폴더 아래 `reports`.
    pub reports_dir: Option<PathBuf>,
    /// 새 세션이 일을 시작하는 폴더. 없으면 데이터 폴더 아래 `workspace`.
    pub session_cwd: Option<PathBuf>,
    /// 「시키기」 칸이 새로 만드는 세션의 승인 방식. 없으면 `ask`(셸 명령 등을 실행하기 전에 화면에서 묻는다).
    /// `auto` 로 두면 묻지 않고 허용한다. 이미 있는 구성원은 각자의 설정을 따른다.
    #[serde(default)]
    pub session_approval: Approval,
    /// 「시키기」 칸이 새로 만드는 세션을 돌릴 AI 도구(`claude`, `codex`). 없으면 Claude.
    #[serde(default)]
    pub session_engine: Engine,
    /// 새 세션의 모델. 없으면 Claude 는 [`crate::router::SESSION_MODEL`], 다른 도구는 그 도구의 기본 모델.
    pub session_model: Option<String>,
    /// 세션 지침에 적을 사용자 이름(예: 「민수」). 있으면 「사용자는 민수다」, 「## 민수가 정할 것」 처럼 쓴다.
    /// 없으면 이름 없이 「## 정할 것」.
    pub user_name: Option<String>,
    /// 아이폰 앱 알림 중계기 주소(예: `https://godambi-push-relay.<계정>.workers.dev`). 없으면 알림을 보내지 않는다.
    pub push_relay: Option<String>,
    /// 화면의 모델 목록. 비우면 기본 목록을 쓴다.
    #[serde(default, rename = "model")]
    pub models: Vec<ModelConfig>,
    /// 예전 방식의 구성원 목록. 처음 한 번 `members/<id>/member.toml` 로 옮겨 적고 여기서는 지운다.
    #[serde(default, rename = "member")]
    pub legacy_members: Vec<MemberConfig>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelConfig {
    /// CLI 에 넘길 모델 이름.
    pub id: String,
    /// 화면에 보일 이름. 없으면 id 를 그대로 보인다.
    pub label: Option<String>,
}

/// 설정에 모델 목록이 없을 때 쓰는 선택지.
const DEFAULT_MODELS: [(&str, &str); 4] = [
    ("claude-fable-5-2", "Fable 5.2"),
    ("claude-opus-5-5", "Opus 5.5"),
    ("claude-sonnet-5-5", "Sonnet 5.5"),
    ("claude-haiku-5-5", "Haiku 5.5"),
];

impl Config {
    pub fn model_options(&self) -> Vec<nh_proto::ModelOption> {
        if self.models.is_empty() {
            return DEFAULT_MODELS
                .iter()
                .map(|(id, label)| nh_proto::ModelOption { id: (*id).into(), label: (*label).into() })
                .collect();
        }
        self.models
            .iter()
            .map(|m| nh_proto::ModelOption { id: m.id.clone(), label: m.label.clone().unwrap_or_else(|| m.id.clone()) })
            .collect()
    }
}

/// 구성원 한 명의 설정. `members/<id>/member.toml` 의 내용이다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MemberConfig {
    /// 영문 소문자, 숫자, `-`, `_` 로 된 식별자. 폴더 이름과 같다.
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub role: String,
    /// 작업 폴더.
    pub cwd: PathBuf,
    /// 이 구성원을 돌리는 AI 도구. 없으면 Claude.
    #[serde(default, skip_serializing_if = "nh_proto::Engine::is_default")]
    pub engine: nh_proto::Engine,
    /// 모델 별칭이나 전체 이름. 없으면 CLI 기본값.
    pub model: Option<String>,
    /// 계정에 연결된 MCP 서버를 물려줄지. 기본은 물려주지 않는다(컨텍스트 절약).
    #[serde(default)]
    pub inherit_mcp: bool,
    /// Claude in Chrome(크롬 확장 브라우저 도구)을 붙일지. 기본은 붙이지 않는다.
    #[serde(default)]
    pub chrome: bool,
    /// 승인 요청을 어떻게 처리할지.
    #[serde(default)]
    pub approval: Approval,
    /// 자기 주제 말고 같이 읽을 주제(서랍 열쇠). 그 주제의 기억 목차를 지침에 붙이고, 그 주제에는 저장도 허용한다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also_read: Vec<String>,
    /// 월드에서의 생김새. 없으면 화면이 기본 모습을 고른다.
    pub look: Option<nh_proto::Look>,
    /// 월드 말풍선의 한마디. 열쇠는 `nh_proto::BUBBLE_KEYS`.
    #[serde(default)]
    pub bubbles: BTreeMap<String, String>,
}

impl MemberConfig {
    /// 규칙에 맞는지 본다. 작업 폴더가 실제로 있는지는 [`MemberConfig::check_cwd`] 가 본다.
    pub fn validate(&self) -> Result<()> {
        if !valid_id(&self.id) {
            bail!("세션 id에는 영문 소문자, 숫자, -, _만 쓸 수 있어요: `{}`", self.id);
        }
        if self.name.trim().is_empty() {
            bail!("세션 `{}`의 이름이 비어 있어요", self.id);
        }
        if !self.cwd.is_absolute() {
            bail!("세션 `{}`의 작업 폴더는 절대 경로여야 해요: {}", self.id, self.cwd.display());
        }
        if let Some(key) = self.bubbles.keys().find(|key| !nh_proto::BUBBLE_KEYS.contains(&key.as_str())) {
            bail!(
                "세션 `{}`에 쓸 수 없는 말풍선 키예요: `{key}`. 쓸 수 있는 것: {}",
                self.id,
                nh_proto::BUBBLE_KEYS.join(", ")
            );
        }
        if let Some(look) = &self.look {
            for (what, color) in
                [("피부", &look.skin), ("머리", &look.hair), ("윗옷", &look.top), ("아랫옷", &look.bottom), ("신발", &look.shoes)]
            {
                if !valid_color(color) {
                    bail!("세션 `{}`의 {what} 색은 #rrggbb 형식이어야 해요: `{color}`", self.id);
                }
            }
            if !(0.3..=1.3).contains(&look.height) {
                bail!("세션 `{}`의 키는 0.3에서 1.3 사이여야 해요", self.id);
            }
        }
        Ok(())
    }

    /// 작업 폴더가 있는지 본다. 데이터 폴더 안이면 만들어 준다.
    pub fn check_cwd(&self, data_dir: &Path) -> Result<()> {
        if self.cwd.starts_with(data_dir) {
            std::fs::create_dir_all(&self.cwd)?;
        } else if !self.cwd.is_dir() {
            bail!("세션 `{}`의 작업 폴더가 없어요: {}", self.id, self.cwd.display());
        }
        Ok(())
    }
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

fn valid_color(color: &str) -> bool {
    color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn default_port() -> u16 {
    nh_proto::DEFAULT_PORT
}

fn default_rotate_tokens() -> u64 {
    150_000
}

fn default_worktree_idle_hours() -> u64 {
    24
}

fn default_auto_memory() -> bool {
    true
}

/// 플랫폼별 기본 데이터 폴더.
pub fn default_data_dir() -> Result<PathBuf> {
    let var = |key: &str| std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) {
        var("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|home| home.join("Library").join("Application Support"))
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|home| home.join(".local").join("share")))
    };
    let base = base.context("데이터 폴더를 정할 수 없어요. --data-dir 로 지정해 주세요")?;
    let new = base.join(DATA_DIR_NAME);
    if new.exists() {
        return Ok(new);
    }
    Ok(OLD_DATA_DIR_NAMES.iter().map(|old| base.join(old)).find(|old| old.exists()).unwrap_or(new))
}

/// 기본 데이터 폴더 이름(2026-11-28 고담비로 바꿈). 새 이름이 없고 옛 이름(수달짐·남홀딩스 시절)의 폴더가 있으면 그것을 쓴다.
pub const DATA_DIR_NAME: &str = "godambi";
const OLD_DATA_DIR_NAMES: [&str; 2] = ["sudal-gym", "nam-holdings-simple"];
const DB_NAME: &str = "godambi.db";
/// 옛 이름(수달짐, 남홀딩스 시절). 새 이름이 없으면 앞에서부터 있는 것을 쓴다.
const OLD_DB_NAMES: [&str; 2] = ["sudal-gym.db", "nam-holdings.db"];

pub fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("config.toml")
}

pub fn db_path(data_dir: &Path) -> PathBuf {
    let new = data_dir.join(DB_NAME);
    if new.exists() {
        return new;
    }
    OLD_DB_NAMES.iter().map(|old| data_dir.join(old)).find(|old| old.exists()).unwrap_or(new)
}

/// 설정을 읽는다. 처음 실행이면 기본 설정 파일을 만든다.
pub fn load_or_create(data_dir: &Path) -> Result<Config> {
    std::fs::create_dir_all(data_dir)
        .with_context(|| format!("데이터 폴더를 만들 수 없어요: {}", data_dir.display()))?;
    let path = config_path(data_dir);
    if !path.exists() {
        std::fs::write(
            &path,
            format!(
                "# 고담비 설정. 수정한 뒤 고담비를 다시 시작하면 반영돼요.\n\
                 # 세션은 화면에서 수정해요(파일은 members/<id>/member.toml).\n\
                 port = {}\n\
                 \n\
                 # 대화 길이가 이 토큰 수를 넘으면 새 세션으로 교체해요. 0이면 하지 않아요.\n\
                 # rotate_tokens = 150000\n\
                 \n\
                 # 세션이 만든 git worktree를 이 시간 동안 안 쓰면 폴더를 지워 디스크를 비워요.\n\
                 # 커밋 안 한 변경이 있으면 두고, 브랜치와 커밋은 그대로 남아요. 0이면 지우지 않아요.\n\
                 # worktree_idle_hours = 24\n\
                 \n\
                 # 세션이 쉴 때 그 사이 내가 쓴 글을 살펴, 다음에도 쓸 것을 주제의 기억으로 자동 저장해요. 끄려면 false.\n\
                 # auto_memory = true\n\
                 \n\
                 # 「시키기」 입력창에서 새로 만드는 세션의 승인 방식. ask는 셸 명령 등을 실행하기 전에 화면에서 물어요.\n\
                 # auto로 두면 묻지 않고 허용해요(위험: 확인 없이 아무 명령이나 실행해요).\n\
                 # session_approval = \"ask\"\n\
                 \n\
                 # 「시키기」 입력창에서 새로 만드는 세션을 실행할 AI 도구와 모델. codex는 ChatGPT 계정으로 로그인한 Codex CLI예요.\n\
                 # 모델을 비우면 그 도구의 기본 모델을 써요.\n\
                 # session_engine = \"claude\"\n\
                 # session_model = \"claude-opus-5-5\"\n\
                 \n\
                 # 세션 지침에 적을 내 이름. 적으면 세션이 「OO가 정할 것」처럼 이름을 불러요.\n\
                 # user_name = \"민수\"\n",
                nh_proto::DEFAULT_PORT
            ),
        )?;
    }
    let text = std::fs::read_to_string(&path).with_context(|| format!("{} 읽기 실패", path.display()))?;
    parse(&text).with_context(|| format!("{} 해석 실패", path.display()))
}

/// 설정 파일의 `allowed_origins` 에 출처를 더하거나 뺀다. 다른 줄과 주석은 그대로 둔다.
pub fn set_allowed_origin(data_dir: &Path, origin: &str, present: bool) -> Result<()> {
    let path = config_path(data_dir);
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let Some(next) = with_origin(&text, origin, present)? else { return Ok(()) };
    // 고친 글이 여전히 읽히는지 본 뒤에 쓴다(깨진 설정이면 데몬이 다음에 못 뜬다).
    parse(&next).context("고친 설정을 다시 읽지 못했어요")?;
    let temp = path.with_extension("toml.tmp");
    std::fs::write(&temp, &next).with_context(|| format!("{} 쓰기 실패", temp.display()))?;
    std::fs::rename(&temp, &path).with_context(|| format!("{} 쓰기 실패", path.display()))?;
    Ok(())
}

/// 설정 파일의 `session_approval` 을 바꾼다. 다른 줄과 주석은 그대로 둔다.
pub fn set_session_approval(data_dir: &Path, approval: Approval) -> Result<()> {
    let path = config_path(data_dir);
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let next = with_session_approval(&text, approval)?;
    if next == text {
        return Ok(());
    }
    parse(&next).context("고친 설정을 다시 읽지 못했어요")?;
    let temp = path.with_extension("toml.tmp");
    std::fs::write(&temp, &next).with_context(|| format!("{} 쓰기 실패", temp.display()))?;
    std::fs::rename(&temp, &path).with_context(|| format!("{} 쓰기 실패", path.display()))?;
    Ok(())
}

fn with_session_approval(text: &str, approval: Approval) -> Result<String> {
    let mut doc: toml_edit::DocumentMut = text.parse().context("설정 파일을 읽지 못했어요")?;
    let value = match approval {
        Approval::Auto => "auto",
        Approval::Ask => "ask",
    };
    if doc.get("session_approval").and_then(|v| v.as_str()) == Some(value) {
        return Ok(text.to_owned());
    }
    // 표([model] 같은) 뒤에 붙으면 그 표의 값이 되므로, 맨 위 값 자리에 둔다.
    doc.insert("session_approval", toml_edit::value(value));
    Ok(doc.to_string())
}

/// 설정 파일의 `session_engine`·`session_model` 을 바꾼다. 다른 줄과 주석은 그대로 둔다.
pub fn set_session_model(data_dir: &Path, engine: Engine, model: Option<&str>) -> Result<()> {
    let path = config_path(data_dir);
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let next = with_session_model(&text, engine, model)?;
    if next == text {
        return Ok(());
    }
    parse(&next).context("고친 설정을 다시 읽지 못했어요")?;
    let temp = path.with_extension("toml.tmp");
    std::fs::write(&temp, &next).with_context(|| format!("{} 쓰기 실패", temp.display()))?;
    std::fs::rename(&temp, &path).with_context(|| format!("{} 쓰기 실패", path.display()))?;
    Ok(())
}

fn with_session_model(text: &str, engine: Engine, model: Option<&str>) -> Result<String> {
    let mut doc: toml_edit::DocumentMut = text.parse().context("설정 파일을 읽지 못했어요")?;
    let name = match engine {
        Engine::Claude => "claude",
        Engine::Codex => "codex",
    };
    if doc.get("session_engine").and_then(|v| v.as_str()) == Some(name) && doc.get("session_model").and_then(|v| v.as_str()) == model {
        return Ok(text.to_owned());
    }
    // 표([model] 같은) 뒤에 붙으면 그 표의 값이 되므로, 맨 위 값 자리에 둔다.
    doc.insert("session_engine", toml_edit::value(name));
    match model {
        Some(model) => {
            doc.insert("session_model", toml_edit::value(model));
        }
        None => {
            doc.remove("session_model");
        }
    }
    Ok(doc.to_string())
}

/// 바꿀 것이 없으면 `None`.
fn with_origin(text: &str, origin: &str, present: bool) -> Result<Option<String>> {
    let mut doc: toml_edit::DocumentMut = text.parse().context("설정 파일을 읽지 못했어요")?;
    let mut list: Vec<String> = doc
        .get("allowed_origins")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    let has = list.iter().any(|o| o == origin);
    if has == present {
        return Ok(None);
    }
    if present {
        list.push(origin.to_owned());
    } else {
        list.retain(|o| o != origin);
    }
    let array: toml_edit::Array = list.iter().map(String::as_str).collect();
    // 표([model] 같은) 뒤에 붙으면 그 표의 값이 되므로, 맨 위 값 자리에 둔다.
    doc.insert("allowed_origins", toml_edit::value(array));
    Ok(Some(doc.to_string()))
}

fn parse(text: &str) -> Result<Config> {
    let config: Config = toml::from_str(text)?;
    let mut seen = HashSet::new();
    for member in &config.legacy_members {
        member.validate()?;
        if !seen.insert(member.id.as_str()) {
            bail!("세션 id가 겹쳐요: `{}`", member.id);
        }
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 옛_이름_db_만_있으면_그것을_쓴다() {
        let dir = std::env::temp_dir().join(format!("nh-name-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // 아무것도 없으면 새 이름.
        assert_eq!(db_path(&dir), dir.join(DB_NAME));
        // 남홀딩스 시절 것만 있으면 그것.
        std::fs::write(dir.join(OLD_DB_NAMES[1]), "").unwrap();
        assert_eq!(db_path(&dir), dir.join(OLD_DB_NAMES[1]));
        // 수달짐 시절 것이 있으면 그쪽이 먼저.
        std::fs::write(dir.join(OLD_DB_NAMES[0]), "").unwrap();
        assert_eq!(db_path(&dir), dir.join(OLD_DB_NAMES[0]));
        // 새 것이 생기면 새 이름.
        std::fs::write(dir.join(DB_NAME), "").unwrap();
        assert_eq!(db_path(&dir), dir.join(DB_NAME));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 새_세션_승인을_바꿔도_주석과_표는_남는다() {
        let text = "# 설정\nport = 47610\n# session_approval = \"ask\"\n\n[[model]]\nid = \"m\"\n";
        let auto = with_session_approval(text, Approval::Auto).unwrap();
        assert!(auto.contains("# session_approval = \"ask\""), "{auto}");
        let cfg = parse(&auto).unwrap();
        assert_eq!(cfg.session_approval, Approval::Auto);
        assert_eq!(cfg.models.len(), 1);
        assert_eq!(cfg.port, 47610);
        // 이미 있는 줄은 그 자리에서 바뀌고, 같은 값이면 글이 그대로다.
        let ask = with_session_approval(&auto, Approval::Ask).unwrap();
        assert_eq!(parse(&ask).unwrap().session_approval, Approval::Ask);
        assert_eq!(ask.matches("\nsession_approval").count(), 1, "{ask}");
        assert_eq!(with_session_approval(&ask, Approval::Ask).unwrap(), ask);
    }

    #[test]
    fn 새_세션_모델을_바꿔도_주석과_표는_남는다() {
        let text = "# 설정\nport = 47610\n# session_engine = \"claude\"\n\n[[model]]\nid = \"m\"\n";
        assert_eq!(parse(text).unwrap().session_engine, Engine::Claude);
        let codex = with_session_model(text, Engine::Codex, None).unwrap();
        assert!(codex.contains("# session_engine = \"claude\""), "{codex}");
        let cfg = parse(&codex).unwrap();
        assert_eq!((cfg.session_engine, cfg.session_model.as_deref()), (Engine::Codex, None));
        assert_eq!(cfg.models.len(), 1);
        let claude = with_session_model(&codex, Engine::Claude, Some("claude-sonnet-5-5")).unwrap();
        let cfg = parse(&claude).unwrap();
        assert_eq!((cfg.session_engine, cfg.session_model.as_deref()), (Engine::Claude, Some("claude-sonnet-5-5")));
        assert_eq!(claude.matches("\nsession_engine").count(), 1, "{claude}");
        assert_eq!(with_session_model(&claude, Engine::Claude, Some("claude-sonnet-5-5")).unwrap(), claude);
        // 기본 모델로 돌리면 모델 줄을 지운다.
        let back = with_session_model(&claude, Engine::Codex, None).unwrap();
        assert!(!back.contains("\nsession_model"), "{back}");
    }

    #[test]
    fn 허용_출처를_더하고_빼도_주석과_표는_남는다() {
        let text = "# 설정\nport = 47610\n\n# 내 이름\nuser_name = \"청\"\n\n[[model]]\nid = \"m\"\n";
        let added = with_origin(text, "https://pc.t.ts.net:9444", true).unwrap().unwrap();
        assert!(added.contains("# 내 이름"));
        let config = parse(&added).unwrap();
        assert_eq!(config.allowed_origins, ["https://pc.t.ts.net:9444"]);
        assert_eq!(config.models.len(), 1);
        // 이미 있으면 그대로.
        assert!(with_origin(&added, "https://pc.t.ts.net:9444", true).unwrap().is_none());
        let more = with_origin(&added, "https://b.t.ts.net", true).unwrap().unwrap();
        assert_eq!(parse(&more).unwrap().allowed_origins, ["https://pc.t.ts.net:9444", "https://b.t.ts.net"]);
        let removed = with_origin(&more, "https://pc.t.ts.net:9444", false).unwrap().unwrap();
        assert_eq!(parse(&removed).unwrap().allowed_origins, ["https://b.t.ts.net"]);
        assert!(with_origin(text, "https://x", false).unwrap().is_none());
    }

    #[test]
    fn 기본_설정을_만들고_다시_읽는다() {
        let dir = std::env::temp_dir().join(format!("nh-config-test-{}", uuid::Uuid::new_v4()));
        let config = load_or_create(&dir).unwrap();
        assert_eq!(config.port, nh_proto::DEFAULT_PORT);
        assert_eq!(config.rotate_tokens, 150_000);
        assert!(config.legacy_members.is_empty());
        // 두 번째 호출은 기존 파일을 그대로 읽는다.
        std::fs::write(config_path(&dir), "port = 5\nrotate_tokens = 0\n").unwrap();
        let again = load_or_create(&dir).unwrap();
        assert_eq!((again.port, again.rotate_tokens), (5, 0));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 잘못된_설정은_이유를_말한다() {
        let abs = if cfg!(windows) { "C:\\\\x" } else { "/x" };
        let member = |id: &str| format!("[[member]]\nid = \"{id}\"\nname = \"n\"\ncwd = \"{abs}\"\n");

        assert!(parse("port = 1\n").unwrap().legacy_members.is_empty());
        // 새 세션은 따로 적지 않으면 묻는다.
        assert_eq!(parse("port = 1\n").unwrap().session_approval, Approval::Ask);
        assert_eq!(parse("session_approval = \"auto\"\n").unwrap().session_approval, Approval::Auto);
        assert_eq!(parse("port = 1\n").unwrap().user_name, None);
        assert_eq!(parse("user_name = \"민수\"\n").unwrap().user_name.as_deref(), Some("민수"));
        assert!(parse(&member("Mom")).unwrap_err().to_string().contains("소문자"));
        assert!(parse(&format!("{}{}", member("a"), member("a"))).unwrap_err().to_string().contains("겹쳐요"));
        assert!(parse("[[member]]\nid = \"a\"\nname = \"n\"\ncwd = \"rel\"\n")
            .unwrap_err()
            .to_string()
            .contains("절대 경로"));
        assert!(parse(&format!("{}typo = 1\n", member("a"))).is_err());
        assert_eq!(parse(&format!("{}{}", member("a"), member("b"))).unwrap().legacy_members.len(), 2);
        let asking = parse(&format!("{}approval = \"ask\"\n", member("a"))).unwrap();
        assert_eq!(asking.legacy_members[0].approval, Approval::Ask);
        assert!(parse(&format!("{}approval = \"maybe\"\n", member("a"))).is_err());

        // 생김새와 말풍선.
        let dressed = parse(&format!(
            "{}[member.look]\nskin = \"#f2c9a4\"\nhair = \"#222222\"\nhair_style = \"perm\"\ntop = \"#aa66cc\"\nbottom = \"#333333\"\nshoes = \"#111111\"\n\n[member.bubbles]\nthinking = \"어디 보자\"\n",
            member("a")
        ))
        .unwrap();
        let look = dressed.legacy_members[0].look.as_ref().unwrap();
        assert_eq!((look.hair_style.as_str(), look.height, look.glasses), ("perm", 1.0, false));
        assert_eq!(dressed.legacy_members[0].bubbles["thinking"], "어디 보자");
        assert!(parse(&format!("{}[member.bubbles]\nsleeping = \"쿨\"\n", member("a")))
            .unwrap_err()
            .to_string()
            .contains("말풍선 키"));
        let bad_color = format!(
            "{}[member.look]\nskin = \"red\"\nhair = \"#222222\"\nhair_style = \"perm\"\ntop = \"#aa66cc\"\nbottom = \"#333333\"\nshoes = \"#111111\"\n",
            member("a")
        );
        assert!(parse(&bad_color).unwrap_err().to_string().contains("#rrggbb"));

        // 모델 목록: 없으면 기본 목록, 있으면 설정한 것만.
        let defaults = parse("port = 1\n").unwrap().model_options();
        assert_eq!(defaults.len(), 4);
        assert_eq!(defaults[0].id, "claude-fable-5-2");
        let custom = parse("[[model]]\nid = \"x\"\n\n[[model]]\nid = \"y\"\nlabel = \"와이\"\n").unwrap().model_options();
        assert_eq!(
            custom.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(),
            [("x", "x"), ("y", "와이")]
        );
    }
}
