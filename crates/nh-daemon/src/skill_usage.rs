//! 세션 기록에서 스킬이 쓰인 때를 센다.
//!
//! - Claude Code: 대화 기록(`~/.claude/projects/**.jsonl`)의 `Skill` 도구 호출.
//! - Codex: 세션 기록(`~/.codex/sessions/**.jsonl`)의 도구 호출이 `skills/…/SKILL.md` 를 건드린 것.
//!
//! 세는 단위는 「그 스킬을 쓴 세션 수」 다. 한 세션에서 여러 번 불러도 한 번이다.
//! Codex 는 스킬 파일을 읽은 것으로 짐작하므로, 스킬을 조사하느라 파일을 훑은 세션도 섞인다.
//! 기록은 수 GB 라서 파일마다 읽은 자리까지 기억해 두고(`skill-usage.json`) 늘어난 만큼만 다시 읽는다.

use nh_proto::{SkillInfo, SkillUsage};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
};

const CACHE_FILE: &str = "skill-usage.json";
const VERSION: u32 = 1;
const RECENT_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const CLAUDE: &str = "claude";
const CODEX: &str = "codex";

#[derive(Default, Serialize, Deserialize)]
struct FileState {
    engine: String,
    /// 여기까지 읽었다(줄 끝에 맞춘 바이트 자리).
    offset: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    /// 이 세션이 쓴 스킬 → 마지막으로 쓴 때(ms). 키는 `n:<이름>` 이나 `p:skills/…/SKILL.md`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    hits: BTreeMap<String, i64>,
}

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    version: u32,
    files: BTreeMap<String, FileState>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

/// 기록을 늘어난 만큼 읽고, 목록의 스킬마다 쓰임을 붙인다. 오래 걸릴 수 있으니 막아도 되는 스레드에서 부른다.
pub fn attach(data_dir: &Path, skills: &mut [SkillInfo], now_ms: i64) {
    let claude = crate::memory::claude_home().map(|d| d.join("projects"));
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    let codex = std::env::var_os("CODEX_HOME").filter(|s| !s.is_empty()).map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".codex"))).map(|d| d.join("sessions"));
    let mut guard = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let cache = guard.get_or_insert_with(|| load(data_dir));
    let changed = refresh(cache, claude.as_deref(), codex.as_deref());
    if changed { save(data_dir, cache); }
    apply(cache, skills, now_ms);
}

fn load(data_dir: &Path) -> Cache {
    std::fs::read(data_dir.join(CACHE_FILE)).ok()
        .and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok())
        .filter(|c| c.version == VERSION)
        .unwrap_or_else(|| Cache { version: VERSION, files: BTreeMap::new() })
}

fn save(data_dir: &Path, cache: &Cache) {
    let Ok(bytes) = serde_json::to_vec(cache) else { return };
    let tmp = data_dir.join(format!("{CACHE_FILE}.tmp"));
    if std::fs::write(&tmp, bytes).is_ok() { let _ = std::fs::rename(&tmp, data_dir.join(CACHE_FILE)); }
}

fn logs(root: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() { if depth > 0 { logs(&path, out, depth - 1); } }
        else if kind.is_file() && path.extension().is_some_and(|e| e == "jsonl") { out.push(path); }
    }
}

/// 바뀐 것이 있으면 true.
fn refresh(cache: &mut Cache, claude: Option<&Path>, codex: Option<&Path>) -> bool {
    let mut changed = false;
    let mut seen = std::collections::BTreeSet::new();
    for (root, engine) in [(claude, CLAUDE), (codex, CODEX)] {
        let Some(root) = root else { continue };
        let mut files = Vec::new();
        logs(root, &mut files, 6);
        for path in files {
            let key = path.display().to_string();
            let len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let state = cache.files.entry(key.clone()).or_default();
            if state.engine != engine || len < state.offset {
                *state = FileState { engine: engine.to_owned(), ..FileState::default() };
                changed = true;
            }
            if len > state.offset { changed |= read_more(&path, state); }
            seen.insert(key);
        }
    }
    let before = cache.files.len();
    cache.files.retain(|key, _| seen.contains(key));
    changed || cache.files.len() != before
}

fn read_more(path: &Path, state: &mut FileState) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    if file.seek(SeekFrom::Start(state.offset)).is_err() { return false; }
    let mut reader = BufReader::with_capacity(1 << 16, file);
    let mut line = Vec::new();
    let start = state.offset;
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            // 쓰는 중이라 줄이 덜 끝났으면 다음에 이 줄부터 다시 읽는다.
            Ok(_) if line.last() != Some(&b'\n') => break,
            Ok(n) => {
                state.offset += n as u64;
                if let Ok(text) = std::str::from_utf8(&line) {
                    if state.engine == CLAUDE { claude_line(text, state) } else { codex_line(text, state) }
                }
            }
        }
    }
    state.offset != start
}

