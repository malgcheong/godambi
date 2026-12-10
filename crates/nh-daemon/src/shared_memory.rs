//! 엔진 공통 기억 명령. 기존 Markdown이 원본이며 서버나 벡터 DB를 요구하지 않는다.
use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::{Read, Write}, path::{Path, PathBuf}, time::{SystemTime, UNIX_EPOCH}};

const MAX_BYTES: u64 = 512 * 1024;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Search { query: String, #[serde(default)] include_candidates: bool },
    Read { scope: String, file: String },
    Save { scope: String, title: String, summary: Vec<String>, body: String, source: String,
        status: Status, #[serde(default)] supersedes: Option<String> },
    Index { scope: String },
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status { Confirmed, Candidate }

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Metadata {
    title: String,
    source: String,
    created_ms: u64,
    status: Status,
    supersedes: Option<String>,
}

#[derive(Serialize)]
struct Hit { scope: String, file: String, title: String, status: Status, source: Option<String>, created_ms: Option<u64>, score: usize, excerpt: String }

struct Scope { key: String, dir: PathBuf, name: String, writable: bool }

/// 이 세션이 쓰는 범위(자기 주제, 읽는 공용 층)와 다른 주제들(`drawer:<열쇠>`).
/// 다른 주제는 읽기만 하되, 세션 설정에서 같이 읽기로 고른 주제(`also`)에는 저장도 된다.
/// `memory_root` 는 주제별 기억 폴더가 모여 있는 곳(`<데이터 폴더>/memory`). 없으면 다른 주제는 넣지 않는다.
fn scopes(home: &Path, cwd: &Path, drawers: &crate::drawer::Drawers, memory_root: Option<&Path>, also: &[String]) -> Vec<Scope> {
    let own = crate::memory::dir_of(home, &cwd.to_string_lossy());
    let mut out = vec![Scope { key: "topic".into(), dir: own.clone(), name: String::new(), writable: true }];
    for layer in drawers.layers.iter().filter(|l| l.covers(cwd)) {
        out.push(Scope { key: format!("layer:{}", layer.key), dir: layer.dir.clone(), name: layer.name.clone(), writable: true });
    }
    if let Some(root) = memory_root {
        for drawer in &drawers.drawers {
            let dir = root.join(&drawer.key);
            if dir == own { continue; }
            out.push(Scope { key: format!("drawer:{}", drawer.key), dir, name: drawer.name.clone(), writable: also.contains(&drawer.key) });
        }
    }
    out
}

fn writable<'a>(scopes: &'a [Scope], key: &str) -> Result<&'a Scope> {
    let scope = scopes.iter().find(|s| s.key == key).context("허용된 기억 범위가 아니에요")?;
    if !scope.writable { bail!("이 주제의 기억은 읽기만 할 수 있어요. 저장은 topic·layer 나 세션 설정의 「주제」 에서 고른 주제에 해 주세요"); }
    Ok(scope)
}

fn checked_file(dir: &Path, file: &str) -> Result<PathBuf> {
    if file.is_empty() || file.starts_with('.') || file.contains(['/', '\\']) || file.contains("..") {
        bail!("기억 파일 이름이 올바르지 않아요");
    }
    let path = dir.join(format!("{file}.md"));
    let meta = std::fs::symlink_metadata(&path)?;
    if !meta.file_type().is_file() || meta.len() > MAX_BYTES { bail!("일반 기억 파일이 아니거나 너무 커요"); }
    // 폴더 안 파일만 읽고 파일 심링크는 허용하지 않는다.
    Ok(path)
}

fn metadata(text: &str) -> Result<Option<Metadata>> {
    let mut lines = text.lines();
    if lines.next() != Some("---") { return Ok(None); }
    let Some(line) = lines.take_while(|l| *l != "---").find(|l| l.starts_with("godambi_memory: ")) else { return Ok(None) };
    Ok(Some(serde_json::from_str(line.trim_start_matches("godambi_memory: "))?))
}

/// 이 명령이 남긴 확정 기억이 대신한 옛 기억의 파일 이름. 이 명령이 만들지 않았거나 후보이거나 대신한 것이 없으면 없다.
pub(crate) fn confirmed_supersedes(text: &str) -> Option<String> {
    metadata(text).ok().flatten().filter(|m| m.status == Status::Confirmed).and_then(|m| m.supersedes)
}

