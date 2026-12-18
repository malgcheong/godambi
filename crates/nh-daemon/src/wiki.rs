//! 프로젝트 위키: 주제마다 그 프로젝트를 남에게 설명하듯 적어 둔 글. `<데이터 폴더>/wiki/<주제 열쇠>/`.
//!
//! 사용자는 세션이 짠 코드를 직접 읽지 않는다. 그래서 「이게 무엇이고, 어떤 컴포넌트로 되어 있고,
//! 고치면 무엇을 다시 내보내야 하나」 를 세션이 글로 유지한다. 변경 기록이 아니라 지금의 설명이다.
//! 코드가 바뀌어 어떤 문장이 틀리게 되면 그 일을 한 세션이 그 문장을 고쳐 쓴다.
//!
//! 첫 장은 `index.md`, 컴포넌트마다 한 장(`<이름>.md`)을 더 둘 수 있다. 첫 장은 폴더 구조부터 설명하고, 모든 장이 같은 틀을 쓴다(`_틀.md`).
//! 데몬은 목록과 본문을 화면에 내주고, 그 주제의 세션 지침에 위키 자리와 고쳐 쓰는 규칙을 붙인다.
//! 이름이 `_` 로 시작하는 파일은 양식이라 목록에 넣지 않는다.
//! 장 옆에 같은 이름의 `.html` 을 두면 화면은 md 대신 그것을 보인다(다이어그램을 누를 수 있는 첫 장 같은 것).
//! md 는 세션이 읽는 원본으로 그대로 두고, 둘의 내용을 같게 유지한다.
//! 글에 넣는 그림은 같은 폴더에 두고 `![설명](파일.svg)` 로 잇는다(화면이 `/wiki-files/` 주소로 바꿔 받는다, web.rs).

use anyhow::{Context as _, Result, bail};
use nh_proto::{WikiInfo, WikiPage};
use std::path::{Path, PathBuf};

const DIR: &str = "wiki";
const INDEX: &str = "index";
const TEMPLATE_FILE: &str = "_틀.md";
/// 한 장의 최대 크기. 이보다 크면 위키가 아니라 문서다.
const MAX_BYTES: u64 = 512 * 1024;

const TEMPLATE: &str = "\
# <프로젝트 또는 컴포넌트 이름>

<!-- 이 프로젝트를 처음 보는 개발자에게 설명하듯 쓴다. 지금의 모습만 적고, 언제 무엇을 바꿨는지는 적지 않는다.
     용어는 개발자들이 보통 쓰는 것을 쓴다(억지로 풀어 쓰지 않는다). 본문에는 파일·함수 이름을 쓰지 않는다(「폴더 구조」 칸에만).
     코드에서 확인한 것만 쓴다. -->

## 1. 개요

이게 무엇인지 한두 줄.

## 2. 폴더 구조

첫 장은 저장소 최상위 폴더마다 한 줄, 컴포넌트 장은 그 컴포넌트 폴더 안의 하위 폴더·소스 파일을 역할별로 묶어 한 줄씩. 표로: 경로 | 내용 | 컴포넌트(또는 모듈). 빌드 산출물과 git 에 올라가지 않는 폴더도 적는다. 파일 이름은 이 칸에만 쓴다.

## 3. 구성 요소

컴포넌트 5~7개 안쪽. 표로: 컴포넌트 | 역할 | 실행 위치. 한 장을 따로 둔 컴포넌트는 이름에 `[이름](파일.md)` 로 잇는다.

## 4. 요청 흐름

대표 동작 하나가 컴포넌트들을 어떻게 지나가는지 5~7단계 번호 목록으로.

## 5. 빌드·배포

무엇을 고치면 어디에 무엇을 다시 빌드·배포해야 하는지 표로.

## 6. 설계 결정

큰 결정 서너 개. **결정** 한 줄과 그 근거 한두 줄.

## 7. 주의사항

모르면 사고가 나는 것 서너 개.

