//! 리포트: 구성원이 쓴 보고서 파일. `<리포트 폴더>/<연-월>/<날짜-시각>_<작성자>_<제목>.md` 또는 `.html`.
//!
//! 마크다운은 맨 위 머리말(`---` 사이)에 제목, 작성, 날짜, 요청을 적는다(양식은 `TEMPLATE`).
//! HTML 은 `<title>` 과 `<meta name="nh-…">` 로 적는다. 그림·자료가 여럿이면 `<연-월>/<폴더>/index.html`.
//! 머리말이 없으면 파일 이름(`날짜-시각_작성자_제목`)에서 읽는다.
//! 화면은 목록을 받아 보여 주고, 고른 파일의 본문을 받아 그린다.
//!
//! 리포트는 프로젝트(서랍) → 주제(쓴 세션)로 묶어 「대장」 으로 본다. 리포트 파일에는 쓴 세션의 이름만 있고
//! 세션은 지워지거나 이름이 바뀌니, 리포트를 처음 본 때 그 세션의 서랍을 `.projects.json` 에 적어 둔다.

use anyhow::{Context as _, Result, bail};
use nh_proto::ReportInfo;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 목록에 담는 최대 개수(최근 것부터).
const MAX_REPORTS: usize = 500;
/// 화면으로 보내는 본문의 최대 크기.
const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// 글 리포트(`.md`) 양식. 「리포트 쓰기」 매뉴얼에 그대로 들어간다.
pub const TEMPLATE: &str = "---\n\
제목: 모델 A 대 B 응답 품질 비교\n\
작성: 김하늘\n\
날짜: 2026-11-18 14:32\n\
요청: 일반 대화 모델을 A로 바꿨는데 B와 품질 비교해 줘\n\
종류: 보관\n\
---\n\
\n\
# 모델 A 대 B 응답 품질 비교\n\
\n\
## 결론\n\
세 줄 이내. 무엇이 어떻다, 그래서 무엇을 권한다.\n\
\n\
## 정할 것\n\
질문으로 쓴다. 안마다 고르면 어떻게 되는지, 그리고 추천 하나.\n\
\n\
## 확인한 것\n\
근거(파일 경로, 돌린 명령, 조회 결과)를 붙인다.\n\
\n\
## 확인 못 한 것 · 추정\n\
추정은 추정이라고 적는다.\n\
\n\
## 다음 할 일\n\
\n\
## 부록\n\
원자료 경로, 명령, 긴 표.\n";

/// 「리포트 쓰기」 매뉴얼의 씨앗 글. `{dir}` 자리에 리포트 폴더가, `{template}` 자리에 글 양식이 들어간다.
const MANUAL: &str = include_str!("../../../packaging/team/seed/manuals/리포트-쓰기.md");

/// `.html` 리포트 양식. 매뉴얼 폴더의 `_도구/리포트/리포트-양식.html` 로 깔린다.
pub const HTML_TEMPLATE: &str = include_str!("../../../packaging/team/seed/manuals/_도구/리포트/리포트-양식.html");

/// 「리포트 쓰기」 매뉴얼의 본문. 폴더 자리는 `{dir}` 그대로 둔 글이다(손댄 글인지 견줄 때 쓴다).
pub fn manual_seed() -> String {
    MANUAL.replace("\r\n", "\n").replace("{template}", TEMPLATE)
}

/// 「리포트 쓰기」 매뉴얼의 본문. `{dir}` 자리에 리포트 폴더가 들어간다.
pub fn manual(dir: &Path) -> String {
    let dir = dir.display().to_string().replace('\\', "/");
    manual_seed().replace("{dir}", &dir)
}

/// 리포트 폴더가 없으면 만든다.
pub fn ensure(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)
}

/// 리포트를 프로젝트로 묶는 데 쓰는 것: 서랍들과, 지금 있는 세션이 어느 서랍에서 일하는가.
#[derive(Debug, Clone, Default)]
pub struct Shelf {
    /// (서랍 열쇠, 이름).
    pub projects: Vec<(String, String)>,
    /// (세션 이름, 그 세션의 서랍 열쇠).
    pub writers: Vec<(String, String)>,
}

impl Shelf {
    /// 이 이름으로 리포트를 쓴 세션의 서랍. 파일 이름에서는 빈칸이 `-` 로 바뀌니 빈칸·`-`·`_` 는 빼고 견준다.
    fn project_of(&self, author: &str) -> Option<&str> {
        let want = squash(author);
        if want.is_empty() {
            return None;
        }
        self.writers.iter().find(|(name, _)| squash(name) == want).map(|(_, key)| key.as_str())
    }
}

fn squash(name: &str) -> String {
    name.chars().filter(|c| !c.is_whitespace() && *c != '-' && *c != '_').flat_map(char::to_lowercase).collect()
}

/// 쓴 세션의 이름으로 지은 주제 이름. 끝의 번호(「… 2」)는 같은 주제를 이어받은 세션이라 뗀다.
fn topic_of(author: &str) -> Option<String> {
    let words: Vec<&str> = author.split(|c: char| c.is_whitespace() || c == '-' || c == '_').filter(|w| !w.is_empty()).collect();
    let keep = match words.split_last() {
        Some((last, rest)) if !rest.is_empty() && last.chars().all(|c| c.is_ascii_digit()) => rest,
        _ => &words[..],
    };
    let topic = keep.join(" ");
    (!topic.is_empty()).then_some(topic)
}

/// 리포트 목록(최근에 고친 것부터). 하위 폴더도 두 단계까지 본다. 프로젝트는 이미 적어 둔 것만 싣는다.
#[cfg(test)]
pub fn list(dir: &Path) -> Vec<ReportInfo> {
    list_with(dir, &Shelf::default())
}

/// 리포트 목록. 아직 프로젝트를 적지 않은 리포트는 쓴 세션의 서랍을 찾아 적어 둔다.
pub fn list_with(dir: &Path, shelf: &Shelf) -> Vec<ReportInfo> {
    let mut found = Vec::new();
    collect(dir, dir, 0, &mut found);
    let seen = load_seen(dir);
    for report in &mut found {
        report.read = seen.is_read(&report.file, report.modified_ms);
        report.decided = seen.is_decided(&report.file, report.modified_ms);
        // 사용자가 화면에서 정한 종류가 파일에 적힌 것보다 먼저다.
        if let Some(living) = seen.living.get(&report.file) {
            report.living = *living;
        }
        if let Some(temp) = seen.temp.get(&report.file) {
            report.temp = *temp;
        }
        // 이어 쓰는 보고서는 보관이다(치우지 않는다).
        if report.living {
            report.temp = false;
        }
    }
    {
        let _guard = FILED_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut filed = load_filed(dir);
        let mut fresh = false;
        for report in &mut found {
            let author = report.author.clone().unwrap_or_default();
            let slot = match filed.files.get(&report.file) {
                Some(slot) => Some(slot.clone()),
                // 처음 보는 리포트: 쓴 세션이 지금 있으면 그 서랍을 적어 둔다. 없으면 다음에 다시 찾아본다.
                None => shelf.project_of(&author).map(|key| {
                    let slot = Slot { project: key.to_owned(), topic: topic_of(&author).unwrap_or_default() };
                    filed.files.insert(report.file.clone(), slot.clone());
                    fresh = true;
                    slot
                }),
            };
            let slot = slot.unwrap_or_default();
            report.project = Some(slot.project).filter(|p| !p.is_empty());
            report.topic = Some(slot.topic).filter(|t| !t.is_empty()).or_else(|| topic_of(&author));
        }
        if fresh && let Err(e) = save_filed(dir, &filed) {
            tracing::warn!(dir = %dir.display(), "리포트의 프로젝트를 적지 못했어요: {e}");
        }
    }
    found.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| b.file.cmp(&a.file)));
    found.truncate(MAX_REPORTS);
    found
}