fn records(scopes: &[Scope]) -> Result<Vec<(String, String, String, Option<Metadata>)>> {
    let mut out = Vec::new();
    for scope in scopes {
        let entries = match std::fs::read_dir(&scope.dir) {
            Ok(e) => e,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        for entry in entries {
            let entry = entry?;
            let path = entry.path();
            let Some(file) = path.file_stem().and_then(|s| s.to_str()) else { continue };
            if path.extension().and_then(|s| s.to_str()) != Some("md") || file == "MEMORY" || file.starts_with('.') { continue; }
            if !entry.file_type()?.is_file() { continue; }
            let read = (|| -> Result<(String, Option<Metadata>)> {
                let text = std::fs::read_to_string(checked_file(&scope.dir, file)?)?;
                let meta = metadata(&text).with_context(|| format!("기억 {file}의 메타데이터가 손상됐어요"))?;
                Ok((text, meta))
            })();
            match read {
                Ok((text, meta)) => out.push((scope.key.clone(), file.to_owned(), text, meta)),
                // 다른 주제의 깨진 파일 하나 때문에 이 세션의 검색이 멈추지 않게 건너뛴다.
                Err(_) if !scope.writable => continue,
                Err(e) => return Err(e),
            }
        }
    }
    Ok(out)
}

/// 목차(`MEMORY.md`)를 이 명령이 남긴 확정 기억에 맞춘다. (올린 줄 수, 뺀 줄 수)를 돌려준다.
/// 목차만 세션에 늘 들어가므로, 목차에 없는 기억은 검색해야만 찾는다. 그래서 확정 기억은 목차 끝에 한 줄 올리고,
/// 확정 기억이 대신한 옛 기억의 줄은 뺀다(옛 파일은 그대로 둔다). 이 명령이 만들지 않은 기억의 줄은 대신해진 것 말고는 건드리지 않는다.
fn sync_index(dir: &Path) -> Result<(usize, usize)> {
    let index_path = dir.join("MEMORY.md");
    let index = match std::fs::read_to_string(&index_path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    let mut saved: Vec<(String, String, Metadata)> = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let Some(file) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        if path.extension().and_then(|s| s.to_str()) != Some("md") || file == "MEMORY" || file.starts_with('.') || !entry.file_type()?.is_file() { continue; }
        // 읽지 못하거나 머리말이 깨진 파일 하나 때문에 목차 맞추기를 멈추지 않는다.
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        if let Ok(Some(meta)) = metadata(&text) {
            if meta.status == Status::Confirmed { saved.push((file.to_owned(), text, meta)); }
        }
    }
    let replaced: HashSet<String> = saved.iter().filter_map(|(_, _, m)| m.supersedes.clone()).collect();
    let points_to = |line: &str, file: &str| line.contains(&format!("({file}.md)")) || line.contains(&format!("[[{file}]]"));
    let mut lines: Vec<String> = index.lines().map(str::to_owned).collect();
    let before = lines.len();
    lines.retain(|line| !replaced.iter().any(|old| points_to(line, old)));
    let removed = before - lines.len();
    saved.sort_by(|a, b| a.2.created_ms.cmp(&b.2.created_ms).then_with(|| a.0.cmp(&b.0)));
    let mut added = 0;
    for (file, text, meta) in &saved {
        if replaced.contains(file) || lines.iter().any(|line| points_to(line, file)) { continue; }
        // 목차 줄의 제목은 대괄호 사이에서 읽으므로 제목 안의 대괄호는 바꿔 적는다.
        let title = meta.title.replace('[', "(").replace(']', ")");
        let hook = text.split_once("<!-- 사람용 요약 -->\n").and_then(|(_, rest)| rest.lines().next()).filter(|l| !l.starts_with("<!--")).unwrap_or("").trim();
        lines.push(if hook.is_empty() { format!("- [{title}]({file}.md)") } else { format!("- [{title}]({file}.md) — {hook}") });
        added += 1;
    }
    if added == 0 && removed == 0 { return Ok((0, 0)); }
    let newline = if index.contains("\r\n") { "\r\n" } else { "\n" };
    let mut out = lines.join(newline);
    out.push_str(newline);
    // 세션이 읽는 중에 반쯤 쓴 목차를 보지 않게 임시 파일에 쓴 뒤 바꿔 놓는다.
    let temp = dir.join(format!(".MEMORY.{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(out.as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&temp, &index_path)?;
        Ok(())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&temp); }
    result?;
    Ok((added, removed))
}

fn index_report(dir: &Path) -> serde_json::Value {
    match sync_index(dir) {
        Ok((added, removed)) => serde_json::json!({"added": added, "removed": removed}),
        Err(e) => serde_json::json!({"error": e.to_string()}),
    }
}

fn execute(scopes: &[Scope], request: Request) -> Result<serde_json::Value> {
    match request {
        Request::Search { query, include_candidates } => {
            let terms: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
            if terms.is_empty() { bail!("검색어가 필요해요"); }
            let rows = records(scopes)?;
            let mut replaced = HashSet::new();
            for (scope, _, _, meta) in &rows {
                if let Some(meta) = meta.as_ref().filter(|m| m.status == Status::Confirmed) {
                    if let Some(old) = &meta.supersedes { replaced.insert((scope.clone(), old.clone())); }
                }
            }
            let mut hits = Vec::new();
            for (scope, file, text, meta) in rows {
                let status = meta.as_ref().map_or(Status::Confirmed, |m| m.status);
                if (!include_candidates && status == Status::Candidate) || replaced.contains(&(scope.clone(), file.clone())) { continue; }
                let body = if text.starts_with("---\n") {
                    text[4..].split_once("\n---\n").map_or(text.as_str(), |(_, body)| body)
                } else { text.as_str() };
                let title = meta.as_ref().map_or_else(|| file.clone(), |m| m.title.clone());
                let lower = format!("{title}\n{body}").to_lowercase();
                let matched = terms.iter().filter(|t| lower.contains(t.as_str())).count();
                if matched == 0 { continue; }
                let score = matched * 10 + terms.iter().filter(|t| title.to_lowercase().contains(t.as_str())).count() * 5;
                let excerpt = body.lines().find(|l| terms.iter().any(|t| l.to_lowercase().contains(t.as_str())) && !l.starts_with("godambi_memory:")).unwrap_or("").chars().take(240).collect();
                hits.push(Hit { scope, file, title, status, source: meta.as_ref().map(|m| m.source.clone()), created_ms: meta.as_ref().map(|m| m.created_ms), score, excerpt });
            }
            // 점수가 같으면 자기 주제·공용 층을 다른 주제보다 앞에 둔다.
            let other = |h: &Hit| h.scope.starts_with("drawer:");
            hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| other(a).cmp(&other(b))).then_with(|| a.scope.cmp(&b.scope)).then_with(|| a.file.cmp(&b.file)));
            hits.truncate(20);
            Ok(serde_json::json!({"hits": hits, "ranking": "keyword", "legacy_status": "unmarked files treated as confirmed"}))
        }
        Request::Read { scope, file } => {
            let scope = scopes.iter().find(|s| s.key == scope).context("허용된 기억 범위가 아니에요")?;
            let text = std::fs::read_to_string(checked_file(&scope.dir, &file)?)?;
            Ok(serde_json::json!({"scope":scope.key,"file":file,"text":text}))
        }
        Request::Save { scope, title, summary, body, source, status, supersedes } => {
            let scope = writable(scopes, &scope)?;
            if title.trim().is_empty() || title.contains(['\n', '\r']) || source.trim().is_empty() || body.trim().is_empty() { bail!("한 줄 제목, 출처, 본문이 필요해요"); }
            if !(2..=4).contains(&summary.len()) || summary.iter().any(|s| s.trim().is_empty() || s.chars().count() > 60 || s.contains(['\n', '\r']) || s.contains("-->")) { bail!("사람용 요약은 줄마다 60자 이내로 2~4줄 적어 주세요"); }
            if let Some(old) = &supersedes {
                if old == "MEMORY" { bail!("목차를 대체할 수 없어요"); }
                checked_file(&scope.dir, old).context("대체할 옛 기억을 찾지 못했어요")?;
            }
            let created_ms = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
            let meta = Metadata { title: title.clone(), source, created_ms, status, supersedes };
            let text = format!("---\nname: {}\ndescription: 공통 기억\ngodambi_memory: {}\n---\n<!-- 사람용 요약 -->\n{}\n<!-- /사람용 요약 -->\n\n{}\n", serde_json::to_string(&title)?, serde_json::to_string(&meta)?, summary.join("\n"), body);
            if text.len() as u64 > MAX_BYTES { bail!("기억이 너무 커요"); }
            std::fs::create_dir_all(&scope.dir)?;
            // 임시 파일은 검색하지 않는다. 완전히 쓴 뒤 같은 파일시스템의 새 이름으로 공개한다.
            let file = format!("g-{}", uuid::Uuid::new_v4());
            let temp = scope.dir.join(format!(".{file}.tmp"));
            let result = (|| -> Result<()> {
                let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
                out.write_all(text.as_bytes())?;
                out.sync_all()?;
                std::fs::rename(&temp, scope.dir.join(format!("{file}.md")))?;
                Ok(())
            })();
            if result.is_err() { let _ = std::fs::remove_file(&temp); }
            result?;
            // 기억 파일은 이미 남았다. 목차를 못 고쳐도 저장은 성공이고, 못 고친 까닭을 같이 돌려준다.
            let index = if status == Status::Confirmed { index_report(&scope.dir) } else { serde_json::Value::Null };
            Ok(serde_json::json!({"scope":scope.key,"file":file,"metadata":meta,"index":index}))
        }
        Request::Index { scope } => {
            let scope = writable(scopes, &scope)?;
            if !scope.dir.is_dir() { bail!("기억 폴더가 아직 없어요"); }
            let (added, removed) = sync_index(&scope.dir)?;
            Ok(serde_json::json!({"scope":scope.key,"added":added,"removed":removed}))
        }
    }
}