## 8. 용어

이 프로젝트에서만 쓰는 용어. 한 줄씩.
";

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join(DIR)
}

/// 위키 폴더와 양식을 만든다. 양식은 없을 때만 쓴다(사용자가 고친 것을 덮지 않는다).
pub fn ensure(data_dir: &Path) -> std::io::Result<()> {
    let dir = dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let template = dir.join(TEMPLATE_FILE);
    if !template.exists() {
        std::fs::write(template, TEMPLATE)?;
    }
    Ok(())
}

/// 위키가 있는 주제들. 주제 목록(`drawers.toml`)의 차례를 따른다.
pub fn list(data_dir: &Path) -> Vec<WikiInfo> {
    crate::drawer::load(data_dir)
        .drawers
        .into_iter()
        .filter_map(|drawer| {
            let folder = dir(data_dir).join(&drawer.key);
            let pages = pages(&folder);
            (!pages.is_empty()).then(|| WikiInfo {
                drawer: drawer.key,
                name: drawer.name,
                dir: folder.display().to_string().replace('\\', "/"),
                pages,
            })
        })
        .collect()
}

/// 한 주제의 장들. 첫 장이 없으면 위키가 없는 것으로 본다.
fn pages(folder: &Path) -> Vec<WikiPage> {
    let Ok(index) = std::fs::read_to_string(folder.join(format!("{INDEX}.md"))) else { return Vec::new() };
    let mut files: Vec<String> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".md")?;
            (valid_file(stem) && stem != INDEX).then(|| stem.to_owned())
        })
        .collect();
    // 첫 장이 가리킨 차례대로, 가리키지 않은 장은 이름순으로 뒤에.
    let at = |file: &str| index.find(&format!("]({file}.md)")).unwrap_or(usize::MAX);
    files.sort_by(|a, b| at(a).cmp(&at(b)).then_with(|| a.cmp(b)));
    std::iter::once(INDEX.to_owned())
        .chain(files)
        .map(|file| {
            let path = folder.join(format!("{file}.md"));
            let text = if file == INDEX { index.clone() } else { std::fs::read_to_string(&path).unwrap_or_default() };
            let html = folder.join(format!("{file}.html"));
            let has_html = html.is_file();
            // HTML 판만 고쳐도 화면이 새로 받게, 둘 중 늦은 시각을 쓴다.
            let modified_ms = modified_ms(&path).max(if has_html { modified_ms(&html) } else { 0 });
            WikiPage { title: title_of(&text).unwrap_or_else(|| file.clone()), modified_ms, html: has_html, file }
        })
        .collect()
}

fn title_of(text: &str) -> Option<String> {
    text.lines().find_map(|line| line.strip_prefix("# ")).map(|t| t.trim().to_owned()).filter(|t| !t.is_empty())
}

fn modified_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64)
}

/// 장 이름으로 쓸 수 있나: 폴더를 벗어나지 못하게 글자·숫자·`-`·`_` 만, 양식(`_` 로 시작)은 아님.
fn valid_file(file: &str) -> bool {
    (1..=64).contains(&file.chars().count())
        && !file.starts_with('_')
        && file.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
}

pub fn read(data_dir: &Path, drawer: &str, file: &str) -> Result<String> {
    if !crate::drawer::valid_key(drawer) || !valid_file(file) {
        bail!("그런 위키가 없어요");
    }
    let path = dir(data_dir).join(drawer).join(format!("{file}.md"));
    let size = std::fs::metadata(&path).with_context(|| "그런 위키가 없어요".to_owned())?.len();
    if size > MAX_BYTES {
        bail!("위키 한 장이 너무 커요");
    }
    std::fs::read_to_string(&path).with_context(|| format!("{} 를 읽지 못했어요", path.display()))
}