fn collect(root: &Path, dir: &Path, depth: u32, out: &mut Vec<ReportInfo>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name.starts_with('_') {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            if depth < 2 {
                collect(root, &path, depth + 1, out);
            }
            continue;
        }
        let kind = report_kind(&path);
        if kind == Kind::None {
            continue;
        }
        // 폴더 안의 HTML 은 첫 화면(index.html)만 리포트다. 나머지는 그 리포트의 자료다.
        if kind == Kind::Html && depth >= 2 && !name.eq_ignore_ascii_case("index.html") {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        // 머리말만 읽는다(앞부분 8KB).
        let head = read_head(&path, 8 * 1024);
        let file = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        // index.html 이면 폴더 이름이 그 리포트의 이름이다.
        let stem = if name.eq_ignore_ascii_case("index.html") {
            path.parent().and_then(|p| p.file_name()).map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
        } else {
            path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
        };
        let named = from_name(&stem);
        let fields = if kind == Kind::Html { html_fields(&head) } else { front_matter(&head) };
        let field = |key: &str| fields.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
        let heading = if kind == Kind::Html { None } else { first_heading(&head) };
        let (summary, decide) = glance(&path, kind, modified_ms, meta.len());
        // 폴더로 된 리포트는 그 안의 그림 하나를 표지로 삼는다.
        let cover = if name.eq_ignore_ascii_case("index.html") && depth >= 1 {
            path.parent().and_then(cover_of).map(|pic| match file.rsplit_once('/') {
                Some((folder, _)) => format!("{folder}/{pic}"),
                None => pic,
            })
        } else {
            None
        };
        out.push(ReportInfo {
            title: field("제목").or(heading).or_else(|| named.as_ref().map(|n| n.2.clone())).unwrap_or(stem),
            author: field("작성").or_else(|| named.as_ref().map(|n| n.1.clone())),
            date: field("날짜").or_else(|| named.as_ref().map(|n| n.0.clone())),
            request: field("요청"),
            modified_ms,
            size: meta.len(),
            file,
            summary,
            decide,
            cover,
            read: false,
            decided: false,
            living: field("종류").is_some_and(|kind| says_living(&kind)),
            temp: temp_in(&fields),
            project: None,
            topic: None,
        });
    }
}

/// 리포트 폴더의 표지 그림 이름. 고친 뒤 모습(`after…`)·표지(`cover…`·`poster…`)를 먼저 고르고,
/// 없으면 이름순 첫 그림이다. 고치기 전 사진(`before…`)은 다른 그림이 없을 때만 쓴다.
/// 같은 급에서는 이름에 `phone`·`narrow`·`mobile` 이 든 세로 사진을 뒤로 미룬다.
fn cover_of(folder: &Path) -> Option<String> {
    let mut pics: Vec<String> = std::fs::read_dir(folder)
        .ok()?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| {
            let ext = Path::new(n).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
            !n.starts_with('.') && matches!(ext.as_deref(), Some("png" | "jpg" | "jpeg" | "webp" | "gif"))
        })
        .collect();
    pics.sort();
    let rank = |n: &String| {
        let low = n.to_lowercase();
        let kind = if low.starts_with("cover") || low.starts_with("after") || low.starts_with("poster") {
            0
        } else if low.starts_with("before") {
            2
        } else {
            1
        };
        // 같은 급이면 휴대폰 폭으로 찍은 세로 사진보다 넓은 사진이 먼저다(카드 표지는 가로로 길다).
        let narrow = ["phone", "narrow", "mobile"].iter().any(|w| low.contains(w));
        (kind, narrow)
    };
    pics.into_iter().min_by_key(rank)
}

/// 목록에서 한눈에 볼 것(결론 앞부분, 정할 것 첫 줄)을 읽을 때 보는 앞부분의 크기.
const GLANCE_BYTES: usize = 256 * 1024;
/// 결론은 이만큼만 싣는다(화면은 두 줄로 자른다).
const SUMMARY_CHARS: usize = 200;
const DECIDE_CHARS: usize = 140;

type Glance = (Option<String>, Option<String>);

/// 리포트의 (결론 앞부분, 정할 것 첫 줄). 파일이 그대로면(고친 시각·크기) 전에 읽은 것을 쓴다.
fn glance(path: &Path, kind: Kind, modified_ms: i64, size: u64) -> Glance {
    static CACHE: std::sync::Mutex<Option<std::collections::HashMap<PathBuf, (i64, u64, Glance)>>> = std::sync::Mutex::new(None);
    if let Ok(guard) = CACHE.lock()
        && let Some((m, s, found)) = guard.as_ref().and_then(|cache| cache.get(path))
        && (*m, *s) == (modified_ms, size)
    {
        return found.clone();
    }
    let text = read_head(path, GLANCE_BYTES);
    let found = if kind == Kind::Html { html_glance(&text) } else { markdown_glance(&text) };
    if let Ok(mut guard) = CACHE.lock() {
        guard.get_or_insert_with(Default::default).insert(path.to_path_buf(), (modified_ms, size, found.clone()));
    }
    found
}

fn is_summary_heading(heading: &str) -> bool {
    heading.contains("결론")
}

fn is_decide_heading(heading: &str) -> bool {
    ["정할 것", "정할것", "결정할 것", "정해야 할 것"].iter().any(|word| heading.contains(word))
}

