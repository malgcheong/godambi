//! 매뉴얼: 자주 하는 일의 정해진 절차. `<데이터 폴더>/manuals/<이름>.md`.
//!
//! 파일 맨 위의 머리말(`---` 사이)에 이름, 설명, 담당을 적는다. 프롬프트에는 목록만 넣고,
//! 본문은 그 일이 들어왔을 때 에이전트가 파일을 읽는다. 그래서 매뉴얼이 많아져도 평소 비용이 늘지 않는다.
//! 이름이 `_` 로 시작하는 파일은 양식이라 목록에 넣지 않는다.

use anyhow::{Context as _, Result, bail};
use nh_proto::{ManualEdit, ManualInfo};
use std::path::{Path, PathBuf};

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("manuals")
}

const TEMPLATE: &str = "---\n\
name: 매뉴얼 이름\n\
description: 언제 쓰는 매뉴얼인지 한 줄로\n\
owner: 맡을 구성원의 id (없으면 이 줄을 지운다)\n\
---\n\
\n\
# 매뉴얼 이름\n\
\n\
## 언제 쓰나\n\
\n\
어떤 요청이 들어왔을 때 이 매뉴얼을 따르는지 적는다.\n\
\n\
## 필요한 것\n\
\n\
시작하기 전에 받아야 하는 것(저장소, 문서 경로, 버전 등). 없으면 묻는다.\n\
\n\
## 범위 밖\n\
\n\
이 일에서 하지 않는 것.\n\
\n\
## 절차\n\
\n\
1. 조사: 무엇을 읽고 무엇을 재는지\n\
2. 실행: 무엇을 어떤 순서로 하는지\n\
3. 확인: 무엇을 돌려 보는지\n\
\n\
## 규칙과 금지\n\
\n\
- 반드시 지킬 것, 하면 안 되는 것\n\
\n\
## 멈출 지점\n\
\n\
어디까지 하고 멈추는지(예: 배포 직전까지).\n\
\n\
## 검증\n\
\n\
무엇으로 다 됐다고 판정하는지. 같은 확인을 하기 전과 한 뒤에 돌려 비교한다.\n\
\n\
## 산출물\n\
\n\
무엇을 어디에 남기는지(커밋, 보고서, 문서).\n";

const FIRST_MANUAL: &str = "---\n\
name: 새 매뉴얼 만들기\n\
description: 같은 종류의 일을 두 번째로 하게 됐을 때, 그 일을 매뉴얼로 남기는 절차\n\
---\n\
\n\
# 새 매뉴얼 만들기\n\
\n\
## 언제 쓰나\n\
\n\
- 사용자가 \"이거 매뉴얼로 만들어 둬\" 라고 했을 때\n\
- 같은 종류의 일을 두 번째로 맡았고, 사용자가 매뉴얼로 남기는 데 동의했을 때\n\
\n\
## 필요한 것\n\
\n\
- 방금 끝낸(또는 지난번에 한) 그 일의 실제 기록: 받은 지시, 한 순서, 막혔던 곳, 확인한 방법\n\
\n\
## 범위 밖\n\
\n\
- 한 번도 해 보지 않은 일의 매뉴얼을 상상으로 쓰지 않는다.\n\
\n\
## 절차\n\
\n\
1. 이 폴더의 `_template.md` 를 읽는다.\n\
2. 실제로 한 순서를 그대로 적는다. 잘됐던 길만이 아니라, 막혔던 곳과 그때 푼 방법을 \"규칙과 금지\" 에 적는다.\n\
3. 사람이 정해 준 것(범위, 멈출 지점, 손대면 안 되는 것)은 그 말 그대로 옮긴다.\n\
4. 비밀번호나 키 같은 값은 적지 않는다. 어디에 보관돼 있는지만 적는다.\n\
5. `<이름>.md` 로 이 폴더에 쓴다. 이름은 일의 내용이 드러나게 짓는다.\n\
6. 머리말의 `description` 은 \"언제 쓰는지\" 가 한 줄로 드러나게 쓴다. 이 한 줄만 보고 쓸지 말지를 정하게 된다.\n\
\n\
## 검증\n\
\n\
- 머리말에 `name` 과 `description` 이 있는가\n\
- 이 매뉴얼만 읽은 다른 사람이 같은 일을 할 수 있는가\n\
\n\
## 산출물\n\
\n\
- 새 매뉴얼 파일 하나. 만들었다고 사용자에게 알리고 경로를 말한다.\n";

/// 매뉴얼 폴더가 없으면 만들고 양식과 첫 매뉴얼을 넣어 둔다.
pub fn ensure(data_dir: &Path) -> std::io::Result<()> {
    let dir = dir(data_dir);
    if dir.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join("_template.md"), TEMPLATE)?;
    std::fs::write(dir.join("새-매뉴얼-만들기.md"), FIRST_MANUAL)
}