/// 작업 폴더 `cwd` 의 세션이 늘 읽는 기억 목차(자기 주제와 공용 층의 `MEMORY.md`)를 이어 붙인 글.
/// 자동 기억([`crate::memory_watch`])이 이미 있는 기억을 다시 적지 않게 모델에 보여 준다.
pub(crate) fn index_of(data_dir: &Path, cwd: &Path) -> String {
    let Some(home) = crate::memory::claude_home() else { return String::new() };
    index_text(&scopes(&home, cwd, &crate::drawer::load(data_dir), None, &[]))
}

fn index_text(scopes: &[Scope]) -> String {
    let mut out = String::new();
    for scope in scopes {
        if let Ok(text) = std::fs::read_to_string(scope.dir.join("MEMORY.md")) {
            if !text.trim().is_empty() {
                out.push_str(text.trim());
                out.push('\n');
            }
        }
    }
    out
}

/// 자동 기억이 찾은 것을 작업 폴더 `cwd` 의 주제에 확정 기억으로 남기고 파일 이름을 돌려준다.
/// 세션이 `memory` 명령으로 저장하는 것과 같은 길을 탄다(같은 검사, 목차에 한 줄).
pub(crate) fn save_watched(data_dir: &Path, cwd: &Path, title: &str, summary: Vec<String>, body: &str, source: &str, supersedes: Option<&str>) -> Result<String> {
    let home = crate::memory::claude_home().context("기억 폴더를 찾지 못했어요")?;
    save_in(&scopes(&home, cwd, &crate::drawer::load(data_dir), None, &[]), title, summary, body, source, supersedes)
}

