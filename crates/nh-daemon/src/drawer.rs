//! 서랍: 주제마다 오래 남는 작업 폴더.
//!
//! Claude Code 의 자동 메모리는 작업 폴더에 붙는다. 세션이 작업 폴더를 쥐고 있으면 세션을 지울 때
//! 그 기억도 갈 곳을 잃는다. 그래서 주제(서랍)가 작업 폴더를 쥐고, 세션은 서랍에 붙어 일하게 한다.
//! 분류기는 새 세션을 만들 때 맞는 서랍을 고르고, 그 서랍 폴더에서 세션을 띄운다.
//! 세션을 지웠다가 몇 달 뒤 같은 주제를 꺼내도 같은 서랍에서 떠서 같은 기억을 읽는다.
//!
//! 서랍 위에 「공용 층」 을 둘 수 있다. 여러 서랍이 같이 알아야 할 기억을 담는 폴더로,
//! 서랍들의 위 폴더 `CLAUDE.md` 가 그 목차를 불러 읽게 한다(고담비는 화면에 보여 주기만 한다).
//!
//! 목록은 `<데이터 폴더>/drawers.toml` 에 둔다.

use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FILE: &str = "drawers.toml";
/// 새 서랍 폴더를 만드는 곳: `<세션 작업 폴더>/topics/<열쇠>`.
const NEW_DIR: &str = "topics";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Drawer {
    /// 영문 소문자·숫자·`-`. 폴더 이름과 분류기 답에 쓴다.
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub cwd: PathBuf,
}

/// 여러 서랍이 같이 읽는 기억 폴더.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Layer {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// 기억 파일과 목차 `MEMORY.md` 가 있는 폴더.
    pub dir: PathBuf,
    /// 작업 폴더가 이 폴더들 아래(같은 폴더 포함)인 세션이 이 층을 읽는다. 데몬이 목차를 세션 지침에 붙인다.
    #[serde(default)]
    pub roots: Vec<PathBuf>,
}

impl Layer {
    pub fn covers(&self, cwd: &Path) -> bool {
        self.roots.iter().any(|root| cwd.starts_with(root))
    }
}

/// 작업 폴더 `cwd` 의 세션이 읽을 공용 층 안내: 목차를 그대로 붙이고, 공용 기억을 쓰는 법을 적는다.
/// (Claude Code 는 위 폴더 CLAUDE.md 의 `@` 불러오기를 하위 폴더 세션에서 펼치지 않아서, 데몬이 직접 붙인다.)
pub fn layer_rules(data_dir: &Path, cwd: &Path) -> String {
    let mut text = String::new();
    for layer in load(data_dir).layers.iter().filter(|l| l.covers(cwd)) {
        let dir = layer.dir.display().to_string().replace('\\', "/");
        let index = std::fs::read_to_string(layer.dir.join("MEMORY.md")).unwrap_or_default();
        let index = clip_index(&index, INDEX_MAX_CHARS, &dir);
        text.push_str(&format!(
            "\n## 공용 기억: {name}\n\n\
             {desc}여러 서랍(주제 폴더)이 같이 읽는 기억이다. 아래는 목차이고, 파일은 `{dir}/` 에 있다. 필요한 항목은 그 파일을 읽는다.\n\
             이 층을 읽는 다른 세션도 알아야 할 사실을 새로 알게 되면, 자동 메모리 말고 여기에 같은 형식(머리말 + 사람용 요약 + 본문)으로 쓰고 \
             `{dir}/MEMORY.md` 에 한 줄을 더한다. 이 주제에서만 쓰는 것은 평소대로 자동 메모리에 쓴다.\n\n{index}\n",
            name = layer.name,
            desc = if layer.description.is_empty() { String::new() } else { format!("{}. ", layer.description.trim_end_matches('.')) },
            index = if index.trim().is_empty() { "- (아직 없다)\n".to_owned() } else { index },
        ));
    }
    text
}

