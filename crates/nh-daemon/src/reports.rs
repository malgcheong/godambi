//! 리포트: 구성원이 쓴 보고서 파일. `<리포트 폴더>/<연-월>/<날짜-시각>_<작성자>_<제목>.md` 또는 `.html`.
//!
//! 마크다운은 맨 위 머리말(`---` 사이)에 제목, 작성, 날짜, 요청, 상태를 적는다(양식은 `TEMPLATE`).
//! HTML 은 `<title>` 과 `<meta name="nh-…">` 로 적는다. 그림·자료가 여럿이면 `<연-월>/<폴더>/index.html`.
//! 머리말이 없으면 파일 이름(`날짜-시각_작성자_제목`)에서 읽는다.
//! 화면은 목록을 받아 보여 주고, 고른 파일의 본문을 받아 그린다.

use anyhow::{Context as _, Result, bail};
use nh_proto::ReportInfo;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 목록에 담는 최대 개수(최근 것부터).
const MAX_REPORTS: usize = 500;
/// 화면으로 보내는 본문의 최대 크기.
const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// 리포트 양식. 「리포트 쓰기」 매뉴얼에 그대로 들어간다.
pub const TEMPLATE: &str = "---\n\
제목: 모델 A 대 B 응답 품질 비교\n\
작성: 김하늘\n\
날짜: 2026-11-18 14:32\n\
요청: 일반 대화 모델을 A로 바꿨는데 B와 품질 비교해 줘\n\
상태: 완료\n\
---\n\
\n\
# 모델 A 대 B 응답 품질 비교\n\
\n\
## 결론\n\
세 줄 이내. 무엇이 어떻다, 그래서 무엇을 권한다.\n\
\n\
## 범위\n\
무엇을 봤고, 무엇은 보지 않았는지.\n\
\n\
## 확인한 것\n\
수치, 표, 근거(파일 경로, 돌린 명령, 조회 결과)를 붙인다.\n\
\n\
## 확인 못 한 것 · 추정\n\
추정은 추정이라고 적는다.\n\
\n\
## 정할 것\n\
선택지마다 장단점, 그리고 추천 하나.\n\
\n\
## 다음 할 일\n\
\n\
## 부록\n\
원자료 경로, 명령, 긴 표.\n";

/// 「리포트 쓰기」 매뉴얼의 본문. `{dir}` 자리에 리포트 폴더가 들어간다.
pub fn manual(dir: &Path) -> String {
    let dir = dir.display().to_string().replace('\\', "/");
    format!(
        "---\n\
name: 리포트 쓰기\n\
description: 리포트·보고서·정리 문서를 써 달라고 했을 때 쓰는 폴더와 양식\n\
---\n\
\n\
# 리포트 쓰기\n\
\n\
## 언제 쓰나\n\
\n\
- 사용자가 \"리포트\", \"보고서\", \"정리해서 남겨\" 처럼 파일로 남는 결과를 원할 때\n\
- 조사·비교·검수처럼 결과가 길어서 대화 답 하나로 끝내기 어려울 때\n\
\n\
## 어디에\n\
\n\
- 폴더: `{dir}/<연-월>/` (예: `{dir}/2026-11/`). 없으면 만든다.\n\
- 파일 이름: `<YYYYMMDD-HHMM>_<작성자 이름>_<제목>.md`. 제목의 빈칸은 `-` 로 바꾸고, 파일 이름에 못 쓰는 글자(`\\ / : * ? \" < > |`)는 뺀다.\n\
  예: `20261118-1432_김하늘_모델-A-대-B-응답-품질-비교.md`\n\
- 다른 폴더에 리포트를 쓰지 않는다. 원자료(로그, 캡처, 스크립트)는 원래 쓰던 곳에 두고 부록에 경로만 적는다.\n\
\n\
## 양식\n\
\n\
머리말과 일곱 칸을 이 순서 그대로 쓴다. 쓸 것이 없는 칸은 \"없음\" 이라고 적는다.\n\
`상태` 는 `완료`, `일부`, `막힘` 가운데 하나다. `요청` 은 받은 요청을 한 줄로 그대로 옮긴다.\n\
\n\
```markdown\n{TEMPLATE}```\n\
\n\
## 쓰는 법\n\
\n\
- 결론부터. 결론은 세 줄을 넘기지 않는다.\n\
- 확인한 것과 추정을 섞지 않는다. 확인한 것에는 근거(파일과 줄, 명령과 결과, 조회 건수)를 붙인다.\n\
- 정할 것이 있으면 선택지마다 장단점을 적고 추천 하나를 고른다.\n\
- 다 쓴 뒤 대화 답에는 결론 세 줄과 파일 경로만 적는다.\n"
    )
}