fn hit(state: &mut FileState, key: String, at: i64) {
    let slot = state.hits.entry(key).or_insert(at);
    if at > *slot { *slot = at; }
}

fn claude_line(text: &str, state: &mut FileState) {
    if !text.contains("\"name\":\"Skill\"") { return; }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return };
    let Some(blocks) = value.pointer("/message/content").and_then(|c| c.as_array()) else { return };
    let at = value.get("timestamp").and_then(|t| t.as_str()).and_then(iso_ms).unwrap_or(0);
    for block in blocks {
        if block.get("type").and_then(|t| t.as_str()) != Some("tool_use") || block.get("name").and_then(|n| n.as_str()) != Some("Skill") { continue; }
        let Some(skill) = block.pointer("/input/skill").and_then(|s| s.as_str()) else { continue };
        // 플러그인 스킬은 `플러그인:이름` 으로 부른다. 목록에는 이름만 있다.
        let name = skill.rsplit(':').next().unwrap_or(skill).trim();
        if name.is_empty() { continue; }
        if state.cwd.is_none() { state.cwd = value.get("cwd").and_then(|c| c.as_str()).map(str::to_owned); }
        hit(state, format!("n:{name}"), at);
    }
}

fn codex_line(text: &str, state: &mut FileState) {
    if state.cwd.is_none() && text.contains("\"type\":\"session_meta\"") {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
            state.cwd = value.pointer("/payload/cwd").and_then(|c| c.as_str()).map(str::to_owned);
        }
        return;
    }
    if !text.contains("SKILL.md") { return; }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return };
    let Some(payload) = value.get("payload") else { return };
    // 스킬 목록을 알려 주는 안내문과 도구 결과는 세지 않는다. 세션이 스스로 한 호출만 본다.
    if !matches!(payload.get("type").and_then(|t| t.as_str()), Some("function_call" | "custom_tool_call" | "local_shell_call")) { return; }
    let at = value.get("timestamp").and_then(|t| t.as_str()).and_then(iso_ms).unwrap_or(0);
    let body = payload.to_string();
    for (end, _) in body.match_indices("/SKILL.md") {
        let head = &body[..end];
        let begin = head.rfind(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '-'))).map(|i| i + 1).unwrap_or(0);
        let Some(at_skills) = head[begin..].rfind("skills/") else { continue };
        let dir = &head[begin + at_skills..];
        if dir.len() > "skills/".len() { hit(state, format!("p:{dir}/SKILL.md"), at); }
    }
}

/// `2026-11-30T03:03:05.187Z` → ms. UTC 로 적힌 것만 읽는다.
fn iso_ms(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 || !text.ends_with('Z') || bytes[4] != b'-' || bytes[10] != b'T' { return None; }
    let num = |range: std::ops::Range<usize>| text.get(range)?.parse::<i64>().ok();
    let (y, m, d, h, min, s) = (num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?);
    let ms = if bytes[19] == b'.' { text.get(20..23).and_then(|f| f.parse::<i64>().ok()).unwrap_or(0) } else { 0 };
    // 그레고리력 날짜 → 1970-01-01 부터의 날 수.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    Some((((days * 24 + h) * 60 + min) * 60 + s) * 1000 + ms)
}

fn apply(cache: &Cache, skills: &mut [SkillInfo], now_ms: i64) {
    for skill in skills.iter_mut() {
        let mut usage = SkillUsage::default();
        for state in cache.files.values() {
            let at = state.hits.iter().filter(|(key, _)| matches(skill, key)).map(|(_, at)| *at).max();
            let Some(at) = at else { continue };
            usage.sessions += 1;
            if now_ms - at <= RECENT_MS { usage.recent += 1; }
            if usage.sessions == 1 || at > usage.last_ms {
                usage.last_ms = at;
                usage.last_engine = state.engine.clone();
                usage.last_cwd = state.cwd.clone();
            }
        }
        skill.usage = Some(usage);
    }
}