/// 세션이 자기 주제 말고 같이 읽는 주제들의 안내: 주제마다 기억 목차를 붙인다. 그 주제에 속하는 사실은 거기에 저장할 수 있다.
/// 자기 주제이거나 목록에 없는 열쇠는 건너뛴다.
pub fn also_read_rules(data_dir: &Path, cwd: &Path, keys: &[String]) -> String {
    let all = load(data_dir);
    let root = crate::memory::gathered_root(data_dir);
    let mut text = String::new();
    for drawer in all.drawers.iter().filter(|d| keys.contains(&d.key) && !same_dir(&d.cwd, cwd)) {
        let dir = root.join(&drawer.key).display().to_string().replace('\\', "/");
        let index = std::fs::read_to_string(root.join(&drawer.key).join("MEMORY.md")).unwrap_or_default();
        let index = clip_index(&index, ALSO_READ_MAX_CHARS, &dir);
        text.push_str(&format!(
            "\n## 같이 읽는 주제: {name}\n\n\
             이 세션이 자기 주제와 함께 읽는 다른 주제의 기억이다. 아래는 목차이고, 파일은 `{dir}/` 에 있다. 필요한 항목은 그 파일을 읽는다.\n\
             공통 기억 명령에서는 `drawer:{key}` 범위다. 대화 중에 이 주제에 속하는 사실을 새로 알게 되면 자동 메모리 말고 \
             공통 기억 명령으로 이 범위에 저장한다(목차와 겹치는지 먼저 본다). 이 세션이 하는 일에 대한 것은 평소대로 자기 주제에 쓴다.\n\n{index}\n",
            name = drawer.name,
            key = drawer.key,
            index = if index.trim().is_empty() { "- (아직 없다)\n".to_owned() } else { index },
        ));
    }
    text
}

/// 같이 읽는 주제 하나의 목차 최대 글자 수. 여러 주제를 붙일 수 있어 공용 층보다 작게 둔다.
const ALSO_READ_MAX_CHARS: usize = 8_000;

/// 세션 지침에 붙이는 공용 목차의 최대 글자 수. 목차는 모든 세션 지침에 들어가니 한도는 두되,
/// 예전 6000자는 실제 목차(약 6800자)보다 작아 뒷줄이 말없이 잘렸다.
const INDEX_MAX_CHARS: usize = 20_000;

/// 목차가 `max` 글자를 넘으면 줄 단위로 자르고, 잘렸다는 것과 원본 위치를 끝에 적는다.
fn clip_index(index: &str, max: usize, dir: &str) -> String {
    if index.chars().count() <= max {
        return index.to_owned();
    }
    let mut out = String::new();
    let mut used = 0;
    for line in index.split_inclusive('\n') {
        let n = line.chars().count();
        if used + n > max {
            break;
        }
        out.push_str(line);
        used += n;
    }
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(&format!("- (목차가 길어 여기서 잘랐다. 나머지 줄은 `{dir}/MEMORY.md` 를 읽는다.)\n"));
    out
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Drawers {
    #[serde(default, rename = "drawer")]
    pub drawers: Vec<Drawer>,
    #[serde(default, rename = "layer")]
    pub layers: Vec<Layer>,
}

/// 서랍 목록을 읽는다. 파일이 없으면 빈 목록, 깨졌으면 경고하고 빈 목록(분류는 서랍 없이도 돈다).
pub fn load(data_dir: &Path) -> Drawers {
    let path = data_dir.join(FILE);
    let Ok(text) = std::fs::read_to_string(&path) else { return Drawers::default() };
    match toml::from_str::<Drawers>(&text) {
        Ok(mut d) => {
            d.drawers.retain(|x| valid_key(&x.key) && !x.cwd.as_os_str().is_empty());
            d
        }
        Err(e) => {
            tracing::warn!("{} 를 읽지 못했어요: {e}", path.display());
            Drawers::default()
        }
    }
}

pub fn valid_key(key: &str) -> bool {
    (1..=32).contains(&key.len())
        && key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !key.starts_with('-')
}

/// 분류기가 댄 열쇠를 다듬는다: 소문자로, 쓸 수 없는 글자는 `-` 로, 앞뒤 `-` 는 뺀다.
pub fn clean_key(raw: &str) -> String {
    let mut key: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { '-' })
        .collect();
    while key.contains("--") {
        key = key.replace("--", "-");
    }
    let key = key.trim_matches('-');
    key.chars().take(32).collect::<String>().trim_end_matches('-').to_owned()
}