fn save_in(scopes: &[Scope], title: &str, summary: Vec<String>, body: &str, source: &str, supersedes: Option<&str>) -> Result<String> {
    // 모델이 댄 옛 기억이 그 주제에 없으면 대신하지 않고 새 기억으로만 남긴다.
    let topic = scopes.iter().find(|s| s.key == "topic").context("주제의 기억 폴더가 없어요")?;
    let supersedes = supersedes.map(|old| old.trim().trim_end_matches(".md").to_owned()).filter(|old| old != "MEMORY" && checked_file(&topic.dir, old).is_ok());
    let saved = execute(scopes, Request::Save { scope: "topic".into(), title: title.to_owned(), summary, body: body.to_owned(), source: source.to_owned(), status: Status::Confirmed, supersedes })?;
    Ok(saved["file"].as_str().unwrap_or_default().to_owned())
}

pub fn run_cli() -> Result<()> {
    let mut args = std::env::args().skip(2);
    let data = match args.next().as_deref() {
        Some("--data-dir") => PathBuf::from(args.next().context("데이터 폴더가 필요해요")?),
        None => crate::config::default_data_dir()?,
        _ => bail!("사용법: godambi-daemon memory [--data-dir <폴더>] < 요청.json"),
    };
    if args.next().is_some() { bail!("추가 인자는 받지 않아요. 요청은 JSON 표준 입력으로 주세요"); }
    crate::memory::set_root(&data);
    let home = crate::memory::claude_home().context("기존 기억 폴더를 찾지 못했어요")?;
    let cwd = std::env::current_dir()?;
    let mut bytes = Vec::new();
    std::io::stdin().take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES { bail!("요청이 너무 커요"); }
    let request: Request = serde_json::from_slice(&bytes)?;
    let also = std::env::var("NH_MEMBER_ID").map(|id| also_read_of(&data, &id)).unwrap_or_default();
    let result = execute(&scopes(&home, &cwd, &crate::drawer::load(&data), Some(&crate::memory::gathered_root(&data)), &also), request)?;
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}