fn matches(skill: &SkillInfo, key: &str) -> bool {
    match key.split_once(':') {
        Some(("n", name)) => skill.name == name,
        Some(("p", tail)) => {
            let ends = |path: &str| path.replace('\\', "/").strip_suffix(tail).is_some_and(|head| head.is_empty() || head.ends_with('/'));
            ends(&skill.id) || skill.locations.iter().any(|l| ends(&l.path))
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nh_proto::SkillLocation;
    use std::io::Write;

    fn skill(name: &str, path: &str) -> SkillInfo {
        SkillInfo { id: path.into(), name: name.into(), description: String::new(), locations: vec![SkillLocation { path: path.into(), source: "t".into() }], used_by: vec![], usage: None }
    }

    #[test]
    fn 날짜를_ms_로_읽는다() {
        assert_eq!(iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(iso_ms("2026-11-30T03:03:05.187Z"), Some(1_796_007_785_187));
        assert_eq!(iso_ms("2024-02-29T00:00:00Z"), Some(1_709_164_800_000));
        assert_eq!(iso_ms("어제"), None);
    }

    #[test]
    fn 세션_단위로_세고_늘어난_만큼만_다시_읽는다() {
        let base = std::env::temp_dir().join(format!("skill-usage-{}", uuid::Uuid::new_v4()));
        let (claude, codex) = (base.join("claude/proj"), base.join("codex/2026/11"));
        std::fs::create_dir_all(&claude).unwrap();
        std::fs::create_dir_all(&codex).unwrap();
        let call = |at: &str, name: &str| format!("{{\"timestamp\":\"{at}\",\"cwd\":\"/work/a\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Skill\",\"input\":{{\"skill\":\"{name}\"}}}}]}}}}\n");
        // 같은 세션에서 두 번 불러도 한 번. 스킬 이름이 글에만 나온 줄은 세지 않는다.
        std::fs::write(claude.join("s1.jsonl"), format!("{}{}{}", call("2026-11-01T00:00:00.000Z", "dataviz"), call("2026-11-20T00:00:00.000Z", "plug:dataviz"),
            "{\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"\\\"name\\\":\\\"Skill\\\" dataviz\"}]}}\n")).unwrap();
        std::fs::write(codex.join("r1.jsonl"), concat!(
            "{\"timestamp\":\"2026-09-01T00:00:00.000Z\",\"type\":\"session_meta\",\"payload\":{\"cwd\":\"/work/b\"}}\n",
            "{\"timestamp\":\"2026-09-01T00:00:01.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"content\":\"/h/.agents/skills/impeccable/SKILL.md\"}}\n",
            "{\"timestamp\":\"2026-09-01T00:00:02.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"arguments\":\"{\\\"cmd\\\":\\\"cat /h/.agents/skills/orca-cli/SKILL.md\\\"}\"}}\n",
        )).unwrap();
        let mut cache = Cache { version: VERSION, files: BTreeMap::new() };
        assert!(refresh(&mut cache, Some(&base.join("claude")), Some(&base.join("codex"))));
        let mut skills = [skill("dataviz", "/x/dataviz/SKILL.md"), skill("orca-cli", "/h/.agents/skills/orca-cli/SKILL.md"), skill("impeccable", "/h/.agents/skills/impeccable/SKILL.md"), skill("cli", "/h/.agents/skills/a-orca-cli/SKILL.md")];
        let now = iso_ms("2026-11-30T00:00:00.000Z").unwrap();
        apply(&cache, &mut skills, now);
        let usage = |i: usize| skills[i].usage.clone().unwrap();
        assert_eq!((usage(0).sessions, usage(0).recent, usage(0).last_engine.as_str(), usage(0).last_cwd.as_deref()), (1, 1, "claude", Some("/work/a")));
        assert_eq!(usage(0).last_ms, iso_ms("2026-11-20T00:00:00.000Z").unwrap());
        assert_eq!((usage(1).sessions, usage(1).recent, usage(1).last_engine.as_str(), usage(1).last_cwd.as_deref()), (1, 0, "codex", Some("/work/b")));
        // 안내문에만 나온 스킬과, 폴더 이름이 비슷할 뿐인 스킬은 0.
        assert_eq!((usage(2).sessions, usage(3).sessions), (0, 0));

        // 바뀐 것이 없으면 다시 읽지 않는다.
        assert!(!refresh(&mut cache, Some(&base.join("claude")), Some(&base.join("codex"))));
        // 덜 끝난 줄은 기다렸다가, 끝나면 그 줄부터 읽는다.
        let mut file = std::fs::OpenOptions::new().append(true).open(codex.join("r1.jsonl")).unwrap();
        let more = "{\"timestamp\":\"2026-11-29T00:00:00.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"arguments\":\"skills/impeccable/SKILL.md\"}}\n";
        file.write_all(&more.as_bytes()[..40]).unwrap();
        assert!(!refresh(&mut cache, Some(&base.join("claude")), Some(&base.join("codex"))));
        file.write_all(&more.as_bytes()[40..]).unwrap();
        assert!(refresh(&mut cache, Some(&base.join("claude")), Some(&base.join("codex"))));
        apply(&cache, &mut skills, now);
        assert_eq!((skills[2].usage.clone().unwrap().sessions, skills[2].usage.clone().unwrap().recent), (1, 1));
        // 지워진 기록은 셈에서 빠진다.
        std::fs::remove_file(claude.join("s1.jsonl")).unwrap();
        assert!(refresh(&mut cache, Some(&base.join("claude")), Some(&base.join("codex"))));
        apply(&cache, &mut skills, now);
        assert_eq!(skills[0].usage.clone().unwrap().sessions, 0);
        std::fs::remove_dir_all(base).unwrap();
    }
}