/// 열쇠로 서랍을 찾고, 없으면 `<base>/topics/<열쇠>` 에 새로 만들어 목록에 적는다. 폴더도 만든다.
/// 이미 있는 서랍이면 이름·설명은 건드리지 않는다.
pub fn ensure(data_dir: &Path, base: &Path, key: &str, name: &str, description: &str) -> Result<Drawer> {
    if !valid_key(key) {
        bail!("주제 키가 올바르지 않아요: `{key}`");
    }
    let mut all = load(data_dir);
    if let Some(found) = all.drawers.iter().find(|d| d.key == key) {
        std::fs::create_dir_all(&found.cwd).with_context(|| format!("{} 폴더를 만들 수 없어요", found.cwd.display()))?;
        return Ok(found.clone());
    }
    let drawer = Drawer {
        key: key.to_owned(),
        name: name.trim().to_owned(),
        description: description.trim().to_owned(),
        cwd: base.join(NEW_DIR).join(key),
    };
    std::fs::create_dir_all(&drawer.cwd).with_context(|| format!("{} 폴더를 만들 수 없어요", drawer.cwd.display()))?;
    all.drawers.push(drawer.clone());
    save(data_dir, &all)?;
    Ok(drawer)
}

fn save(data_dir: &Path, all: &Drawers) -> Result<()> {
    let path = data_dir.join(FILE);
    let text = format!(
        "# 주제 폴더: 주제마다 오래 남는 작업 폴더. 새 세션을 만들 때 여기서 자동으로 선택한다.\n\
         # [[layer]]는 여러 주제가 같이 읽는 기억 폴더(노트 화면에 보인다).\n\n{}",
        toml::to_string_pretty(all)?
    );
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).with_context(|| format!("{} 쓰기 실패", tmp.display()))?;
    std::fs::rename(&tmp, &path).with_context(|| format!("{} 쓰기 실패", path.display()))
}

/// 주제 하나를 목록에서 뺀다. 작업 폴더와 기억은 건드리지 않는다. 뺀 주제를 돌려준다.
pub fn remove(data_dir: &Path, key: &str) -> Result<Drawer> {
    let mut all = load(data_dir);
    let Some(at) = all.drawers.iter().position(|d| d.key == key) else { bail!("`{key}` 주제가 없어요") };
    let removed = all.drawers.remove(at);
    save(data_dir, &all)?;
    Ok(removed)
}

/// 뺐던 주제를 목록의 `at` 번째(넘치면 맨 끝)에 되돌린다. 같은 열쇠가 이미 있으면 아무것도 하지 않는다.
pub fn restore(data_dir: &Path, drawer: Drawer, at: usize) -> Result<()> {
    let mut all = load(data_dir);
    if all.drawers.iter().any(|d| d.key == drawer.key) {
        return Ok(());
    }
    let at = at.min(all.drawers.len());
    all.drawers.insert(at, drawer);
    save(data_dir, &all)
}