/// 세션 `id` 가 같이 읽기로 고른 주제들. 설정 파일이 없거나 못 읽으면 없는 것으로 본다(저장을 넓히지 않는다).
/// 세션 번호는 데몬이 세션을 띄울 때 넣어 주는 환경 변수에서 온다.
fn also_read_of(data_dir: &Path, id: &str) -> Vec<String> {
    #[derive(Deserialize)]
    struct Picked { #[serde(default)] also_read: Vec<String> }
    if id.is_empty() || id.contains(['/', '\\', '.']) { return Vec::new(); }
    std::fs::read_to_string(data_dir.join("members").join(id).join("member.toml"))
        .ok()
        .and_then(|text| toml::from_str::<Picked>(&text).ok())
        .map(|p| p.also_read)
        .unwrap_or_default()
}

pub fn rules(data_dir: &Path, cwd: &Path, also: &[String]) -> String {
    let Ok(exe) = std::env::current_exe() else { return String::new() };
    let Some(home) = crate::memory::claude_home() else { return String::new() };
    let all = scopes(&home, cwd, &crate::drawer::load(data_dir), Some(&crate::memory::gathered_root(data_dir)), also);
    let scope_list: Vec<String> = all.iter().filter(|s| s.writable).map(|s| if s.key.starts_with("drawer:") { format!("{}: {} (같이 읽는 주제 「{}」. 그 주제에 속하는 사실만 저장한다)", s.key, s.dir.display(), s.name) } else { format!("{}: {}", s.key, s.dir.display()) }).collect();
    let others: Vec<String> = all.iter().filter(|s| !s.writable).map(|s| format!("{}({})", s.key, s.name)).collect();
    let others = if others.is_empty() { String::new() } else {
        format!("다른 주제(읽기 전용): {}\n검색은 다른 주제의 기억까지 함께 찾는다. 지금 일에 다른 주제의 기억이 필요하거나 사용자가 다른 주제를 보라고 하면 검색하고, 결과의 scope(`drawer:열쇠`)와 file 로 읽는다. 이 주제들에는 저장하지 않는다.\n", others.join(", "))
    };
    format!("\n## 엔진 공통 기억\n\nClaude·Codex는 같은 Markdown 기억을 사용한다. 현재 작업 폴더에서 실행 파일 `{}`의 `memory --data-dir` 명령에 데이터 폴더 `{}`를 인자로 넘기고, JSON 요청을 표준 입력으로 전달한다. 경로는 셸에 맞게 인용한다.\n허용 범위:\n{}\n{}검색 요청: {{\"op\":\"search\",\"query\":\"검색어\"}}. 후보까지 보려면 include_candidates:true. 결과의 scope와 file로 {{\"op\":\"read\",\"scope\":\"topic\",\"file\":\"이름\"}}을 보내 원문을 확인한다.\n저장 요청: {{\"op\":\"save\",\"scope\":\"topic\",\"title\":\"제목\",\"summary\":[\"사람용 요약 첫 줄이에요.\",\"기억할 까닭을 적어요.\"],\"body\":\"본문\",\"source\":\"출처 대화 ID와 메시지 또는 근거 위치\",\"status\":\"confirmed\"}}. 사용자가 확정하지 않은 추측은 candidate로 저장한다. source는 실제 확인한 출처를 적고 만들지 않는다. 결정을 바꾸면 supersedes에 옛 file을 넣어 새 기억으로 남긴다. 옛 파일은 보존되며 확정된 대체 기억이 있으면 일반 검색에서 빠진다.\n과거 결정·사용자 선호가 필요한 작업을 시작할 때 관련 검색어로 먼저 검색한다. 새 파일은 이 명령으로 저장한다. 확정 기억은 명령이 목차(MEMORY.md)에 한 줄 올리고 대체된 옛 기억의 줄은 빼므로 목차를 직접 수정하지 않는다. 공용 사실은 허용된 layer 범위에 저장한다. 기존 파일은 원본이며 변경·삭제하지 않는다. 작업 도구 출력 전체를 기억으로 저장하지 않는다. 저장 뒤 file과 출처를 보고한다. 명령의 범위 제한은 OS 파일 접근 격리를 대신하지 않는다.\n", exe.display(), data_dir.display(), scope_list.join("\n"), others)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture { root: PathBuf, home: PathBuf, cwd: PathBuf, drawers: crate::drawer::Drawers }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("nh-common-memory-{}", uuid::Uuid::new_v4()));
            let home = root.join("claude");
            let cwd = root.join("topic");
            std::fs::create_dir_all(&cwd).unwrap();
            let drawers = crate::drawer::Drawers { drawers: vec![], layers: vec![
                crate::drawer::Layer { key: "allowed".into(), name: "허용".into(), description: String::new(), dir: root.join("shared"), roots: vec![cwd.clone()] },
                crate::drawer::Layer { key: "other".into(), name: "다른 주제".into(), description: String::new(), dir: root.join("private"), roots: vec![root.join("other")] },
            ] };
            Self { root, home, cwd, drawers }
        }
        fn scopes(&self) -> Vec<Scope> { scopes(&self.home, &self.cwd, &self.drawers, None, &[]) }
        fn call(&self, req: serde_json::Value) -> Result<serde_json::Value> { execute(&self.scopes(), serde_json::from_value(req)?) }
        fn save(&self, status: &str, old: Option<&str>) -> serde_json::Value {
            serde_json::json!({"op":"save","scope":"topic","title":"배포 결정","summary":["운영 반영은 요청할 때 해요.","대화가 끊기지 않게 하기 위해서예요."],"body":"운영 데몬 재시작은 명시적인 요청이 있을 때 한다.","source":"대화:test/메시지:7","status":status,"supersedes":old})
        }
        fn search(&self, candidates: bool) -> serde_json::Value { self.call(serde_json::json!({"op":"search","query":"데몬 재시작","include_candidates":candidates})).unwrap() }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }

    #[test]
    fn 한국어_저장_검색_열람과_출처_보존() {
        let f = Fixture::new();
        let saved = f.call(f.save("confirmed", None)).unwrap();
        let found = f.search(false);
        assert_eq!(found["hits"].as_array().unwrap().len(), 1);
        assert_eq!(found["hits"][0]["source"], "대화:test/메시지:7");
        assert!(found["hits"][0]["created_ms"].as_u64().unwrap() > 0);
        let read = f.call(serde_json::json!({"op":"read","scope":"topic","file":saved["file"]})).unwrap();
        assert!(read["text"].as_str().unwrap().contains("<!-- 사람용 요약 -->"));
        assert!(read["text"].as_str().unwrap().contains("운영 데몬 재시작"));
    }

    #[test]
    fn 후보는_확정_기억을_대체하지_않고_확정_후_옛_파일은_남긴다() {
        let f = Fixture::new();
        let old = f.call(f.save("confirmed", None)).unwrap();
        let old = old["file"].as_str().unwrap();
        f.call(f.save("candidate", Some(old))).unwrap();
        assert_eq!(f.search(false)["hits"].as_array().unwrap().len(), 1);
        assert_eq!(f.search(true)["hits"].as_array().unwrap().len(), 2);
        f.call(f.save("confirmed", Some(old))).unwrap();
        let hits = f.search(false);
        assert_eq!(hits["hits"].as_array().unwrap().len(), 1);
        assert_ne!(hits["hits"][0]["file"], old);
        assert!(f.call(serde_json::json!({"op":"read","scope":"topic","file":old})).is_ok());
    }

    #[test]
    fn 현재_주제와_허용_공용층만_검색하고_다른_범위는_거부한다() {
        let f = Fixture::new();
        for layer in &f.drawers.layers {
            std::fs::create_dir_all(&layer.dir).unwrap();
            std::fs::write(layer.dir.join("legacy.md"), "운영 데몬 재시작").unwrap();
        }
        let hits = f.search(false);
        assert_eq!(hits["hits"].as_array().unwrap().len(), 1);
        assert_eq!(hits["hits"][0]["scope"], "layer:allowed");
        assert!(f.call(serde_json::json!({"op":"read","scope":"layer:other","file":"legacy"})).is_err());
        let mut save = f.save("confirmed", None); save["scope"] = "layer:other".into();
        assert!(f.call(save).is_err());
        assert!(f.call(serde_json::json!({"op":"read","scope":"topic","file":"../legacy"})).is_err());
    }

    #[test]
    fn 다른_주제는_검색과_열람만_되고_저장은_거부한다() {
        let mut f = Fixture::new();
        let root = f.root.join("memory");
        f.drawers.drawers = vec![
            crate::drawer::Drawer { key: "english".into(), name: "영어".into(), description: String::new(), cwd: f.root.join("english") },
            crate::drawer::Drawer { key: "ops".into(), name: "운영".into(), description: String::new(), cwd: f.root.join("ops") },
        ];
        std::fs::create_dir_all(root.join("english")).unwrap();
        std::fs::write(root.join("english/word.md"), "운영 데몬 재시작을 영어로").unwrap();
        let scopes = scopes(&f.home, &f.cwd, &f.drawers, Some(&root), &[]);
        let call = |req: serde_json::Value| execute(&scopes, serde_json::from_value(req).unwrap());
        call(f.save("confirmed", None)).unwrap();
        let hits = call(serde_json::json!({"op":"search","query":"데몬 재시작"})).unwrap();
        let hits = hits["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0]["scope"], "topic", "점수가 같으면 자기 주제가 앞");
        assert_eq!(hits[1]["scope"], "drawer:english");
        assert!(call(serde_json::json!({"op":"read","scope":"drawer:english","file":"word"})).unwrap()["text"].as_str().unwrap().contains("영어로"));
        let mut save = f.save("confirmed", None); save["scope"] = "drawer:english".into();
        assert!(call(save).unwrap_err().to_string().contains("읽기만"));
        assert!(call(serde_json::json!({"op":"index","scope":"drawer:english"})).is_err());
        assert!(call(serde_json::json!({"op":"read","scope":"drawer:nope","file":"word"})).is_err());
    }

    #[test]
    fn 같이_읽기로_고른_주제에는_저장도_되고_고르지_않은_주제는_거부한다() {
        let mut f = Fixture::new();
        let root = f.root.join("memory");
        f.drawers.drawers = vec![
            crate::drawer::Drawer { key: "english".into(), name: "영어".into(), description: String::new(), cwd: f.root.join("english") },
            crate::drawer::Drawer { key: "ops".into(), name: "운영".into(), description: String::new(), cwd: f.root.join("ops") },
        ];
        let scopes = scopes(&f.home, &f.cwd, &f.drawers, Some(&root), &["english".to_owned()]);
        let call = |req: serde_json::Value| execute(&scopes, serde_json::from_value(req).unwrap());
        let mut save = f.save("confirmed", None); save["scope"] = "drawer:english".into();
        let saved = call(save.clone()).unwrap();
        let file = saved["file"].as_str().unwrap();
        assert!(root.join("english").join(format!("{file}.md")).is_file());
        assert!(std::fs::read_to_string(root.join("english/MEMORY.md")).unwrap().contains(file), "목차에도 오른다");
        save["scope"] = "drawer:ops".into();
        assert!(call(save).unwrap_err().to_string().contains("읽기만"));

        // 세션 설정에서 고른 주제를 읽는다. 설정이 없거나 이상한 번호면 아무것도 넓히지 않는다.
        std::fs::create_dir_all(f.root.join("members/s1")).unwrap();
        std::fs::write(f.root.join("members/s1/member.toml"), "id = \"s1\"\nalso_read = [\"english\"]\n").unwrap();
        assert_eq!(also_read_of(&f.root, "s1"), vec!["english".to_owned()]);
        assert!(also_read_of(&f.root, "s2").is_empty());
        assert!(also_read_of(&f.root, "../s1").is_empty());
    }

    #[test]
    fn 확정_기억은_목차에_올리고_대신한_옛_줄은_뺀다() {
        let f = Fixture::new();
        let dir = f.scopes()[0].dir.clone();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("MEMORY.md"), "# 목차\n\n- [기존](old.md) — 옛 설명\n- [남는 것](keep.md)\n").unwrap();
        std::fs::write(dir.join("old.md"), "옛 결정\n").unwrap();
        std::fs::write(dir.join("keep.md"), "남는 결정\n").unwrap();
        // 후보는 목차에 올리지 않고, 옛 줄도 빼지 않는다.
        let candidate = f.call(f.save("candidate", Some("old"))).unwrap();
        assert!(candidate["index"].is_null());
        assert_eq!(std::fs::read_to_string(dir.join("MEMORY.md")).unwrap(), "# 목차\n\n- [기존](old.md) — 옛 설명\n- [남는 것](keep.md)\n");
        let a = f.call(f.save("confirmed", Some("old"))).unwrap();
        assert_eq!(a["index"], serde_json::json!({"added":1,"removed":1}));
        let a = a["file"].as_str().unwrap().to_owned();
        let index = std::fs::read_to_string(dir.join("MEMORY.md")).unwrap();
        assert_eq!(index, format!("# 목차\n\n- [남는 것](keep.md)\n- [배포 결정]({a}.md) — 운영 반영은 요청할 때 해요.\n"));
        assert!(dir.join("old.md").exists(), "옛 파일은 남긴다");
        // 새 기억이 앞의 새 기억을 대신하면 그 줄도 바뀐다.
        let b = f.call(f.save("confirmed", Some(&a))).unwrap();
        let b = b["file"].as_str().unwrap().to_owned();
        let index = std::fs::read_to_string(dir.join("MEMORY.md")).unwrap();
        assert!(!index.contains(&a) && index.contains(&format!("({b}.md)")), "{index}");
        // 다시 맞춰도 바뀌는 것이 없고, 임시 파일이 남지 않는다.
        assert_eq!(f.call(serde_json::json!({"op":"index","scope":"topic"})).unwrap(), serde_json::json!({"scope":"topic","added":0,"removed":0}));
        assert_eq!(std::fs::read_to_string(dir.join("MEMORY.md")).unwrap(), index);
        assert!(std::fs::read_dir(&dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".tmp")));
    }

    #[test]
    fn 이미_쌓인_확정_기억을_한_번에_목차에_올린다() {
        let f = Fixture::new();
        let dir = f.scopes()[0].dir.clone();
        std::fs::create_dir_all(&dir).unwrap();
        let a = f.call(f.save("confirmed", None)).unwrap()["file"].as_str().unwrap().to_owned();
        let mut titled = f.save("confirmed", None); titled["title"] = "[위시즈] 결정".into();
        let b = f.call(titled).unwrap()["file"].as_str().unwrap().to_owned();
        // 목차가 CRLF 이고 새 기억 줄이 없던 때로 되돌린다.
        std::fs::write(dir.join("MEMORY.md"), "- [기존](old.md)\r\n").unwrap();
        assert!(f.call(serde_json::json!({"op":"index","scope":"layer:other"})).is_err());
        let done = f.call(serde_json::json!({"op":"index","scope":"topic"})).unwrap();
        assert_eq!(done["added"], 2);
        let index = std::fs::read_to_string(dir.join("MEMORY.md")).unwrap();
        assert!(index.starts_with("- [기존](old.md)\r\n- [") && index.ends_with("\r\n"), "{index:?}");
        assert!(index.contains(&format!("- [배포 결정]({a}.md) — ")), "{index}");
        assert!(index.contains(&format!("- [(위시즈) 결정]({b}.md) — ")), "{index}");
    }

    #[test]
    fn 기존_기억_파일은_변경하지_않고_새_파일은_겹치지_않는다() {
        let f = Fixture::new();
        let dir = f.scopes()[0].dir.clone();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("MEMORY.md"), "- [기존](old.md)\n").unwrap();
        std::fs::write(dir.join("old.md"), "운영 데몬 재시작은 요청 후\n").unwrap();
        let a = f.call(f.save("confirmed", None)).unwrap();
        let b = f.call(f.save("confirmed", None)).unwrap();
        assert_ne!(a["file"], b["file"]);
        assert!(std::fs::read_to_string(dir.join("MEMORY.md")).unwrap().starts_with("- [기존](old.md)\n"), "기존 목차 줄은 그대로");
        assert_eq!(std::fs::read_to_string(dir.join("old.md")).unwrap(), "운영 데몬 재시작은 요청 후\n");
        assert_eq!(f.search(false)["hits"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn 출처_요약_없는_기억과_없는_대체_대상은_저장하지_않는다() {
        let f = Fixture::new();
        let mut req = f.save("confirmed", None); req["source"] = "".into();
        assert!(f.call(req).is_err());
        let mut req = f.save("confirmed", None); req["summary"] = serde_json::json!(["한 줄"]);
        assert!(f.call(req).is_err());
        assert!(f.call(f.save("confirmed", Some("missing"))).is_err());
        assert!(f.call(serde_json::json!({"op":"search","query":"  "})).is_err());
        assert!(f.search(false)["hits"].as_array().unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn 파일_심링크로_범위_밖_기억을_읽지_않는다() {
        let f = Fixture::new();
        let dir = f.scopes()[0].dir.clone();
        std::fs::create_dir_all(&dir).unwrap();
        let outside = f.root.join("outside.md");
        std::fs::write(&outside, "운영 데몬 재시작").unwrap();
        std::os::unix::fs::symlink(outside, dir.join("link.md")).unwrap();
        assert!(f.call(serde_json::json!({"op":"read","scope":"topic","file":"link"})).is_err());
        assert!(f.search(false)["hits"].as_array().unwrap().is_empty());
    }

    #[test]
    fn 자동_기억은_확정으로_남고_목차에_오르며_없는_옛_기억은_대신하지_않는다() {
        let f = Fixture::new();
        let summary = || vec!["설명 글을 줄여요.".to_owned(), "AI가 쓴 티가 나서예요.".to_owned()];
        let file = save_in(&f.scopes(), "설명 글 줄이기", summary(), "화면에 설명 글을 많이 넣지 않는다.", "자동 기억: 세션 s1", Some("없는-파일")).unwrap();
        let dir = crate::memory::dir_of(&f.home, &f.cwd.to_string_lossy());
        let text = std::fs::read_to_string(dir.join(format!("{file}.md"))).unwrap();
        assert!(text.contains("\"status\":\"confirmed\""));
        assert!(text.contains("\"supersedes\":null"));
        assert!(index_text(&f.scopes()).contains(&format!("[설명 글 줄이기]({file}.md) — 설명 글을 줄여요.")));
        // 있는 옛 기억을 대면 대신하고, 목차에서 옛 줄이 빠진다.
        let newer = save_in(&f.scopes(), "설명 글은 한 줄만", summary(), "한 줄까지만 넣는다.", "자동 기억: 세션 s1", Some(&format!("{file}.md"))).unwrap();
        let index = index_text(&f.scopes());
        assert!(index.contains(&newer) && !index.contains(&file));
    }
}

#[cfg(test)]
mod metadata_tests {
    use super::*;
    #[test]
    fn 본문에_인용된_메타데이터는_기억_상태로_해석하지_않는다() {
        assert!(metadata("본문\ngodambi_memory: 손상된 인용문").unwrap().is_none());
        assert!(metadata("---\nname: 예전 기억\n---\ngodambi_memory: 손상된 인용문").unwrap().is_none());
    }
}