/// 리포트 폴더가 없으면 만든다.
pub fn ensure(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)
}

/// 리포트 목록(최근에 고친 것부터). 하위 폴더도 두 단계까지 본다.
pub fn list(dir: &Path) -> Vec<ReportInfo> {
    let mut found = Vec::new();
    collect(dir, dir, 0, &mut found);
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
        out.push(ReportInfo {
            title: field("제목").or(heading).or_else(|| named.as_ref().map(|n| n.2.clone())).unwrap_or(stem),
            author: field("작성").or_else(|| named.as_ref().map(|n| n.1.clone())),
            date: field("날짜").or_else(|| named.as_ref().map(|n| n.0.clone())),
            request: field("요청"),
            status: field("상태"),
            modified_ms,
            size: meta.len(),
            file,
        });
    }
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
        (["nh-status", "nh-상태"], "상태"),
        (["nh-date", "nh-날짜"], "날짜"),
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
        bail!("리포트 파일 이름이 올바르지 않아요: `{file}`");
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
        bail!("리포트가 없어요: `{file}`");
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
                bail!("리포트 `{file}` 이 없어요");
            }
            // explorer 는 `/select,` 와 경로를 한 인자로 받는다.
            command.arg(format!("/select,{}", path.display()));
        }
        None => {
            command.arg(dir);
        }
    }
    // explorer 는 창을 띄운 뒤 곧 1 로 끝나기도 한다. 띄우는 데 성공했는지만 본다.
    command.spawn().context("탐색기를 띄우지 못했어요")?;
    Ok(())
}

/// 리포트 폴더 안의 파일 하나를 읽는다. 폴더 밖을 가리키면 거절한다.
pub fn read(dir: &Path, file: &str) -> Result<String> {
    let path = resolve(dir, file)?;
    let meta = std::fs::metadata(&path).with_context(|| format!("리포트 `{file}` 이 없어요"))?;
    if meta.len() > MAX_BYTES {
        bail!("리포트 `{file}` 이 너무 커요({} KB). 탐색기에서 열어 주세요", meta.len() / 1024);
    }
    let bytes = std::fs::read(&path).with_context(|| format!("리포트 `{file}` 을 읽지 못했어요"))?;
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
        std::fs::write(month.join("서비스-구조도").join("근거").join("a.html"), "<html></html>").unwrap();
        std::fs::write(month.join("20261119-1658_Claude_머리말-없음.md"), "본문만\n").unwrap();
        let reports = list(&dir);
        let by = |file: &str| reports.iter().find(|r| r.file == file).unwrap_or_else(|| panic!("{file} 없음: {reports:?}"));
        let html = by("2026-11/20261119-1700_s1_모델-비교.html");
        assert_eq!(html.title, "모델 비교 & 표");
        assert_eq!(html.request.as_deref(), Some("두 모델 비교"));
        assert_eq!(html.status.as_deref(), Some("완료"));
        assert_eq!(html.author.as_deref(), Some("s1"));
        assert_eq!(by("2026-11/서비스-구조도/index.html").title, "서비스-구조도");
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
        assert_eq!((first.status.as_deref(), first.date.as_deref()), (Some("완료"), Some("2026-11-18 14:32")));

        assert!(read(&dir, "2026-11/20261118-1432_김하늘_비교.md").unwrap().contains("## 결론"));
        for bad in ["../x.md", "2026-11/../../x.md", "C:/x.md", "메모.txt", ""] {
            assert!(read(&dir, bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 매뉴얼에_폴더와_양식이_들어간다() {
        let text = manual(Path::new("D:\\workspace_idle\\reports"));
        assert!(text.contains("`D:/workspace_idle/reports/<연-월>/`"));
        assert!(text.contains("## 확인 못 한 것 · 추정"));
        assert!(text.starts_with("---\nname: 리포트 쓰기\n"));
    }
}