/// 「리포트 쓰기」 매뉴얼이 없으면 넣는다. 사람이 치운 적이 있으면(`_지운것` 에 있으면) 되살리지 않는다.
/// 폴더 경로가 바뀌었으면 매뉴얼의 경로도 새로 쓴다(사람이 고친 본문은 경로가 같으면 그대로 둔다).
pub fn ensure_report_manual(data_dir: &Path, reports_dir: &Path) -> std::io::Result<()> {
    let path = dir(data_dir).join("리포트-쓰기.md");
    let trashed = std::fs::read_dir(dir(data_dir).join("_지운것"))
        .map(|entries| entries.flatten().any(|e| e.file_name().to_string_lossy().starts_with("리포트-쓰기.")))
        .unwrap_or(false);
    if trashed {
        return Ok(());
    }
    let wanted = crate::reports::manual(reports_dir);
    let folder = reports_dir.display().to_string().replace('\\', "/");
    match std::fs::read_to_string(&path) {
        Ok(current) if current.contains(&folder) => Ok(()),
        _ => {
            std::fs::create_dir_all(dir(data_dir))?;
            std::fs::write(&path, wanted)
        }
    }
}

const PHOTO_MANUAL: &str = include_str!("../../../packaging/team/seed/manuals/화면-고친-일-보고.md");
const PHOTO_TOOLS: [(&str, &str); 2] = [
    ("shot.mjs", include_str!("../../../packaging/team/seed/manuals/_도구/사진-보고/shot.mjs")),
    ("전후-양식.html", include_str!("../../../packaging/team/seed/manuals/_도구/사진-보고/전후-양식.html")),
];

/// 「화면 고친 일 보고(사진 전·후)」 매뉴얼과 사진 도구가 없으면 넣는다.
/// 이름이 `화면-고친-일` 로 시작하는 매뉴얼이 이미 있으면(사람이 고쳐 쓴 것 포함) 그대로 두고,
/// 사람이 치운 적이 있으면(`_지운것` 에 있으면) 되살리지 않는다.
pub fn ensure_photo_manual(data_dir: &Path) -> std::io::Result<()> {
    const STEM: &str = "화면-고친-일";
    let dir = dir(data_dir);
    let has = |folder: &Path| {
        std::fs::read_dir(folder)
            .map(|entries| entries.flatten().any(|e| e.file_name().to_string_lossy().starts_with(STEM)))
            .unwrap_or(false)
    };
    if has(&dir.join("_지운것")) {
        return Ok(());
    }
    let tools = dir.join("_도구").join("사진-보고");
    std::fs::create_dir_all(&tools)?;
    for (name, body) in PHOTO_TOOLS {
        let path = tools.join(name);
        if !path.exists() {
            std::fs::write(path, body)?;
        }
    }
    if has(&dir) {
        return Ok(());
    }
    std::fs::write(dir.join("화면-고친-일-보고.md"), PHOTO_MANUAL)
}

/// 매뉴얼 목록(이름순). 머리말에 이름이 없으면 파일 이름을 쓴다.
pub fn list(data_dir: &Path) -> Vec<ManualInfo> {
    let Ok(entries) = std::fs::read_dir(dir(data_dir)) else { return Vec::new() };
    let mut manuals: Vec<ManualInfo> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let stem = path.file_stem()?.to_str()?.to_owned();
            if !path.is_file() {
                return None;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("md") || stem.starts_with('_') {
                return None;
            }
            let text = std::fs::read_to_string(&path).ok()?;
            let head = front_matter(&text);
            let field = |key: &str| {
                head.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).filter(|v| !v.is_empty())
            };
            Some(ManualInfo {
                name: field("name").unwrap_or(stem),
                description: field("description").unwrap_or_default(),
                owner: field("owner"),
                path: path.display().to_string(),
                file: path.file_stem()?.to_str()?.to_owned(),
            })
        })
        .collect();
    manuals.sort_by(|a, b| a.name.cmp(&b.name));
    manuals
}

/// 파일 이름으로 쓸 수 있는지 본다. 폴더 밖을 가리키지 못하게 한다.
fn check_file(file: &str) -> Result<()> {
    let bad = file.is_empty()
        || file.len() > 120
        || file.starts_with('.')
        || file.ends_with(['.', ' '])
        || file.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c));
    if bad {
        bail!("매뉴얼 파일 이름이 올바르지 않아요: `{file}`");
    }
    Ok(())
}

fn path_of(data_dir: &Path, file: &str) -> Result<PathBuf> {
    check_file(file)?;
    Ok(dir(data_dir).join(format!("{file}.md")))
}