/// 작업 폴더가 같은지(끝의 `/` 는 무시). 윈도우에서는 `\\` 와 `/` 가 섞여 적혀도 같은 폴더로 본다.
pub fn same_dir(a: &Path, b: &Path) -> bool {
    let clean = |p: &Path| {
        let text = p.to_string_lossy();
        let text = if cfg!(windows) { text.replace('\\', "/") } else { text.into_owned() };
        text.trim_end_matches('/').to_owned()
    };
    clean(a) == clean(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 열쇠_다듬기() {
        assert_eq!(clean_key(" Dating Life "), "dating-life");
        assert_eq!(clean_key("연애"), "");
        assert_eq!(clean_key("--a__b--"), "a-b");
        assert!(valid_key("life-stocks") && !valid_key("") && !valid_key("A") && !valid_key("-a") && !valid_key("가"));
    }

    #[test]
    fn 없으면_만들고_있으면_그대로() {
        let root = std::env::temp_dir().join(format!("nh-drawer-test-{}", uuid::Uuid::new_v4()));
        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        assert!(load(&data).drawers.is_empty());
        let made = ensure(&data, &root.join("w"), "dating", "연애", "연애 이야기").unwrap();
        assert_eq!(made.cwd, root.join("w/topics/dating"));
        assert!(made.cwd.is_dir());
        let again = ensure(&data, &root.join("w"), "dating", "다른 이름", "").unwrap();
        assert_eq!(again.name, "연애", "있는 서랍은 이름을 바꾸지 않는다");
        assert_eq!(load(&data).drawers.len(), 1);
        assert!(ensure(&data, &root, "가나", "x", "").is_err());

        std::fs::write(
            data.join(FILE),
            "[[drawer]]\nkey = \"stocks\"\nname = \"주식\"\ncwd = \"/w/life/stocks\"\n\n[[layer]]\nkey = \"sudal\"\nname = \"수달짐 공용\"\ndir = \"/w/sudal/shared\"\n",
        )
        .unwrap();
        let all = load(&data);
        assert_eq!((all.drawers.len(), all.layers.len()), (1, 1));
        assert_eq!(all.drawers[0].description, "");
        assert!(all.layers[0].roots.is_empty());

        let shared = root.join("sudal/shared");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("MEMORY.md"), "- [push](push.md) — 시킬 때만\n").unwrap();
        std::fs::write(
            data.join(FILE),
            format!(
                "[[layer]]\nkey = \"sudal\"\nname = \"수달짐 공용\"\ndir = '{}'\nroots = ['{}', '{}']\n",
                shared.display(),
                root.join("sudal").display(),
                root.join("ops").display()
            ),
        )
        .unwrap();
        let rules = layer_rules(&data, &root.join("sudal/dev"));
        assert!(rules.contains("## 공용 기억: 수달짐 공용") && rules.contains("- [push](push.md)"), "{rules}");
        assert!(layer_rules(&data, &root.join("ops")).contains("[push]"));
        assert_eq!(layer_rules(&data, &root.join("life/dating")), "");
        assert_eq!(layer_rules(&data, &root.join("sudal-other")), "", "글자 앞머리가 아니라 폴더 단위로 본다");

        // 예전 6000자 한도보다 긴 목차도 끝줄까지 붙는다.
        let long: String = (0..200).map(|i| format!("- [기억 {i}](m{i}.md) — 가나다라마바사아자차카타파하 가나다라마바사아자차\n")).collect();
        assert!(long.chars().count() > 6000);
        std::fs::write(shared.join("MEMORY.md"), &long).unwrap();
        let rules = layer_rules(&data, &root.join("sudal/dev"));
        assert!(rules.contains("(m199.md)") && !rules.contains("잘랐다"), "끝줄이 빠졌다");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn 끝의_빗금은_무시하고_윈도우에서는_섞인_구분자도_같게_본다() {
        assert!(same_dir(Path::new("/a/b/"), Path::new("/a/b")) && !same_dir(Path::new("/a/b"), Path::new("/a/c")));
        assert_eq!(same_dir(Path::new("C:\\a\\w/b"), Path::new("C:/a/w/b")), cfg!(windows));
    }

    #[test]
    fn 같이_읽는_주제는_목차를_붙이고_자기_주제와_없는_열쇠는_뺀다() {
        let root = std::env::temp_dir().join(format!("nh-also-read-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("memory/english")).unwrap();
        std::fs::write(root.join("memory/english/MEMORY.md"), "- [단어](word.md)\n").unwrap();
        let cwd = |k: &str| root.join("w").join(k).display().to_string().replace('\\', "/");
        std::fs::write(
            root.join(FILE),
            format!("[[drawer]]\nkey = \"english\"\nname = \"영어\"\ncwd = '{}'\n\n[[drawer]]\nkey = \"ops\"\nname = \"운영\"\ncwd = '{}'\n", cwd("english"), cwd("ops")),
        )
        .unwrap();
        let keys = vec!["english".to_owned(), "ops".to_owned(), "gone".to_owned()];
        let text = also_read_rules(&root, &root.join("w/ops"), &keys);
        assert!(text.contains("## 같이 읽는 주제: 영어") && text.contains("- [단어](word.md)") && text.contains("`drawer:english`"), "{text}");
        assert!(!text.contains("운영") && !text.contains("gone"), "{text}");
        assert!(also_read_rules(&root, &root.join("w/ops"), &[]).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn clip_index_cuts_on_line_and_says_where() {
        let index = "- [a](a.md) — 하나\n- [b](b.md) — 둘\n- [c](c.md) — 셋\n";
        assert_eq!(clip_index(index, 1000, "/m"), index, "한도 안이면 그대로");
        let cut = clip_index(index, 35, "/m");
        assert!(cut.starts_with("- [a](a.md) — 하나\n- [b](b.md) — 둘\n"), "{cut}");
        assert!(!cut.contains("[c]") && cut.contains("`/m/MEMORY.md`"), "{cut}");
    }
}