/// 작업 폴더 `cwd` 의 세션에게 붙이는 위키 안내. 그 폴더가 어느 주제에도 속하지 않으면 붙이지 않는다.
/// 위키가 있으면 읽고 고쳐 쓰는 규칙을, 없으면 만들라고 할 때 어디에 어떻게 쓰는지만 적는다.
pub fn rules(data_dir: &Path, cwd: &Path) -> String {
    let drawers = crate::drawer::load(data_dir).drawers;
    // 주제 폴더 아래(worktree 등)에서 뜬 세션도 그 주제로 본다. 겹치면 더 깊은 폴더가 이긴다.
    let Some(drawer) = drawers.iter().filter(|d| cwd.starts_with(&d.cwd)).max_by_key(|d| d.cwd.components().count()) else {
        return String::new();
    };
    let root = dir(data_dir).display().to_string().replace('\\', "/");
    let folder = format!("{root}/{}", drawer.key);
    let pages = pages(&dir(data_dir).join(&drawer.key));
    if pages.is_empty() {
        return format!(
            "\n## 프로젝트 위키\n\n\
             이 주제에는 아직 위키가 없다. 사용자가 위키를 만들라고 하면 `{root}/{TEMPLATE_FILE}` 틀대로 `{folder}/index.md` 에 쓴다 \
             (컴포넌트마다 한 장을 더 쓸 때는 같은 폴더에 `<영문 이름>.md`). 시키지 않으면 만들지 않는다.\n"
        );
    }
    let mut text = format!(
        "\n## 프로젝트 위키\n\n\
         이 주제의 프로젝트를 처음 보는 개발자에게 설명하듯 적어 둔 글이다. 사용자는 코드를 직접 읽지 않고 이 글로 프로젝트를 이해한다. \
         파일은 `{folder}/` 에 있다.\n\n"
    );
    for page in &pages {
        let html = if page.html { format!(" (화면용 HTML 판 `{}.html`)", page.file) } else { String::new() };
        text.push_str(&format!("- {}: `{}.md`{html}\n", page.title, page.file));
    }
    text.push_str(&format!(
        "\n- 프로젝트의 구조·배포 방법을 알아야 하면 코드를 뒤지기 전에 첫 장(`index.md`)부터 읽는다.\n\
         - 일을 끝냈을 때 위키의 문장이 틀리게 됐으면(컴포넌트가 생기거나 없어졌다, 요청 흐름·빌드와 배포 방법·주의사항·용어가 바뀌었다) \
         그 문장을 고쳐 쓰고 답의 「근거」 에 고쳤다고 적는다. 화면 모양이나 버그를 고친 것처럼 설명이 그대로 맞는 일에는 손대지 않는다.\n\
         - 위키는 지금의 설명이다. 언제 무엇을 바꿨는지는 덧붙이지 않는다. 파일·함수 이름은 「폴더 구조」 칸에만 쓰고, 코드에서 확인한 것만 짧게 쓴다. 폴더나 소스 파일이 생기거나 없어졌으면 그 장의 「폴더 구조」 표를 고친다. 용어는 개발자들이 보통 쓰는 것을 쓴다(WebView, 런처, 프로토콜, 릴리스처럼. 억지로 풀어 쓰거나 순우리말로 바꾸지 않는다).\n\
         - 글 속 그림(`![..](architecture.svg)` 같은 것)은 같은 폴더의 파일이다. 컴포넌트나 그 사이의 연결이 바뀌어 그림이 틀리게 됐으면 \
         archify 스킬로 다시 그려 같은 이름으로 바꿔 놓는다(그림의 원본 `*.archify.json` 이 있으면 그것을 고쳐 쓴다). 스킬이 없으면 답에 그림이 낡았다고 적는다.\n\
         - 장 옆에 같은 이름의 `.html` 이 있으면 화면은 md 대신 그 HTML 판을 보인다. 읽을 때는 md 를 읽고, md 의 문장을 고쳤으면 HTML 판의 같은 문장도 고친다 \
         (HTML 안의 글과 `NODES`·`STEPS`·`DEPLOY` 같은 데이터만 고치고 모양은 그대로 둔다). 새 HTML 판은 사용자가 시킬 때만 만든다.\n\
         - 틀은 `{root}/{TEMPLATE_FILE}` 이다. 새 컴포넌트가 생기면 같은 틀로 한 장을 더 쓰고 첫 장의 「구성 요소」 표에서 `[이름](파일.md)` 로 잇는다.\n"
    ));
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data_with_drawer(cwd: &Path) -> PathBuf {
        let data = std::env::temp_dir().join(format!("nh-wiki-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(
            data.join(crate::drawer::FILE),
            format!("[[drawer]]\nkey = \"app\"\nname = \"앱 개발\"\ncwd = {:?}\n", cwd.display().to_string()),
        )
        .unwrap();
        ensure(&data).unwrap();
        data
    }

    #[test]
    fn 첫_장이_있어야_목록에_나오고_첫_장이_가리킨_차례를_따른다() {
        let cwd = std::env::temp_dir().join("nh-wiki-cwd");
        let data = data_with_drawer(&cwd);
        assert!(list(&data).is_empty(), "첫 장이 없으면 위키가 없는 것");

        let folder = dir(&data).join("app");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("alpha.md"), "# 알파\n").unwrap();
        assert!(list(&data).is_empty());

        std::fs::write(folder.join("index.md"), "# 앱\n\n| [화면](screen.md) | [데몬](daemon.md) |\n").unwrap();
        std::fs::write(folder.join("daemon.md"), "# 데몬\n").unwrap();
        std::fs::write(folder.join("screen.md"), "제목 없음\n").unwrap();
        std::fs::write(folder.join("_메모.md"), "# 양식\n").unwrap();
        let wikis = list(&data);
        assert_eq!(wikis.len(), 1);
        assert_eq!(wikis[0].name, "앱 개발");
        let files: Vec<_> = wikis[0].pages.iter().map(|p| (p.file.as_str(), p.title.as_str())).collect();
        assert_eq!(files, [("index", "앱"), ("screen", "screen"), ("daemon", "데몬"), ("alpha", "알파")]);
        assert!(wikis[0].pages.iter().all(|p| !p.html));
        std::fs::write(folder.join("index.html"), "<!doctype html>").unwrap();
        let pages = list(&data).remove(0).pages;
        assert!(pages[0].html && !pages[1].html, "같은 이름의 html 이 있는 장만");
        assert!(rules(&data, &cwd).contains("- 앱: `index.md` (화면용 HTML 판 `index.html`)"));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn 폴더_밖의_파일은_읽지_않는다() {
        let cwd = std::env::temp_dir().join("nh-wiki-cwd");
        let data = data_with_drawer(&cwd);
        let folder = dir(&data).join("app");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("index.md"), "# 앱\n").unwrap();
        assert_eq!(read(&data, "app", "index").unwrap(), "# 앱\n");
        assert!(read(&data, "app", "../app/index").is_err());
        assert!(read(&data, "../wiki/app", "index").is_err());
        assert!(read(&data, "app", "_틀").is_err());
        assert!(read(&data, "app", "없는장").is_err());
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn 주제_폴더_아래의_세션에만_안내를_붙인다() {
        let cwd = std::env::temp_dir().join("nh-wiki-cwd");
        let data = data_with_drawer(&cwd);
        assert_eq!(rules(&data, Path::new("/다른/폴더")), "");
        let none = rules(&data, &cwd.join("worktree"));
        assert!(none.contains("아직 위키가 없다") && none.contains("/wiki/app/index.md"));

        let folder = dir(&data).join("app");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("index.md"), "# 앱\n").unwrap();
        let text = rules(&data, &cwd);
        assert!(text.contains("- 앱: `index.md`") && text.contains("그 문장을 고쳐 쓰고"));
        std::fs::remove_dir_all(&data).unwrap();
    }
}