/// 머리말을 뺀 본문.
fn body_of(text: &str) -> &str {
    let Some(rest) = text.strip_prefix("---") else { return text };
    match rest.find("\n---") {
        Some(end) => {
            let after = &rest[end + 4..];
            after.split_once('\n').map_or("", |(_, body)| body).trim_start_matches(['\r', '\n'])
        }
        None => text,
    }
}

/// 매뉴얼 한 편: (이름, 설명, 담당, 본문).
pub fn read(data_dir: &Path, file: &str) -> Result<(String, String, Option<String>, String)> {
    let path = path_of(data_dir, file)?;
    let text = std::fs::read_to_string(&path).with_context(|| format!("매뉴얼 `{file}` 을 읽지 못했어요"))?;
    let head = front_matter(&text);
    let field = |key: &str| head.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    Ok((
        field("name").unwrap_or_else(|| file.to_owned()),
        field("description").unwrap_or_default(),
        field("owner"),
        body_of(&text).to_owned(),
    ))
}

/// 머리말에 넣을 한 줄 값. 줄바꿈을 없앤다.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 매뉴얼을 만들거나 고치고, 파일 이름을 돌려준다.
pub fn save(data_dir: &Path, edit: &ManualEdit) -> Result<String> {
    let name = one_line(&edit.name);
    if name.is_empty() {
        bail!("매뉴얼 이름을 적어 주세요");
    }
    let file = match &edit.file {
        Some(file) => {
            if file.starts_with('_') {
                bail!("양식은 여기서 고칠 수 없어요");
            }
            if !path_of(data_dir, file)?.is_file() {
                bail!("매뉴얼 `{file}` 이 없어요");
            }
            file.clone()
        }
        None => {
            // 이름에서 파일 이름을 만든다: 빈칸은 `-` 로, 파일 이름에 못 쓰는 글자는 뺀다.
            let file: String = name
                .chars()
                .filter(|c| !c.is_control() && !"\\/:*?\"<>|".contains(*c))
                .map(|c| if c.is_whitespace() { '-' } else { c })
                .collect();
            let file = file.trim_matches(['.', '_', '-']).to_owned();
            if path_of(data_dir, &file)?.exists() {
                bail!("같은 이름의 매뉴얼이 이미 있어요: `{file}`");
            }
            file
        }
    };
    let mut text = format!("---\nname: {name}\ndescription: {}\n", one_line(&edit.description));
    if let Some(owner) = edit.owner.as_deref().map(str::trim).filter(|o| !o.is_empty()) {
        text.push_str(&format!("owner: {}\n", one_line(owner)));
    }
    text.push_str("---\n\n");
    text.push_str(edit.body.trim_start_matches(['\r', '\n']));
    if !text.ends_with('\n') {
        text.push('\n');
    }
    std::fs::create_dir_all(dir(data_dir))?;
    std::fs::write(path_of(data_dir, &file)?, text).with_context(|| format!("매뉴얼 `{file}` 을 쓰지 못했어요"))?;
    Ok(file)
}

/// 매뉴얼을 치운다. 지우지 않고 `_지운것` 폴더로 옮긴다(되살리려면 파일을 도로 옮기면 된다).
pub fn remove(data_dir: &Path, file: &str) -> Result<()> {
    if file.starts_with('_') {
        bail!("양식은 치울 수 없어요");
    }
    let path = path_of(data_dir, file)?;
    if !path.is_file() {
        bail!("매뉴얼 `{file}` 이 없어요");
    }
    let trash = dir(data_dir).join("_지운것");
    std::fs::create_dir_all(&trash)?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    std::fs::rename(&path, trash.join(format!("{file}.{stamp}.md"))).with_context(|| format!("매뉴얼 `{file}` 을 치우지 못했어요"))?;
    Ok(())
}