/// 줄 여럿을 (결론 앞부분, 정할 것 첫 줄) 꼴로 줄인다.
fn summary_of(lines: &[String]) -> Option<String> {
    let mut out = String::new();
    for line in lines {
        if out.chars().count() >= SUMMARY_CHARS {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(line);
    }
    Some(clip(&out, SUMMARY_CHARS)).filter(|s| !s.is_empty())
}

fn decide_of(lines: &[String]) -> Option<String> {
    let first = lines.first()?;
    // 「없음」「없습니다」「해당 없음」 은 정할 것이 없다는 말이다.
    let bare = first.trim_start_matches("해당").trim_start();
    if bare.starts_with("없음") || bare.starts_with("없습니다") || bare.starts_with("없다") || bare.starts_with("없어요") {
        return None;
    }
    Some(clip(first, DECIDE_CHARS)).filter(|s| !s.is_empty())
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// 마크다운 한 줄에서 목록 표시·강조 표시를 떼고 글만 남긴다. 표·가로줄·빈 줄은 `None`.
fn clean_line(line: &str) -> Option<String> {
    let mut text = line.trim().trim_start_matches('>').trim_start();
    if text.is_empty() || text.starts_with('|') || text.starts_with("```") || text.chars().all(|c| "-=*_ ".contains(c)) {
        return None;
    }
    for marker in ["- [ ] ", "- [x] ", "- ", "* ", "+ "] {
        if let Some(rest) = text.strip_prefix(marker) {
            text = rest;
            break;
        }
    }
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && digits <= 2 && let Some(rest) = text[digits..].strip_prefix(". ").or_else(|| text[digits..].strip_prefix(") ")) {
        text = rest;
    }
    let cleaned = text.replace("**", "").replace("__", "").replace('`', "");
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(cleaned).filter(|s| !s.is_empty())
}

/// 마크다운에서 제목이 `want` 인 칸의 글줄들(다음 제목 전까지).
fn markdown_section(text: &str, want: fn(&str) -> bool) -> Vec<String> {
    let mut lines = text.lines();
    let mut fenced = false;
    // 코드 칸 안의 `# …` 은 제목이 아니다.
    let heading = |line: &str, fenced: &mut bool| -> Option<String> {
        if line.trim_start().starts_with("```") {
            *fenced = !*fenced;
            return None;
        }
        if *fenced || !line.starts_with('#') {
            return None;
        }
        Some(line.trim_start_matches('#').trim().to_owned())
    };
    for line in lines.by_ref() {
        if heading(line, &mut fenced).is_some_and(|h| want(&h)) {
            break;
        }
    }
    let mut out = Vec::new();
    for line in lines {
        if heading(line, &mut fenced).is_some() {
            break;
        }
        if !fenced && let Some(clean) = clean_line(line) {
            out.push(clean);
        }
    }
    out
}

fn markdown_glance(text: &str) -> Glance {
    (summary_of(&markdown_section(text, is_summary_heading)), decide_of(&markdown_section(text, is_decide_heading)))
}

/// HTML 조각에서 꼬리표를 떼고 글줄로 나눈다(문단·목록·줄바꿈마다 한 줄).
fn html_lines(fragment: &str) -> Vec<String> {
    let mut text = String::with_capacity(fragment.len());
    let mut rest = fragment;
    while let Some(open) = rest.find('<') {
        text.push_str(&rest[..open]);
        let Some(close) = rest[open..].find('>') else {
            rest = "";
            break;
        };
        let tag = rest[open + 1..open + close].trim_start_matches('/').to_ascii_lowercase();
        let name: String = tag.chars().take_while(char::is_ascii_alphanumeric).collect();
        rest = &rest[open + close + 1..];
        match name.as_str() {
            // 안의 글이 본문이 아닌 것은 닫는 꼬리표까지 건너뛴다.
            "script" | "style" | "svg" | "thead" => {
                let end = format!("</{name}");
                rest = rest.to_ascii_lowercase().find(&end).map_or("", |at| &rest[at..]);
            }
            "p" | "li" | "br" | "div" | "tr" | "ul" | "ol" | "section" | "blockquote" | "dt" | "dd" | "table" => text.push('\n'),
            // 표 머리 칸이 든 줄은 내용이 아니라 칸 이름이다. 표시해 두었다가 줄째 버린다.
            "th" => text.push(TABLE_HEAD),
            "td" => text.push(' '),
            _ => {}
        }
    }
    text.push_str(rest);
    decode_entities(&text).lines().filter(|line| !line.contains(TABLE_HEAD)).filter_map(clean_line).collect()
}

/// [`html_lines`] 가 표 머리 칸(`<th>`)이 든 줄에 남기는 표시.
const TABLE_HEAD: char = '\u{1}';

/// HTML 에서 제목(`<h1>`~`<h4>`)이 `want` 인 칸의 글줄들(다음 제목 전까지).
fn html_section(html: &str, lower: &str, want: fn(&str) -> bool) -> Vec<String> {
    let next_heading = |from: usize| -> Option<usize> {
        let mut at = from;
        while let Some(found) = lower[at..].find("<h") {
            let start = at + found;
            if matches!(lower.as_bytes().get(start + 2), Some(b'1'..=b'4')) {
                return Some(start);
            }
            at = start + 2;
        }
        None
    };
    let mut at = 0;
    while let Some(start) = next_heading(at) {
        let level = &lower[start + 2..start + 3];
        let Some(open_end) = lower[start..].find('>').map(|i| start + i + 1) else { break };
        let Some(close) = lower[open_end..].find(&format!("</h{level}")).map(|i| open_end + i) else { break };
        let Some(after) = lower[close..].find('>').map(|i| close + i + 1) else { break };
        if want(&html_lines(&html[open_end..close]).join(" ")) {
            let end = next_heading(after).unwrap_or(html.len());
            return html_lines(&html[after..end]);
        }
        at = after;
    }
    Vec::new()
}

/// HTML 리포트: `<meta name="nh-summary|nh-decide">` 가 있으면 그것을, 없으면 본문의 「결론」「정할 것」 칸을 읽는다.
fn html_glance(html: &str) -> Glance {
    let lower = html.to_ascii_lowercase();
    let meta = |keys: [&str; 2]| keys.iter().find_map(|key| meta_content(html, &lower, key));
    let summary = meta(["nh-summary", "nh-결론"]).map(|s| clip(&s, SUMMARY_CHARS)).or_else(|| summary_of(&html_section(html, &lower, is_summary_heading)));
    let decide = match meta(["nh-decide", "nh-정할것"]) {
        Some(line) => decide_of(&[line]),
        None => decide_of(&html_section(html, &lower, is_decide_heading)),
    };
    (summary, decide)
}

/// 읽음·정함 표시를 적어 두는 파일(리포트 폴더 바로 아래). 숨은 파일이라 목록에는 나오지 않는다.
const SEEN_FILE: &str = ".seen.json";

/// 사용자가 어느 리포트를 읽었고 어느 정할 것을 닫았는가.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct Seen {
    /// 이 표시를 쓰기 시작한 때. 그 전에 쓴 리포트는 읽은 것·정한 것으로 친다(처음 켰을 때 전부 「안 읽음」 이 되지 않게).
    since_ms: i64,
    /// 리포트 → 읽은 때. 0 이면 「안 읽음으로」 돌려놓은 것이다.
    #[serde(default)]
    read: std::collections::BTreeMap<String, i64>,
    /// 리포트 → 정할 것을 닫았는가.
    #[serde(default)]
    decided: std::collections::BTreeMap<String, bool>,
    /// 리포트 → 사용자가 화면에서 정한 종류(이어 쓰는 보고서인가). 없으면 파일에 적힌 대로다.
    #[serde(default)]
    living: std::collections::BTreeMap<String, bool>,
    /// 리포트 → 사용자가 화면에서 정한 종류(임시인가, 아니면 보관). 없으면 파일에 적힌 대로다.
    #[serde(default)]
    temp: std::collections::BTreeMap<String, bool>,
}

/// 표시 파일을 읽고 고쳐 쓰는 동안 잡는다.
static SEEN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

impl Seen {
    fn is_read(&self, file: &str, modified_ms: i64) -> bool {
        self.read.get(file).map_or(modified_ms <= self.since_ms, |at| *at >= modified_ms)
    }

    fn is_decided(&self, file: &str, modified_ms: i64) -> bool {
        self.decided.get(file).copied().unwrap_or(modified_ms <= self.since_ms)
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn save_seen(dir: &Path, seen: &Seen) -> std::io::Result<()> {
    let tmp = dir.join(format!("{SEEN_FILE}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec(seen).unwrap_or_default())?;
    std::fs::rename(tmp, dir.join(SEEN_FILE))
}

/// 표시 파일을 읽는다. 없으면 지금을 시작으로 새로 만든다.
fn load_seen(dir: &Path) -> Seen {
    if let Some(seen) = std::fs::read(dir.join(SEEN_FILE)).ok().and_then(|bytes| serde_json::from_slice::<Seen>(&bytes).ok()) {
        return seen;
    }
    let seen = Seen { since_ms: now_ms(), ..Seen::default() };
    if let Err(e) = save_seen(dir, &seen) {
        tracing::warn!(dir = %dir.display(), "리포트 읽음 표시를 적지 못했어요: {e}");
    }
    seen
}

/// 한 번에 표시할 수 있는 리포트 수.
const MAX_MARK: usize = 1000;

/// 리포트들에 읽음(`read`)·정함(`decided`) 표시를 적는다. `None` 은 그대로 둔다. 없는 파일은 건너뛴다.
pub fn mark(dir: &Path, files: &[String], read: Option<bool>, decided: Option<bool>) -> Result<()> {
    if files.is_empty() || files.len() > MAX_MARK {
        bail!("한 번에 1~{MAX_MARK}개까지 표시할 수 있어요");
    }
    let _guard = SEEN_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut seen = load_seen(dir);
    let now = now_ms();
    for file in files {
        let path = resolve(dir, file)?;
        if !path.is_file() {
            continue;
        }
        if let Some(read) = read {
            seen.read.insert(file.clone(), if read { now } else { 0 });
        }
        if let Some(decided) = decided {
            seen.decided.insert(file.clone(), decided);
        }
    }
    // 지워진 리포트의 표시는 버린다.
    seen.read.retain(|file, _| resolve(dir, file).is_ok_and(|p| p.is_file()));
    seen.decided.retain(|file, _| resolve(dir, file).is_ok_and(|p| p.is_file()));
    save_seen(dir, &seen).context("보고서 읽음 표시를 저장하지 못했어요")
}

/// 리포트들을 이어 쓰는 보고서(`true`)·한 번 쓰는 보고서(`false`)로 정한다. 파일에 적힌 것보다 이것이 먼저다.
pub fn set_living(dir: &Path, files: &[String], living: bool) -> Result<()> {
    if files.is_empty() || files.len() > MAX_MARK {
        bail!("한 번에 1~{MAX_MARK}개까지 바꿀 수 있어요");
    }
    let _guard = SEEN_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut seen = load_seen(dir);
    for file in files {
        if resolve(dir, file)?.is_file() {
            seen.living.insert(file.clone(), living);
        }
    }
    // 지워진 리포트의 표시는 버린다.
    seen.living.retain(|file, _| resolve(dir, file).is_ok_and(|p| p.is_file()));
    save_seen(dir, &seen).context("보고서 종류를 저장하지 못했어요")
}

/// 리포트들을 임시(`true`)·보관(`false`)으로 정한다. 파일에 적힌 것보다 이것이 먼저다.
/// 임시로 바꾸면 이어 쓰는 보고서 표시는 내린다(이어 쓰는 보고서는 늘 보관이라서).
pub fn set_temp(dir: &Path, files: &[String], temp: bool) -> Result<()> {
    if files.is_empty() || files.len() > MAX_MARK {
        bail!("한 번에 1~{MAX_MARK}개까지 바꿀 수 있어요");
    }
    let _guard = SEEN_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut seen = load_seen(dir);
    for file in files {
        if resolve(dir, file)?.is_file() {
            seen.temp.insert(file.clone(), temp);
            if temp {
                seen.living.insert(file.clone(), false);
            }
        }
    }
    // 지워진 리포트의 표시는 버린다.
    seen.temp.retain(|file, _| resolve(dir, file).is_ok_and(|p| p.is_file()));
    seen.living.retain(|file, _| resolve(dir, file).is_ok_and(|p| p.is_file()));
    save_seen(dir, &seen).context("보고서 종류를 저장하지 못했어요")
}

/// 머리말 칸들에서 「종류」(옛 이름 「성격」)가 임시인가. 옛 값 `확인용` 도 받는다.
/// 적지 않았거나 다른 값이면 보관으로 본다(모르는 것은 치우지 않는다).
fn temp_in(fields: &[(String, String)]) -> bool {
    fields.iter().any(|(key, value)| (key == "종류" || key == "성격") && matches!(value.trim().to_lowercase().as_str(), "임시" | "확인용" | "temp" | "temporary"))
}

/// 사용자가 정할 것을 닫은 리포트 가운데 임시인 것을 `_지운것` 으로 옮긴다. 옮긴 리포트의 경로를 돌려준다.
pub fn tidy_decided(dir: &Path, files: &[String]) -> Vec<String> {
    let temps: std::collections::BTreeSet<String> = list_with(dir, &Shelf::default()).into_iter().filter(|r| r.temp).map(|r| r.file).collect();
    let mut moved = Vec::new();
    for file in files.iter().filter(|file| temps.contains(*file)) {
        match trash(dir, file) {
            Ok(_) => moved.push(file.clone()),
            Err(e) => tracing::warn!(file, "임시 보고서를 치우지 못했어요: {e}"),
        }
    }
    moved
}

/// 머리말의 `종류:`(HTML 은 `nh-kind`)에 적힌 말이 이어 쓰는 보고서라는 뜻인가.
/// 「이어 쓰기」「계속 고침」「living」「ongoing」 을 받는다. 적지 않았거나 다른 말이면 한 번 쓰는 보고서다.
fn says_living(value: &str) -> bool {
    let value = value.to_lowercase();
    ["이어", "계속", "living", "ongoing"].iter().any(|word| value.contains(word))
}

/// 리포트마다 프로젝트·주제를 적어 두는 파일(리포트 폴더 바로 아래). 숨은 파일이라 목록에는 나오지 않는다.
const FILED_FILE: &str = ".projects.json";
static FILED_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// 주제 이름의 최대 글자 수.
const MAX_TOPIC: usize = 60;

/// 리포트 하나가 든 자리. 빈 글은 「없음」 이다(프로젝트 없음 = 어느 서랍 것도 아님, 주제 없음 = 쓴 세션 이름을 쓴다).
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Slot {
    #[serde(default)]
    project: String,
    #[serde(default)]
    topic: String,
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct Filed {
    #[serde(default)]
    files: std::collections::BTreeMap<String, Slot>,
}

fn load_filed(dir: &Path) -> Filed {
    std::fs::read(dir.join(FILED_FILE)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn save_filed(dir: &Path, filed: &Filed) -> std::io::Result<()> {
    let tmp = dir.join(format!("{FILED_FILE}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec_pretty(filed).unwrap_or_default())?;
    std::fs::rename(tmp, dir.join(FILED_FILE))
}

/// 리포트들을 다른 프로젝트(`project`, 빈 글이면 어디에도 넣지 않는다)·주제(`topic`, 빈 글이면 쓴 세션 이름으로)로 옮긴다.
/// `None` 은 그대로 둔다. 없는 파일은 건너뛴다.
pub fn file(dir: &Path, shelf: &Shelf, files: &[String], project: Option<&str>, topic: Option<&str>) -> Result<()> {
    if files.is_empty() || files.len() > MAX_MARK {
        bail!("한 번에 1~{MAX_MARK}개까지 옮길 수 있어요");
    }
    if project.is_none() && topic.is_none() {
        bail!("옮길 프로젝트나 주제를 선택해 주세요");
    }
    if let Some(key) = project.filter(|key| !key.is_empty())
        && !shelf.projects.iter().any(|(k, _)| k == key)
    {
        bail!("`{key}` 프로젝트가 없어요");
    }
    let topic = topic.map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "));
    if topic.as_ref().is_some_and(|t| t.chars().count() > MAX_TOPIC) {
        bail!("주제 이름은 {MAX_TOPIC}자까지 쓸 수 있어요");
    }
    let _guard = FILED_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut filed = load_filed(dir);
    for file in files {
        if !resolve(dir, file)?.is_file() {
            continue;
        }
        let slot = filed.files.entry(file.clone()).or_default();
        if let Some(project) = project {
            project.clone_into(&mut slot.project);
        }
        if let Some(topic) = &topic {
            slot.topic.clone_from(topic);
        }
    }
    // 지워진 리포트의 자리는 버린다.
    filed.files.retain(|file, _| resolve(dir, file).is_ok_and(|p| p.is_file()));
    save_filed(dir, &filed).context("보고서의 프로젝트를 저장하지 못했어요")
}

fn read_head(path: &Path, limit: usize) -> String {
    use std::io::Read as _;
    let mut buf = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(limit as u64).read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).into_owned()
}

/// 맨 위 `---` 사이의 `열쇠: 값` 줄들.
fn front_matter(text: &str) -> Vec<(String, String)> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim) != Some("---") {
        return Vec::new();
    }
    lines
        .take_while(|line| line.trim() != "---")
        .filter_map(|line| line.split_once(':'))
        .map(|(key, value)| (key.trim().to_owned(), value.trim().trim_matches('"').to_owned()))
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Markdown,
    Html,
    None,
}

fn report_kind(path: &Path) -> Kind {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("md") => Kind::Markdown,
        Some("html" | "htm") => Kind::Html,
        _ => Kind::None,
    }
}

/// `20261119-1658_Claude_일반-대화` → ("2026-11-19 16:58", "Claude", "일반 대화").
fn from_name(stem: &str) -> Option<(String, String, String)> {
    let mut parts = stem.splitn(3, '_');
    let (stamp, author, title) = (parts.next()?, parts.next()?, parts.next()?);
    let (day, time) = stamp.split_once('-')?;
    let digits = |s: &str, n: usize| s.len() == n && s.chars().all(|c| c.is_ascii_digit());
    if !digits(day, 8) || !digits(time, 4) || author.trim().is_empty() || title.trim().is_empty() {
        return None;
    }
    let date = format!("{}-{}-{} {}:{}", &day[..4], &day[4..6], &day[6..], &time[..2], &time[2..]);
    Some((date, author.trim().to_owned(), title.replace('-', " ").trim().to_owned()))
}

/// HTML 머리의 `<title>` 과 `<meta name="nh-작성|nh-요청|…">`(영문 이름도 받는다)를 머리말처럼 읽는다.
fn html_fields(head: &str) -> Vec<(String, String)> {
    let lower = head.to_ascii_lowercase();
    let mut out = Vec::new();
    if let Some(start) = lower.find("<title>")
        && let Some(end) = lower[start..].find("</title>")
    {
        let title = decode_entities(head[start + 7..start + end].trim());
        if !title.is_empty() {
            out.push(("제목".to_owned(), title));
        }
    }
    for (keys, field) in [
        (["nh-author", "nh-작성"], "작성"),
        (["nh-request", "nh-요청"], "요청"),
        (["nh-date", "nh-날짜"], "날짜"),
        (["nh-summary", "nh-결론"], "결론"),
        (["nh-decide", "nh-정할것"], "정할 것"),
        (["nh-kind", "nh-종류"], "종류"),
    ] {
        if let Some(value) = keys.iter().find_map(|key| meta_content(head, &lower, key)) {
            out.push((field.to_owned(), value));
        }
    }
    out
}

fn meta_content(head: &str, lower: &str, name: &str) -> Option<String> {
    let needle = format!("name=\"{name}\"");
    let at = lower.find(&needle.to_ascii_lowercase()).or_else(|| head.find(&needle))?;
    let tag_start = lower[..at].rfind('<')?;
    let tag_end = at + lower[at..].find('>')?;
    let tag = &head[tag_start..tag_end];
    let content = tag.find("content=\"")? + 9;
    let close = tag[content..].find('"')?;
    Some(decode_entities(tag[content..content + close].trim())).filter(|v| !v.is_empty())
}

fn decode_entities(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

fn first_heading(text: &str) -> Option<String> {
    text.lines().find_map(|line| line.strip_prefix("# ")).map(|t| t.trim().to_owned()).filter(|t| !t.is_empty())
}

/// 리포트 폴더 안의 파일 경로. 폴더 밖을 가리키거나 리포트(마크다운·HTML)가 아니면 거절한다.
pub fn resolve(dir: &Path, file: &str) -> Result<PathBuf> {
    let relative = Path::new(file);
    let safe = !file.is_empty()
        && report_kind(relative) != Kind::None
        && relative.components().all(|c| matches!(c, Component::Normal(_)));
    if !safe {
        bail!("보고서 파일 이름이 올바르지 않아요: `{file}`");
    }
    // 조각마다 붙여서 이 OS 의 구분자로 맞춘다(탐색기는 `/` 섞인 경로를 못 고른다).
    let mut path = dir.to_path_buf();
    for component in relative.components() {
        path.push(component);
    }
    Ok(path)
}

/// 지운 리포트를 모아 두는 폴더(목록은 `_` 로 시작하는 폴더를 보지 않는다).
pub const TRASH_DIR: &str = "_지운것";

/// 리포트를 `_지운것/<같은 경로>` 로 옮긴다. 같은 이름이 있으면 뒤에 번호를 붙인다. 옮긴 곳을 돌려준다.
pub fn trash(dir: &Path, file: &str) -> Result<PathBuf> {
    let mut from = resolve(dir, file)?;
    if !from.is_file() {
        bail!("보고서가 없어요: `{file}`");
    }
    let mut to = resolve(&dir.join(TRASH_DIR), file)?;
    // `<연-월>/<폴더>/index.html` 은 폴더째 옮긴다(그림·자료가 함께 있다).
    let parts: Vec<_> = Path::new(file).components().collect();
    let whole_folder = parts.len() >= 3 && from.file_name().is_some_and(|n| n.eq_ignore_ascii_case("index.html"));
    if whole_folder {
        from.pop();
        to.pop();
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let stem = to.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = to.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut n = 2;
    while to.exists() {
        to.set_file_name(format!("{stem}-{n}{ext}"));
        n += 1;
    }
    std::fs::rename(&from, &to)?;
    Ok(to)
}

/// 데몬 PC 의 탐색기로 리포트 폴더를 연다. `file` 이 있으면 그 파일을 골라 둔다.
pub fn open_in_explorer(dir: &Path, file: Option<&str>) -> Result<()> {
    let mut command = std::process::Command::new("explorer.exe");
    match file {
        Some(file) => {
            let path = resolve(dir, file)?;
            if !path.is_file() {
                bail!("보고서 `{file}` 파일이 없어요");
            }
            // explorer 는 `/select,` 와 경로를 한 인자로 받는다.
            command.arg(format!("/select,{}", path.display()));
        }
        None => {
            command.arg(dir);
        }
    }
    // explorer 는 창을 띄운 뒤 곧 1 로 끝나기도 한다. 띄우는 데 성공했는지만 본다.
    command.spawn().context("폴더를 열지 못했어요")?;
    Ok(())
}

/// 리포트 폴더 안의 파일 하나를 읽는다. 폴더 밖을 가리키면 거절한다.
pub fn read(dir: &Path, file: &str) -> Result<String> {
    let path = resolve(dir, file)?;
    let meta = std::fs::metadata(&path).with_context(|| format!("보고서 `{file}` 파일이 없어요"))?;
    if meta.len() > MAX_BYTES {
        bail!("보고서 `{file}` 파일이 너무 커요({} KB). 폴더에서 직접 열어 주세요", meta.len() / 1024);
    }
    let bytes = std::fs::read(&path).with_context(|| format!("보고서 `{file}` 파일을 읽지 못했어요"))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_리포트도_목록에_든다() {
        let dir = std::env::temp_dir().join(format!("nh-report-html-{}", std::process::id()));
        let month = dir.join("2026-11");
        std::fs::create_dir_all(month.join("서비스-구조도").join("근거")).unwrap();
        std::fs::write(
            month.join("20261119-1700_s1_모델-비교.html"),
            "<html><head><title>모델 비교 &amp; 표</title><meta name=\"nh-request\" content=\"두 모델 비교\"><meta name=\"nh-status\" content=\"완료\"></head></html>",
        )
        .unwrap();
        std::fs::write(month.join("서비스-구조도").join("index.html"), "<html><body>그림</body></html>").unwrap();
        std::fs::write(month.join("서비스-구조도").join("extra.html"), "<html></html>").unwrap();
        for pic in ["a.png", "before.png", "after-1.png"] {
            std::fs::write(month.join("서비스-구조도").join(pic), "x").unwrap();
        }
        std::fs::write(month.join("서비스-구조도").join("근거").join("a.html"), "<html></html>").unwrap();
        std::fs::write(month.join("20261119-1658_Claude_머리말-없음.md"), "본문만\n").unwrap();
        let reports = list(&dir);
        let by = |file: &str| reports.iter().find(|r| r.file == file).unwrap_or_else(|| panic!("{file} 없음: {reports:?}"));
        let html = by("2026-11/20261119-1700_s1_모델-비교.html");
        assert_eq!(html.title, "모델 비교 & 표");
        assert_eq!(html.request.as_deref(), Some("두 모델 비교"));
        assert_eq!(html.author.as_deref(), Some("s1"));
        assert_eq!(by("2026-11/서비스-구조도/index.html").title, "서비스-구조도");
        assert_eq!(by("2026-11/서비스-구조도/index.html").cover.as_deref(), Some("2026-11/서비스-구조도/after-1.png"), "고친 뒤 사진이 표지다");
        assert_eq!(html.cover, None, "파일 하나짜리 리포트는 표지가 없다");
        // 같은 급이면 휴대폰 폭 사진보다 넓은 사진이 표지다.
        let shots = month.join("표지-고르기");
        std::fs::create_dir_all(&shots).unwrap();
        for pic in ["after-away-phone.jpg", "after-wide.jpg", "before-wide.jpg"] {
            std::fs::write(shots.join(pic), "x").unwrap();
        }
        assert_eq!(cover_of(&shots).as_deref(), Some("after-wide.jpg"), "넓은 사진이 먼저다");
        std::fs::remove_file(shots.join("after-wide.jpg")).unwrap();
        assert_eq!(cover_of(&shots).as_deref(), Some("after-away-phone.jpg"), "넓은 것이 없으면 휴대폰 사진이라도 고친 뒤 것이 먼저다");
        std::fs::remove_dir_all(&shots).unwrap();
        let md = by("2026-11/20261119-1658_Claude_머리말-없음.md");
        assert_eq!((md.author.as_deref(), md.date.as_deref()), (Some("Claude"), Some("2026-11-19 16:58")));
        assert_eq!(reports.len(), 3, "폴더 안의 다른 HTML 은 리포트가 아니다: {reports:?}");
        // index.html 을 지우면 폴더째 옮긴다.
        let to = trash(&dir, "2026-11/서비스-구조도/index.html").unwrap();
        assert!(to.join("근거").join("a.html").is_file());
        assert!(!month.join("서비스-구조도").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 정한_임시_리포트만_치운다() {
        let dir = std::env::temp_dir().join(format!("nh-report-kind-{}", std::process::id()));
        let month = dir.join("2026-12");
        std::fs::create_dir_all(month.join("시안")).unwrap();
        std::fs::write(month.join("시안").join("index.html"), "<html><head><title>시안</title><meta name=\"nh-kind\" content=\"임시\"></head></html>").unwrap();
        std::fs::write(month.join("조사.html"), "<html><head><title>조사</title><meta name=\"nh-kind\" content=\"보관\"></head></html>").unwrap();
        std::fs::write(month.join("옛것.html"), "<html><head><title>옛것</title></head></html>").unwrap();
        std::fs::write(month.join("글.md"), "---\n제목: 글\n성격: 확인용\n---\n# 글\n").unwrap();
        std::fs::write(month.join("참고.md"), "---\n제목: 참고\n성격: 참고용\n---\n# 참고\n").unwrap();
        std::fs::write(month.join("양식.html"), "<html><head><meta name=\"nh-kind\" content=\"임시 또는 보관\"></head></html>").unwrap();
        let temps = || -> Vec<String> {
            let mut files: Vec<String> = list(&dir).into_iter().filter(|r| r.temp).map(|r| r.file).collect();
            files.sort();
            files
        };
        assert_eq!(temps(), vec!["2026-12/글.md".to_owned(), "2026-12/시안/index.html".to_owned()], "임시라고 적은 것만 임시다(옛 말 확인용도)");
        // 화면에서 바꾼 것이 파일에 적힌 것보다 먼저다.
        set_temp(&dir, &["2026-12/옛것.html".to_owned()], true).unwrap();
        set_temp(&dir, &["2026-12/글.md".to_owned()], false).unwrap();
        assert_eq!(temps(), vec!["2026-12/시안/index.html".to_owned(), "2026-12/옛것.html".to_owned()]);
        // 이어 쓰는 보고서로 바꾸면 보관이고, 다시 임시로 바꾸면 이어 쓰는 표시가 내려간다.
        set_living(&dir, &["2026-12/옛것.html".to_owned()], true).unwrap();
        assert!(list(&dir).iter().any(|r| r.file == "2026-12/옛것.html" && r.living && !r.temp));
        assert_eq!(tidy_decided(&dir, &["2026-12/옛것.html".to_owned()]), Vec::<String>::new());
        set_temp(&dir, &["2026-12/옛것.html".to_owned()], true).unwrap();
        assert!(list(&dir).iter().any(|r| r.file == "2026-12/옛것.html" && !r.living && r.temp));
        let all: Vec<String> = ["시안/index.html", "조사.html", "옛것.html", "글.md", "참고.md", "없음.md"].iter().map(|f| format!("2026-12/{f}")).collect();
        assert_eq!(tidy_decided(&dir, &all), vec!["2026-12/시안/index.html".to_owned(), "2026-12/옛것.html".to_owned()]);
        let mut left: Vec<String> = list(&dir).into_iter().map(|r| r.file).collect();
        left.sort();
        assert_eq!(left, vec!["2026-12/글.md".to_owned(), "2026-12/양식.html".to_owned(), "2026-12/조사.html".to_owned(), "2026-12/참고.md".to_owned()]);
        assert!(dir.join(TRASH_DIR).join("2026-12").join("시안").join("index.html").is_file());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 지운_리포트는_목록에서_빠지고_파일은_남는다() {
        let dir = std::env::temp_dir().join(format!("nh-report-trash-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("2026-11")).unwrap();
        std::fs::write(dir.join("2026-11").join("a.md"), "# 가\n").unwrap();
        std::fs::write(dir.join("2026-11").join("b.md"), "# 나\n").unwrap();
        let to = trash(&dir, "2026-11/a.md").unwrap();
        assert!(to.ends_with(Path::new(TRASH_DIR).join("2026-11").join("a.md")));
        let left: Vec<String> = list(&dir).into_iter().map(|r| r.file).collect();
        assert_eq!(left, vec!["2026-11/b.md".to_owned()]);
        // 같은 이름을 또 지우면 번호가 붙는다.
        std::fs::write(dir.join("2026-11").join("a.md"), "# 가2\n").unwrap();
        assert!(trash(&dir, "2026-11/a.md").unwrap().ends_with("a-2.md"));
        assert!(trash(&dir, "../x.md").is_err());
        assert!(trash(&dir, "2026-11/none.md").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 리포트를_찾고_머리말을_읽는다() {
        let dir = std::env::temp_dir().join(format!("nh-reports-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("2026-11")).unwrap();
        std::fs::write(dir.join("2026-11").join("20261118-1432_김하늘_비교.md"), TEMPLATE).unwrap();
        std::fs::write(dir.join("머리말없음.md"), "# 그냥 제목\n본문").unwrap();
        std::fs::write(dir.join("메모.txt"), "무시").unwrap();
        std::fs::create_dir_all(dir.join("_양식")).unwrap();
        std::fs::write(dir.join("_양식").join("x.md"), "무시").unwrap();

        let found = list(&dir);
        let mut titles: Vec<_> = found.iter().map(|r| (r.file.as_str(), r.title.as_str(), r.author.as_deref())).collect();
        titles.sort();
        assert_eq!(
            titles,
            [
                ("2026-11/20261118-1432_김하늘_비교.md", "모델 A 대 B 응답 품질 비교", Some("김하늘")),
                ("머리말없음.md", "그냥 제목", None),
            ]
        );
        let first = found.iter().find(|r| r.author.is_some()).unwrap();
        assert_eq!(first.date.as_deref(), Some("2026-11-18 14:32"));

        assert!(read(&dir, "2026-11/20261118-1432_김하늘_비교.md").unwrap().contains("## 결론"));
        for bad in ["../x.md", "2026-11/../../x.md", "C:/x.md", "메모.txt", ""] {
            assert!(read(&dir, bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 결론과_정할_것을_목록에_싣는다() {
        let dir = std::env::temp_dir().join(format!("nh-report-glance-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("2026-12")).unwrap();
        std::fs::write(
            dir.join("2026-12").join("a.md"),
            "---\n제목: 가\n상태: 완료\n---\n\n# 가\n\n## 결론\n\n- **B 가 더 낫다.** 응답이 `12%` 빠르다.\n- 그래서 B 를 권한다.\n\n## 범위\n없음\n\n## 청우가 정할 것\n\n1. B 로 바꿀까요? 추천: 바꾼다.\n2. 둘째\n",
        )
        .unwrap();
        std::fs::write(dir.join("2026-12").join("b.md"), "# 나\n\n```markdown\n## 결론\n코드 칸 안\n```\n\n## 결론\n됐다.\n\n## 정할 것\n없음\n").unwrap();
        std::fs::write(
            dir.join("2026-12").join("c.html"),
            "<html><head><title>다</title><style>h2{color:red}</style></head><body><h1>다</h1><h2 class=\"x\">1. 결론</h2><p>표로 보면 <b>A</b> 가 &amp; 낫다.</p><ul><li>둘째 줄</li></ul><h2>정할 것</h2><table><tr><th>질문</th><th>안</th><th>추천</th></tr><tr><td>A 로 갈까요?</td><td>간다</td></tr></table><h2>끝</h2></body></html>",
        )
        .unwrap();
        std::fs::write(
            dir.join("2026-12").join("d.html"),
            "<html><head><title>라</title><meta name=\"nh-summary\" content=\"머리에 적은 결론\"><meta name=\"nh-decide\" content=\"없음\"></head><body><h2>결론</h2><p>본문 결론</p></body></html>",
        )
        .unwrap();
        let reports = list(&dir);
        let by = |file: &str| reports.iter().find(|r| r.file == file).unwrap();
        let a = by("2026-12/a.md");
        assert_eq!(a.summary.as_deref(), Some("B 가 더 낫다. 응답이 12% 빠르다. 그래서 B 를 권한다."));
        assert_eq!(a.decide.as_deref(), Some("B 로 바꿀까요? 추천: 바꾼다."));
        let b = by("2026-12/b.md");
        assert_eq!((b.summary.as_deref(), b.decide.as_deref()), (Some("됐다."), None));
        let c = by("2026-12/c.html");
        assert_eq!((c.summary.as_deref(), c.decide.as_deref()), (Some("표로 보면 A 가 & 낫다. 둘째 줄"), Some("A 로 갈까요? 간다")));
        let d = by("2026-12/d.html");
        assert_eq!((d.summary.as_deref(), d.decide.as_deref()), (Some("머리에 적은 결론"), None));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 읽음과_정함을_적어_둔다() {
        let dir = std::env::temp_dir().join(format!("nh-report-seen-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("2026-12")).unwrap();
        std::fs::write(dir.join("2026-12").join("old.md"), "# 옛것\n\n## 정할 것\n고를까요?\n").unwrap();
        // 표시를 쓰기 시작하기 전의 리포트는 읽은 것·정한 것으로 친다.
        let first = list(&dir);
        assert!(first[0].read && first[0].decided, "{first:?}");
        // 그 뒤에 쓴 것은 안 읽은 것이다(시작 시각을 과거로 돌려 흉내 낸다).
        save_seen(&dir, &Seen { since_ms: 1, ..Seen::default() }).unwrap();
        let fresh = list(&dir);
        assert!(!fresh[0].read && !fresh[0].decided);
        let file = vec!["2026-12/old.md".to_owned()];
        mark(&dir, &file, Some(true), None).unwrap();
        let read = list(&dir);
        assert!(read[0].read && !read[0].decided);
        mark(&dir, &file, Some(false), Some(true)).unwrap();
        let back = list(&dir);
        assert!(!back[0].read && back[0].decided);
        assert!(mark(&dir, &["../x.md".to_owned()], Some(true), None).is_err());
        assert!(mark(&dir, &[], Some(true), None).is_err());
        // 없는 파일은 건너뛰고, 표시 파일은 목록에 나오지 않는다.
        mark(&dir, &["2026-12/none.md".to_owned()], Some(true), None).unwrap();
        assert_eq!(list(&dir).len(), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 쓴_세션의_서랍을_적어_두고_옮길_수_있다() {
        let dir = std::env::temp_dir().join(format!("nh-report-shelf-{}", std::process::id()));
        let month = dir.join("2026-12");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&month).unwrap();
        std::fs::write(month.join("20261207-1000_앱-심사-2_첫-글.md"), "---\n제목: 첫 글\n작성: 앱 심사 2\n---\n").unwrap();
        std::fs::write(month.join("20261207-1100_없어진-세션_둘째-글.md"), "본문\n").unwrap();
        let (first, second) = ("2026-12/20261207-1000_앱-심사-2_첫-글.md".to_owned(), "2026-12/20261207-1100_없어진-세션_둘째-글.md".to_owned());
        let shelf = Shelf {
            projects: vec![("app".to_owned(), "앱".to_owned()), ("web".to_owned(), "웹".to_owned())],
            writers: vec![("앱 심사 2".to_owned(), "app".to_owned())],
        };
        let by = |list: &[ReportInfo], file: &str| list.iter().find(|r| r.file == file).cloned().unwrap();

        // 쓴 세션이 있으면 그 서랍에 넣고, 주제는 세션 이름에서 끝 번호를 뗀 것이다. 쓴 세션이 없으면 프로젝트 없이 둔다.
        let found = list_with(&dir, &shelf);
        assert_eq!((by(&found, &first).project.as_deref(), by(&found, &first).topic.as_deref()), (Some("app"), Some("앱 심사")));
        assert_eq!((by(&found, &second).project, by(&found, &second).topic.as_deref()), (None, Some("없어진 세션")));

        // 세션이 없어져도 적어 둔 자리는 남는다.
        let later = list_with(&dir, &Shelf { writers: Vec::new(), ..shelf.clone() });
        assert_eq!(by(&later, &first).project.as_deref(), Some("app"));

        // 손으로 옮기고 주제 이름을 고친다.
        file(&dir, &shelf, std::slice::from_ref(&second), Some("web"), Some("  옛   글 ")).unwrap();
        file(&dir, &shelf, std::slice::from_ref(&first), None, Some("심사")).unwrap();
        let moved = list_with(&dir, &shelf);
        assert_eq!((by(&moved, &second).project.as_deref(), by(&moved, &second).topic.as_deref()), (Some("web"), Some("옛 글")));
        assert_eq!((by(&moved, &first).project.as_deref(), by(&moved, &first).topic.as_deref()), (Some("app"), Some("심사")));

        // 프로젝트에서 빼면 다시 쓴 세션을 찾아 넣지 않는다(손으로 정한 것이 이긴다).
        file(&dir, &shelf, std::slice::from_ref(&first), Some(""), Some("")).unwrap();
        let out = list_with(&dir, &shelf);
        assert_eq!((by(&out, &first).project, by(&out, &first).topic.as_deref()), (None, Some("앱 심사")));

        assert!(file(&dir, &shelf, std::slice::from_ref(&first), Some("nope"), None).is_err());
        assert!(file(&dir, &shelf, std::slice::from_ref(&first), None, None).is_err());
        assert!(file(&dir, &shelf, &["../x.md".to_owned()], Some("app"), None).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn 이어_쓰는_보고서를_가려_낸다() {
        let dir = std::env::temp_dir().join(format!("nh-report-living-{}", uuid::Uuid::new_v4()));
        let month = dir.join("2026-12");
        std::fs::create_dir_all(&month).unwrap();
        std::fs::write(month.join("20261210-0900_s1_진행-현황.md"), "---\n제목: 진행 현황\n종류: 이어 쓰기\n---\n\n# 진행 현황\n").unwrap();
        std::fs::write(month.join("20261210-0901_s1_조사-결과.md"), "---\n제목: 조사 결과\n---\n\n# 조사 결과\n").unwrap();
        std::fs::write(month.join("20261210-0902_s1_한-번.md"), "---\n제목: 한 번\n종류: 한 번\n---\n").unwrap();
        std::fs::write(
            month.join("20261210-0903_s1_현황판.html"),
            "<html><head><title>현황판</title><meta name=\"nh-kind\" content=\"living\"></head></html>",
        )
        .unwrap();
        std::fs::write(month.join("20261210-0904_s1_비교.html"), "<html><head><title>비교</title><meta name=\"nh-kind\" content=\"once\"></head></html>").unwrap();
        let living = |file: &str| list(&dir).iter().find(|r| r.file == file).unwrap_or_else(|| panic!("{file} 없음")).living;
        let (status, survey, once, board, compare) = (
            "2026-12/20261210-0900_s1_진행-현황.md",
            "2026-12/20261210-0901_s1_조사-결과.md",
            "2026-12/20261210-0902_s1_한-번.md",
            "2026-12/20261210-0903_s1_현황판.html",
            "2026-12/20261210-0904_s1_비교.html",
        );
        assert!(living(status), "머리말에 이어 쓴다고 적은 글 보고서");
        assert!(living(board), "메타에 이어 쓴다고 적은 HTML 보고서");
        assert!(!living(survey), "적지 않았으면 한 번 쓰는 보고서다");
        assert!(!living(once));
        assert!(!living(compare));

        // 사용자가 화면에서 바꾼 것이 파일에 적힌 것보다 먼저다.
        set_living(&dir, &[survey.to_owned()], true).unwrap();
        set_living(&dir, &[status.to_owned()], false).unwrap();
        assert!(living(survey), "화면에서 이어 쓰는 보고서로 바꿨다");
        assert!(!living(status), "화면에서 한 번 쓰는 보고서로 바꿨다");
        assert!(living(board), "안 건드린 것은 그대로다");
        // 파일이 고쳐지거나 읽음 표시를 적어도 사용자가 정한 성격은 남는다.
        std::fs::write(month.join("20261210-0901_s1_조사-결과.md"), "---\n제목: 조사 결과\n---\n\n# 조사 결과\n\n더 씀\n").unwrap();
        mark(&dir, &[survey.to_owned()], Some(true), None).unwrap();
        assert!(living(survey));
        assert!(set_living(&dir, &["../x.md".to_owned()], true).is_err());
        assert!(set_living(&dir, &[], true).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 매뉴얼에_폴더와_양식이_들어간다() {
        let text = manual(Path::new("D:\\workspace_idle\\reports"));
        assert!(text.contains("`D:/workspace_idle/reports/<연-월>/`"));
        assert!(text.contains("## 확인 못 한 것 · 추정"));
        assert!(text.starts_with("---\nname: 보고서 쓰기\n"));
        assert!(text.contains("\n## 절차\n\n1. 결과물 하나 고르기"));
        // 글 양식이 통째로 들어가고, 채우는 자리 표시는 남지 않는다.
        assert!(text.contains(&format!("```markdown\n{TEMPLATE}```")));
        assert!(!text.contains("{dir}") && !text.contains("{template}"));
        assert!(HTML_TEMPLATE.contains("<meta name=\"nh-summary\"") && HTML_TEMPLATE.contains("<summary>더 보기</summary>"));
    }
}