/// 파일 맨 위 `---` 사이의 `열쇠: 값` 줄들.
fn front_matter(text: &str) -> Vec<(String, String)> {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return Vec::new();
    }
    lines
        .take_while(|line| line.trim() != "---")
        .filter_map(|line| line.split_once(':'))
        .map(|(key, value)| (key.trim().to_owned(), value.trim().trim_matches('"').to_owned()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 처음에는_양식과_첫_매뉴얼이_생긴다() {
        let data = std::env::temp_dir().join(format!("nh-manuals-test-{}", uuid::Uuid::new_v4()));
        assert!(list(&data).is_empty());
        ensure(&data).unwrap();
        let manuals = list(&data);
        // 양식(_template)은 목록에 없다.
        assert_eq!(manuals.len(), 1);
        assert_eq!(manuals[0].name, "새 매뉴얼 만들기");
        assert!(manuals[0].description.contains("두 번째"));
        assert_eq!(manuals[0].owner, None);
        assert!(dir(&data).join("_template.md").is_file());

        // 사람이 지운 것을 되살리지 않는다.
        std::fs::remove_file(dir(&data).join("새-매뉴얼-만들기.md")).unwrap();
        ensure(&data).unwrap();
        assert!(list(&data).is_empty());

        std::fs::write(dir(&data).join("b.md"), "---\nname: 나\ndescription: \"설명\"\nowner: alice\n---\n본문").unwrap();
        std::fs::write(dir(&data).join("머리말-없음.md"), "그냥 글").unwrap();
        std::fs::write(dir(&data).join("메모.txt"), "---\nname: 무시\n---").unwrap();
        let manuals = list(&data);
        assert_eq!(
            manuals.iter().map(|m| (m.name.as_str(), m.description.as_str(), m.owner.as_deref())).collect::<Vec<_>>(),
            [("나", "설명", Some("alice")), ("머리말-없음", "", None)]
        );
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn 사진_보고_매뉴얼과_도구를_넣는다() {
        let data = std::env::temp_dir().join(format!("nh-manuals-test-{}", uuid::Uuid::new_v4()));
        ensure(&data).unwrap();
        ensure_photo_manual(&data).unwrap();
        let names: Vec<String> = list(&data).into_iter().map(|m| m.name).collect();
        assert!(names.iter().any(|n| n == "화면 고친 일 보고(사진 전·후)"), "{names:?}");
        let tools = dir(&data).join("_도구").join("사진-보고");
        assert!(tools.join("shot.mjs").is_file());
        assert!(tools.join("전후-양식.html").is_file());

        // 사람이 고쳐 쓴 매뉴얼과 도구는 덮어쓰지 않는다. 같은 일의 다른 이름 매뉴얼이 있으면 또 넣지 않는다.
        std::fs::rename(dir(&data).join("화면-고친-일-보고.md"), dir(&data).join("화면-고친-일-영상-보고.md")).unwrap();
        std::fs::write(tools.join("shot.mjs"), "내가 고침").unwrap();
        ensure_photo_manual(&data).unwrap();
        assert!(!dir(&data).join("화면-고친-일-보고.md").exists());
        assert_eq!(std::fs::read_to_string(tools.join("shot.mjs")).unwrap(), "내가 고침");

        // 치운 것은 되살리지 않는다.
        remove(&data, "화면-고친-일-영상-보고").unwrap();
        ensure_photo_manual(&data).unwrap();
        assert!(!list(&data).iter().any(|m| m.name.starts_with("화면 고친 일")));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn 매뉴얼을_만들고_고치고_치운다() {
        let data = std::env::temp_dir().join(format!("nh-manuals-test-{}", uuid::Uuid::new_v4()));
        ensure(&data).unwrap();
        let edit = ManualEdit {
            file: None,
            name: "버전 올리기: 프런트".into(),
            description: "의존성\n버전을 올릴 때".into(),
            owner: Some("bob".into()),
            body: "\n# 절차\n\n1. 한다".into(),
        };
        let file = save(&data, &edit).unwrap();
        assert_eq!(file, "버전-올리기-프런트");
        assert_eq!(
            read(&data, &file).unwrap(),
            ("버전 올리기: 프런트".into(), "의존성 버전을 올릴 때".into(), Some("bob".into()), "# 절차\n\n1. 한다\n".into())
        );
        // 같은 이름으로 새로 만들 수 없다. 고치면 파일 이름은 그대로다.
        assert!(save(&data, &edit).unwrap_err().to_string().contains("이미 있어요"));
        let fixed = ManualEdit { file: Some(file.clone()), name: "새 이름".into(), owner: None, ..edit.clone() };
        assert_eq!(save(&data, &fixed).unwrap(), file);
        let (name, _, owner, _) = read(&data, &file).unwrap();
        assert_eq!((name.as_str(), owner), ("새 이름", None));
        assert!(list(&data).iter().any(|m| m.file == file && m.name == "새 이름"));

        // 폴더 밖을 가리킬 수 없고, 양식은 읽을 수만 있다.
        assert!(read(&data, "../config").is_err());
        assert!(remove(&data, "..\\x").is_err());
        assert!(read(&data, "_template").unwrap().3.contains("## 절차"));
        assert!(remove(&data, "_template").is_err());
        assert!(save(&data, &ManualEdit { name: " ".into(), ..edit.clone() }).is_err());

        // 치운 것은 목록에서 빠지고 파일은 남는다.
        remove(&data, &file).unwrap();
        assert!(!list(&data).iter().any(|m| m.file == file));
        assert_eq!(std::fs::read_dir(dir(&data).join("_지운것")).unwrap().count(), 1);
        assert!(remove(&data, &file).is_err());
        std::fs::remove_dir_all(&data).unwrap();
    }
}
