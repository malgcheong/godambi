//! 기억: Claude Code 가 작업 폴더마다 쌓는 자동 메모리를 화면에서 보고 치우게 한다.
//!
//! Claude Code 는 기억을 `<Claude 설정 폴더>/projects/<작업 폴더 이름>/memory/` 에 둔다. 작업 폴더 이름은 경로의
//! 영문자·숫자가 아닌 글자를 모두 `-` 로 바꾼 것이다(`/Users/a/work_side` → `-Users-a-work-side`).
//! 데몬은 이것을 `<데이터 폴더>/memory/<서랍 열쇠 또는 작업 폴더 이름>/` 한곳으로 모으고(`gather`),
//! 세션을 띄울 때 그 폴더를 기억 폴더로 정해 준다(`autoMemoryDirectory`). 데이터 폴더만 챙기면 기억이 따라온다.
//! 목차 `MEMORY.md` 만 세션에 늘 들어가고, 나머지 파일은 세션이 필요할 때 읽는다.
//! 작업 폴더가 같은 구성원들은 같은 기억을 읽는다. 고담비는 기억을 쓰지 않는다. 보여 주고 치우기만 한다.

use anyhow::{Context as _, Result, bail};
use crate::drawer::Drawers;
use nh_proto::{Member, MemoryFolder, MemoryNote};

/// 기억을 읽는 구성원 하나: (id, 작업 폴더).
pub type Reader = (String, String);

/// 엔진 공통 기억을 사용하는 모든 구성원을 고른다.
pub fn readers(members: &[Member]) -> Vec<Reader> {
    members.iter().map(|m| (m.id.clone(), m.cwd.clone())).collect()
}
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 목차 파일 이름(확장자 없이).
pub const INDEX: &str = "MEMORY";
/// 화면으로 보내는 본문의 최대 크기.
const MAX_BYTES: u64 = 512 * 1024;

/// Claude Code 설정 폴더(`CLAUDE_CONFIG_DIR`, 없으면 `~/.claude`).
pub fn claude_home() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    // Windows 에는 보통 HOME 이 없다. 그때는 USERPROFILE 을 쓴다(tidy.rs 와 같은 순서).
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(|home| PathBuf::from(home).join(".claude"))
}

/// 작업 폴더 경로를 Claude Code 의 프로젝트 폴더 이름으로 바꾼다.
pub fn folder_key(cwd: &str) -> String {
    let cwd = cwd.trim_end_matches('/');
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// 데이터 폴더. 정해지면(데몬과 `memory` 명령이 시작할 때) 기억을 그 아래 `memory/` 에서 찾는다.
static DATA_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
/// 데이터 폴더 아래 기억을 모으는 폴더 이름.
const GATHERED: &str = "memory";

/// 기억을 데이터 폴더 아래에 모으기로 한다. 프로세스에서 한 번만 정한다.
pub fn set_root(data_dir: &Path) {
    let _ = DATA_DIR.set(data_dir.to_path_buf());
}

/// 데이터 폴더 `data_dir` 아래 주제별 기억 폴더가 모여 있는 곳. 주제의 기억 폴더는 그 아래 `<서랍 열쇠>` 다.
pub fn gathered_root(data_dir: &Path) -> PathBuf {
    data_dir.join(GATHERED)
}

/// 작업 폴더 열쇠 `key` 의 기억 폴더. 데이터 폴더가 정해졌으면 그 아래, 아니면 Claude Code 의 자리.
fn memory_dir(home: &Path, key: &str) -> PathBuf {
    match DATA_DIR.get() {
        Some(data) => gathered_dir(&data.join(GATHERED), &crate::drawer::load(data), key),
        None => claude_dir(home, key),
    }
}

/// Claude Code 가 스스로 정하는 기억 폴더.
fn claude_dir(home: &Path, key: &str) -> PathBuf {
    home.join("projects").join(key).join("memory")
}

/// 모아 둔 기억 폴더. 서랍의 작업 폴더면 서랍 열쇠가 이름이다(컴퓨터를 옮겨 경로가 바뀌어도 따라온다).
fn gathered_dir(root: &Path, drawers: &Drawers, key: &str) -> PathBuf {
    let name = drawers.drawers.iter().find(|d| folder_key(&d.cwd.display().to_string()) == key).map_or(key, |d| d.key.as_str());
    root.join(name)
}

/// 작업 폴더 `cwd` 의 기억 폴더.
pub fn dir_of(home: &Path, cwd: &str) -> PathBuf {
    memory_dir(home, &folder_key(cwd))
}

/// 작업 폴더 `cwd` 의 기억을 데이터 폴더 아래로 모으고 그 폴더를 돌려준다. 데이터 폴더가 정해지지 않았으면 `None`.
pub fn gather(home: &Path, cwd: &str) -> Option<PathBuf> {
    let data = DATA_DIR.get()?;
    gather_into(&data.join(GATHERED), &crate::drawer::load(data), home, cwd)
        .map_err(|e| tracing::warn!(cwd, "기억 폴더를 데이터 폴더로 모으지 못했어요: {e:#}"))
        .ok()
}

/// 모을 폴더가 아직 없으면 옛 자리(작업 폴더 이름으로 모아 둔 곳, Claude Code 의 자리)의 폴더를 옮겨 온다.
/// Claude Code 의 자리에는 새 폴더로 가는 바로가기를 남긴다(고담비 밖에서 띄운 Claude 가 목차를 읽는다).
fn gather_into(root: &Path, drawers: &Drawers, home: &Path, cwd: &str) -> Result<PathBuf> {
    let key = folder_key(cwd);
    let new = gathered_dir(root, drawers, &key);
    if !new.exists() {
        std::fs::create_dir_all(root)?;
        for old in [root.join(&key), claude_dir(home, &key)] {
            // 바로가기는 옮기지 않는다(이미 옮긴 흔적이다).
            if old == new || !std::fs::symlink_metadata(&old).is_ok_and(|m| m.is_dir()) {
                continue;
            }
            move_dir(&old, &new).with_context(|| format!("`{}` 폴더를 옮기지 못했어요", old.display()))?;
            #[cfg(unix)]
            if !old.exists() && old.starts_with(home) {
                let _ = std::os::unix::fs::symlink(&new, &old);
            }
            break;
        }
    }
    std::fs::create_dir_all(&new)?;
    Ok(new)
}

/// 폴더를 옮긴다. 다른 디스크라 이름 바꾸기가 안 되면 파일을 복사하고 옛 폴더는 그대로 둔다.
fn move_dir(from: &Path, to: &Path) -> Result<()> {
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)?.flatten() {
        let (path, target) = (entry.path(), to.join(entry.file_name()));
        if path.is_dir() {
            move_dir(&path, &target)?;
        } else {
            std::fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

/// 화면에 보이는 기억 폴더 하나(서랍, 서랍 밖 구성원의 작업 폴더, 공용 층).
struct Source {
    key: String,
    dir: PathBuf,
    cwd: String,
    name: String,
    description: String,
    members: Vec<String>,
    layer: bool,
}

/// 공용 층 폴더의 열쇠 앞머리. 작업 폴더 열쇠(`-Users-…`)와 겹치지 않게 한다.
const LAYER_PREFIX: &str = "layer:";

fn sources(home: &Path, readers: &[Reader], drawers: &Drawers) -> Vec<Source> {
    let mut out: Vec<Source> = drawers
        .layers
        .iter()
        .map(|l| Source {
            key: format!("{LAYER_PREFIX}{}", l.key),
            dir: l.dir.clone(),
            cwd: l.dir.display().to_string(),
            name: l.name.clone(),
            description: l.description.clone(),
            members: Vec::new(),
            layer: true,
        })
        .collect();
    // 서랍은 세션이 없어도 보인다(지운 세션의 기억이 남아 있는 곳).
    for d in &drawers.drawers {
        let cwd = d.cwd.display().to_string();
        let key = folder_key(&cwd);
        if out.iter().any(|s| s.key == key) {
            continue;
        }
        out.push(Source {
            dir: memory_dir(home, &key),
            key,
            cwd,
            name: d.name.clone(),
            description: d.description.clone(),
            members: Vec::new(),
            layer: false,
        });
    }
    for (id, cwd) in readers {
        // 공용 층은 뿌리 아래에서 일하는 세션이 같이 읽는다(데몬이 목차를 지침에 붙인다).
        for l in drawers.layers.iter().filter(|l| l.covers(Path::new(cwd))) {
            let key = format!("{LAYER_PREFIX}{}", l.key);
            if let Some(source) = out.iter_mut().find(|s| s.key == key) {
                source.members.push(id.clone());
            }
        }
        let key = folder_key(cwd);
        if let Some(source) = out.iter_mut().find(|s| s.key == key) {
            source.members.push(id.clone());
            continue;
        }
        out.push(Source {
            dir: memory_dir(home, &key),
            key,
            cwd: cwd.clone(),
            name: String::new(),
            description: String::new(),
            members: vec![id.clone()],
            layer: false,
        });
    }
    out
}

/// 기억 폴더들: 공용 층, 서랍(목록 순서), 서랍 밖 구성원의 작업 폴더(명부 순서). 같은 폴더는 한 번만.
pub fn list(home: &Path, readers: &[Reader], drawers: &Drawers) -> Vec<MemoryFolder> {
    sources(home, readers, drawers)
        .into_iter()
        .map(|s| MemoryFolder {
            notes: notes(&s.dir),
            key: s.key,
            cwd: s.cwd,
            members: s.members,
            name: s.name,
            description: s.description,
            layer: s.layer,
        })
        .collect()
}

/// 작업 폴더 `cwd` 의 목차에 적힌 기억 제목들(앞에서부터 `n` 개).
pub fn titles(home: &Path, cwd: &str, n: usize) -> Vec<String> {
    let index = std::fs::read_to_string(memory_dir(home, &folder_key(cwd)).join(format!("{INDEX}.md"))).unwrap_or_default();
    index
        .lines()
        .filter_map(|line| {
            let start = line.find('[')? + 1;
            let end = start + line[start..].find("](")?;
            Some(line[start..end].trim().to_owned()).filter(|t| !t.is_empty())
        })
        .take(n)
        .collect()
}

/// 목차가 이 기억을 가리키는지: `(파일.md)` 링크이거나, 기억끼리 쓰는 `[[파일]]`·`[[머리말 name]]` 연결.
/// (목차가 길어지면 줄을 짧게 하려고 `- [[이름]] — 설명` 으로 다는 서랍이 있다.)
fn in_index(index: &str, file: &str, slug: &str) -> bool {
    index.contains(&format!("({file}.md)"))
        || index.contains(&format!("[[{file}]]"))
        || (!slug.is_empty() && index.contains(&format!("[[{slug}]]")))
}

fn notes(dir: &Path) -> Vec<MemoryNote> {
    let index = std::fs::read_to_string(dir.join(format!("{INDEX}.md"))).unwrap_or_default();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    // (옛 기억 파일, 그것을 대신한 확정 기억 파일).
    let mut replaced: Vec<(String, String)> = Vec::new();
    let mut found: Vec<MemoryNote> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let file = path.file_name()?.to_str()?.strip_suffix(".md")?.to_owned();
            if file == INDEX || file.starts_with('.') || !path.is_file() {
                return None;
            }
            let text = read_head(&path, 64 * 1024);
            let head = front_matter(&text);
            let get = |key: &str| head.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
            let modified_ms = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as i64);
            let slug = get("name").unwrap_or_default();
            if let Some(old) = crate::shared_memory::confirmed_supersedes(&text) {
                replaced.push((old, file.clone()));
            }
            Some(MemoryNote {
                // 목차 줄의 제목(`- [제목](파일.md)`)이 사람이 읽기 좋다. 없으면 머리말의 name, 그것도 없으면 파일 이름.
                name: index_title(&index, &file).or_else(|| get("name")).unwrap_or_else(|| file.clone()),
                description: get("description").unwrap_or_default(),
                kind: get("type"),
                indexed: in_index(&index, &file, &slug),
                slug,
                links: links(&text),
                file,
                modified_ms,
                via: String::new(),
                replaced_by: String::new(),
            })
        })
        .collect();
    found.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.file.cmp(&b.file)));
    mark_via(&mut found);
    // 여러 기억이 같은 옛 기억을 대신했으면 파일 이름이 앞선 것을 적어 결과가 흔들리지 않게 한다.
    replaced.sort();
    for (old, new) in replaced {
        if let Some(n) = found.iter_mut().find(|n| n.file == old && n.replaced_by.is_empty()) {
            n.replaced_by = new;
        }
    }
    found
}

/// 목차에 없는 기억 중 목차에 있는 기억에서 `[[…]]` 연결을 따라(몇 번을 거쳐도) 닿는 것에,
/// 처음 거치는 목차 기억(허브)의 제목을 `via` 로 적는다. 세션은 허브를 열어 이 기억을 찾으므로,
/// 화면은 이것을 어디서도 닿지 않는 기억과 구별해 약하게 보인다.
fn mark_via(notes: &mut [MemoryNote]) {
    let mut by_name: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (i, n) in notes.iter().enumerate() {
        by_name.entry(n.file.clone()).or_insert(i);
        if !n.slug.is_empty() {
            by_name.entry(n.slug.clone()).or_insert(i);
        }
    }
    let mut hub: Vec<Option<usize>> = notes.iter().enumerate().map(|(i, n)| n.indexed.then_some(i)).collect();
    let mut queue: std::collections::VecDeque<usize> = (0..notes.len()).filter(|&i| notes[i].indexed).collect();
    while let Some(i) = queue.pop_front() {
        for name in &notes[i].links {
            let name = name.strip_suffix(".md").unwrap_or(name);
            if let Some(&j) = by_name.get(name) {
                if hub[j].is_none() {
                    hub[j] = hub[i];
                    queue.push_back(j);
                }
            }
        }
    }
    let titles: Vec<String> = notes.iter().map(|n| n.name.clone()).collect();
    for (n, h) in notes.iter_mut().zip(hub) {
        if let (false, Some(h)) = (n.indexed, h) {
            n.via = titles[h].clone();
        }
    }
}

/// 화면이 가리킨 폴더가 화면에 보이는 폴더(서랍·구성원 작업 폴더·공용 층)인지 확인하고, 파일 경로를 돌려준다.
fn path_of(home: &Path, readers: &[Reader], drawers: &Drawers, folder: &str, file: &str) -> Result<(PathBuf, PathBuf)> {
    let Some(source) = sources(home, readers, drawers).into_iter().find(|s| s.key == folder) else {
        bail!("세션이 읽지 않는 기억 폴더예요");
    };
    if file.is_empty() || file.starts_with('.') || file.contains(['/', '\\']) || file.contains("..") {
        bail!("기억 파일 이름이 올바르지 않아요");
    }
    let path = source.dir.join(format!("{file}.md"));
    if !path.is_file() {
        bail!("기억 `{file}` 파일이 없어요");
    }
    Ok((source.dir, path))
}

/// 기억 파일 하나의 내용.
pub fn read(home: &Path, readers: &[Reader], drawers: &Drawers, folder: &str, file: &str) -> Result<String> {
    let (_, path) = path_of(home, readers, drawers, folder, file)?;
    let size = std::fs::metadata(&path)?.len();
    if size > MAX_BYTES {
        bail!("기억 `{file}` 파일이 너무 커서 보여 줄 수 없어요({size} 바이트)");
    }
    std::fs::read_to_string(&path).with_context(|| format!("기억 `{file}` 파일을 읽지 못했어요"))
}

/// 기억 하나를 치운다. `<데이터 폴더>/memory-trash/<폴더>/<파일>.<초>.md` 로 옮기고, 목차에서 그 파일을 가리키는 줄을 뺀다.
/// 목차는 고치기 전 내용을 같은 곳에 `MEMORY.<초>.md` 로 남긴다.
pub fn remove(home: &Path, data_dir: &Path, readers: &[Reader], drawers: &Drawers, folder: &str, file: &str) -> Result<()> {
    if file == INDEX {
        bail!("목차는 삭제할 수 없어요");
    }
    let (dir, path) = path_of(home, readers, drawers, folder, file)?;
    let trash = data_dir.join("memory-trash").join(folder.replace(':', "-"));
    std::fs::create_dir_all(&trash)?;
    let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    std::fs::rename(&path, trash.join(format!("{file}.{stamp}.md"))).with_context(|| format!("기억 `{file}` 파일을 삭제하지 못했어요"))?;

    let index = dir.join(format!("{INDEX}.md"));
    if let Ok(text) = std::fs::read_to_string(&index) {
        let link = format!("({file}.md)");
        if text.contains(&link) {
            std::fs::write(trash.join(format!("{INDEX}.{stamp}.md")), &text)?;
            let mut kept: String = text.lines().filter(|line| !line.contains(&link)).collect::<Vec<_>>().join("\n");
            if text.ends_with('\n') {
                kept.push('\n');
            }
            std::fs::write(&index, kept).context("목차에서 줄을 빼지 못했어요")?;
        }
    }
    Ok(())
}

/// [`remove`] 로 치운 기억 하나를 되돌린다: 휴지통의 가장 늦은 `<파일>.<초>.md` 를 제자리로 옮기고,
/// 그때 남긴 목차 사본에서 그 파일을 가리키던 줄을 목차 끝에 다시 적는다.
pub fn restore(home: &Path, data_dir: &Path, readers: &[Reader], drawers: &Drawers, folder: &str, file: &str) -> Result<()> {
    let Some(source) = sources(home, readers, drawers).into_iter().find(|s| s.key == folder) else {
        bail!("세션이 읽지 않는 기억 폴더예요");
    };
    if file.is_empty() || file == INDEX || file.starts_with('.') || file.contains(['/', '\\']) || file.contains("..") {
        bail!("기억 파일 이름이 올바르지 않아요");
    }
    let to = source.dir.join(format!("{file}.md"));
    if to.exists() {
        bail!("같은 이름의 기억이 이미 있어요");
    }
    let trash = data_dir.join("memory-trash").join(folder.replace(':', "-"));
    let prefix = format!("{file}.");
    let stamp = std::fs::read_dir(&trash)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_prefix(&prefix)?.strip_suffix(".md")?.parse::<u64>().ok())
        .max()
        .with_context(|| format!("휴지통에 기억 `{file}` 이 없어요"))?;
    std::fs::rename(trash.join(format!("{file}.{stamp}.md")), &to).with_context(|| format!("기억 `{file}` 파일을 되돌리지 못했어요"))?;

    let link = format!("({file}.md)");
    let index = source.dir.join(format!("{INDEX}.md"));
    let now = std::fs::read_to_string(&index).unwrap_or_default();
    let old = std::fs::read_to_string(trash.join(format!("{INDEX}.{stamp}.md"))).unwrap_or_default();
    if let (false, Some(line)) = (now.contains(&link), old.lines().find(|l| l.contains(&link))) {
        let gap = if now.is_empty() || now.ends_with('\n') { "" } else { "\n" };
        std::fs::write(&index, format!("{now}{gap}{line}\n")).context("목차에 줄을 되돌리지 못했어요")?;
    }
    Ok(())
}

/// 기억 하나를 다른 기억 폴더로 옮긴다(기억 정리의 「다른 주제에 맞는 기억」). 파일을 옮기고,
/// 목차에서 그 파일을 가리키던 줄도 옮긴다. 목차에 줄이 없던 기억이면 받는 쪽 목차에 줄을 새로 적는다.
/// 받는 쪽에 같은 이름의 기억이 있으면 덮어쓰지 않는다. 되돌리기는 방향을 바꿔 한 번 더 부르면 된다.
pub fn relocate(home: &Path, readers: &[Reader], drawers: &Drawers, from: &str, file: &str, to: &str) -> Result<()> {
    if file == INDEX {
        bail!("목차는 옮길 수 없어요");
    }
    if from == to {
        bail!("같은 기억 폴더예요");
    }
    let (dir, path) = path_of(home, readers, drawers, from, file)?;
    let Some(target) = sources(home, readers, drawers).into_iter().find(|s| s.key == to) else {
        bail!("옮길 기억 폴더가 없어요");
    };
    let dest = target.dir.join(format!("{file}.md"));
    if dest.exists() {
        bail!("받는 주제에 같은 이름의 기억이 이미 있어요");
    }
    let link = format!("({file}.md)");
    let index = dir.join(format!("{INDEX}.md"));
    let text = std::fs::read_to_string(&index).unwrap_or_default();
    let mut lines: Vec<String> = text.lines().filter(|line| line.contains(&link)).map(str::to_owned).collect();
    if lines.is_empty() {
        let head = front_matter(&read_head(&path, 64 * 1024));
        let get = |key: &str| head.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
        let title = get("name").unwrap_or_else(|| file.to_owned());
        lines.push(match get("description") {
            Some(description) => format!("- [{title}]({file}.md) — {description}"),
            None => format!("- [{title}]({file}.md)"),
        });
    }
    std::fs::create_dir_all(&target.dir)?;
    std::fs::rename(&path, &dest).with_context(|| format!("기억 `{file}` 파일을 옮기지 못했어요"))?;

    if text.contains(&link) {
        let mut kept: String = text.lines().filter(|line| !line.contains(&link)).collect::<Vec<_>>().join("\n");
        if text.ends_with('\n') && !kept.is_empty() {
            kept.push('\n');
        }
        std::fs::write(&index, kept).context("목차에서 줄을 빼지 못했어요")?;
    }
    let index = target.dir.join(format!("{INDEX}.md"));
    let now = std::fs::read_to_string(&index).unwrap_or_default();
    if !now.contains(&link) {
        let gap = if now.is_empty() || now.ends_with('\n') { "" } else { "\n" };
        std::fs::write(&index, format!("{now}{gap}{}\n", lines.join("\n"))).context("받는 주제의 목차에 줄을 적지 못했어요")?;
    }
    Ok(())
}

/// 세션이 스스로 치운 기억(메모리 폴더 옆 `memory-trash/`, 기억 정리 운동이 시키는 곳)을
/// 노트 화면이 치운 것과 같은 `<데이터 폴더>/memory-trash/<폴더>/<파일>.<초>.md` 로 옮긴다. 옮긴 파일 수를 돌려준다.
pub fn sweep_trash(home: &Path, data_dir: &Path, cwd: &str) -> Result<usize> {
    let key = folder_key(cwd);
    let to = data_dir.join("memory-trash").join(&key);
    let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let mut moved = 0;
    // 기억을 데이터 폴더로 모은 뒤에는 "메모리 폴더 옆" 이 `<데이터 폴더>/memory/memory-trash/` 다.
    // 서랍들이 같이 쓰는 자리라, 여러 세션이 한꺼번에 치우면 먼저 턴을 끝낸 세션 쪽으로 갈 수 있다.
    for from in [home.join("projects").join(&key).join("memory-trash"), data_dir.join(GATHERED).join("memory-trash")] {
    let Ok(entries) = std::fs::read_dir(&from) else { continue };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else { continue };
        if name.starts_with('.') || !path.is_file() {
            continue;
        }
        std::fs::create_dir_all(&to)?;
        let (stem, ext) = name.rsplit_once('.').map_or((name.as_str(), ""), |(s, e)| (s, e));
        let mut target = if ext.is_empty() { to.join(format!("{stem}.{stamp}")) } else { to.join(format!("{stem}.{stamp}.{ext}")) };
        let mut n = 2;
        while target.exists() {
            target = to.join(format!("{stem}.{stamp}-{n}{}{ext}", if ext.is_empty() { "" } else { "." }));
            n += 1;
        }
        std::fs::rename(&path, &target).with_context(|| format!("삭제한 기억 `{name}` 파일을 옮기지 못했어요"))?;
        moved += 1;
    }
    // 비었으면 폴더도 지운다(남은 게 있으면 그대로 둔다).
    let _ = std::fs::remove_dir(&from);
    }
    Ok(moved)
}

/// 목차에서 `[제목](<file>.md)` 의 제목.
fn index_title(index: &str, file: &str) -> Option<String> {
    let link = format!("]({file}.md)");
    let line = index.lines().find(|line| line.contains(&link))?;
    let end = line.find(&link)?;
    let start = line[..end].rfind('[')? + 1;
    Some(line[start..end].trim().to_owned()).filter(|t| !t.is_empty())
}

fn read_head(path: &Path, limit: usize) -> String {
    use std::io::Read as _;
    let mut buf = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(limit as u64).read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).into_owned()
}

/// 맨 위 `---` 사이의 `열쇠: 값` 줄들. `metadata:` 아래 들여 쓴 `type:` 같은 줄도 같이 읽는다.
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

/// 본문의 `[[이름]]`(`[[이름|보일 글]]` 은 이름만). 적힌 순서대로, 겹친 것은 한 번만.
fn links(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        rest = &rest[start + 2..];
        let Some(end) = rest.find("]]") else { break };
        let inner = &rest[..end];
        rest = &rest[end + 2..];
        if inner.contains('\n') {
            continue;
        }
        let name = inner.split('|').next().unwrap_or("").trim();
        if !name.is_empty() && !out.iter().any(|n| n == name) {
            out.push(name.to_owned());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 작업_폴더_이름은_영숫자_말고_모두_빼기표() {
        assert_eq!(folder_key("/Users/a/workspace_side"), "-Users-a-workspace-side");
        assert_eq!(folder_key("/Users/a/Library/Application Support/x.y/"), "-Users-a-Library-Application-Support-x-y");
    }

    #[test]
    fn 목차의_대괄호_두겹_연결도_목차에_있는_것으로_본다() {
        let index = "- [가](a.md) — 가\n- [[b]] — 나\n- [[c-slug]] — 다\n";
        assert!(in_index(index, "a", ""));
        assert!(in_index(index, "b", "다른-이름"), "파일 이름으로");
        assert!(in_index(index, "c", "c-slug"), "머리말 name 으로");
        assert!(!in_index(index, "d", ""), "없으면 없다");
        assert!(!in_index(index, "a2", ""), "앞머리만 같은 건 아니다");
        assert!(!in_index("- [[c-slug-old]] — x\n", "c", "c-slug"), "이름이 다른 연결의 앞머리는 아니다");
    }

    #[test]
    fn 허브를_거쳐_닿는_기억은_허브_제목을_적는다() {
        let note = |file: &str, slug: &str, indexed: bool, links: &[&str]| MemoryNote {
            file: file.into(),
            name: format!("{file} 제목"),
            description: String::new(),
            kind: None,
            indexed,
            modified_ms: 0,
            slug: slug.into(),
            links: links.iter().map(|l| (*l).to_owned()).collect(),
            via: String::new(),
            replaced_by: String::new(),
        };
        let mut notes = vec![
            note("hub", "", true, &["x-slug", "y.md"]),
            note("x", "x-slug", false, &["z"]),
            note("y", "", false, &[]),
            note("z", "", false, &["hub"]),
            note("lone", "", false, &["x"]),
            note("top", "", true, &["y"]),
        ];
        mark_via(&mut notes);
        let via = |f: &str| notes.iter().find(|n| n.file == f).unwrap().via.clone();
        assert_eq!(via("x"), "hub 제목", "머리말 name 으로");
        assert_eq!(via("y"), "hub 제목", "[[파일.md]] 도, 먼저 닿은 허브로");
        assert_eq!(via("z"), "hub 제목", "두 번 거쳐도");
        assert_eq!(via("lone"), "", "목차에서 닿지 않으면 비운다(제가 남을 가리키는 건 상관없다)");
        assert_eq!(via("hub"), "", "목차에 있으면 비운다");
    }

    #[test]
    fn 확정_기억이_대신한_옛_기억에_새_기억을_적는다() {
        let dir = std::env::temp_dir().join(format!("nh-memory-replaced-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let saved = |status: &str, old: &str| {
            format!("---\nname: n\ngodambi_memory: {{\"title\":\"t\",\"source\":\"s\",\"created_ms\":1,\"status\":\"{status}\",\"supersedes\":\"{old}\"}}\n---\n\n본문\n")
        };
        std::fs::write(dir.join("MEMORY.md"), "- [새](new.md) — 새\n").unwrap();
        std::fs::write(dir.join("old.md"), "옛 결정\n").unwrap();
        std::fs::write(dir.join("kept.md"), "후보만 대신하려는 기억\n").unwrap();
        std::fs::write(dir.join("new.md"), saved("confirmed", "old")).unwrap();
        std::fs::write(dir.join("maybe.md"), saved("candidate", "kept")).unwrap();
        let found = notes(&dir);
        let by = |f: &str| found.iter().find(|n| n.file == f).unwrap().replaced_by.clone();
        assert_eq!(by("old"), "new", "확정 기억이 대신한 옛 기억");
        assert_eq!(by("kept"), "", "후보는 대신하지 못한다");
        assert_eq!(by("new"), "", "새 기억 자신은 비운다");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn 목록_읽기_치우기() {
        let root = std::env::temp_dir().join(format!("nh-memory-test-{}", uuid::Uuid::new_v4()));
        let home = root.join("claude");
        let data = root.join("data");
        let key = folder_key("/w/side");
        let dir = memory_dir(&home, &key);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("MEMORY.md"), "- [가](a.md) — 가 설명\n- [나](b.md) — 나 설명\n").unwrap();
        std::fs::write(dir.join("a.md"), "---\nname: a-slug\ndescription: 가 설명\nmetadata:\n  type: project\n---\n\n본문 가 [[b]] 와 [[c|씨]], 또 [[b]]\n").unwrap();
        std::fs::write(dir.join("b.md"), "머리말 없음\n").unwrap();
        std::fs::write(dir.join("c.md"), "---\nname: c\n---\n").unwrap();

        let members: Vec<Reader> = vec![("s1".into(), "/w/side".into()), ("s2".into(), "/w/side/".into())];
        let none = Drawers::default();
        let folders = list(&home, &members, &none);
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].members, vec!["s1".to_owned(), "s2".to_owned()]);
        let a = folders[0].notes.iter().find(|n| n.file == "a").unwrap();
        assert_eq!((a.name.as_str(), a.description.as_str(), a.kind.as_deref(), a.indexed), ("가", "가 설명", Some("project"), true));
        assert_eq!((a.slug.as_str(), a.links.clone()), ("a-slug", vec!["b".to_owned(), "c".to_owned()]));
        let b = folders[0].notes.iter().find(|n| n.file == "b").unwrap();
        assert_eq!((b.name.as_str(), b.indexed), ("나", true));
        assert_eq!(folders[0].notes.iter().find(|n| n.file == "c").unwrap().name, "c", "목차에 없으면 머리말 name");
        assert!(!folders[0].notes.iter().find(|n| n.file == "c").unwrap().indexed);
        assert_eq!(folders[0].notes.iter().find(|n| n.file == "c").unwrap().via, "가", "목차의 가 가 [[c]] 로 가리킨다");
        assert_eq!(folders[0].notes.len(), 3, "목차는 목록에 없다");

        assert!(read(&home, &members, &none, &key, "a").unwrap().contains("본문 가"));
        assert!(read(&home, &members, &none, &key, INDEX).unwrap().contains("[나]"));
        assert!(read(&home, &members, &none, &key, "../MEMORY").is_err());
        assert!(read(&home, &members, &none, "-other", "a").is_err(), "구성원이 읽지 않는 폴더는 못 연다");

        assert!(remove(&home, &data, &members, &none, &key, INDEX).is_err());
        remove(&home, &data, &members, &none, &key, "a").unwrap();
        assert!(!dir.join("a.md").exists());
        assert_eq!(std::fs::read_to_string(dir.join("MEMORY.md")).unwrap(), "- [나](b.md) — 나 설명\n");
        let trashed: Vec<String> =
            std::fs::read_dir(data.join("memory-trash").join(&key)).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(trashed.iter().any(|f| f.starts_with("a.")), "{trashed:?}");
        assert!(trashed.iter().any(|f| f.starts_with("MEMORY.")), "고치기 전 목차를 남긴다: {trashed:?}");
        assert_eq!(list(&home, &members, &none)[0].notes.len(), 2);

        // 서랍은 세션이 없어도 보이고, 공용 층은 폴더를 바로 읽는다.
        let layer = root.join("shared");
        std::fs::create_dir_all(&layer).unwrap();
        std::fs::write(layer.join("MEMORY.md"), "- [공용](p.md) — 공용 설명\n").unwrap();
        std::fs::write(layer.join("p.md"), "---\nname: p\n---\n공용 본문\n").unwrap();
        let drawers = Drawers {
            drawers: vec![crate::drawer::Drawer { key: "gone".into(), name: "지운 주제".into(), description: String::new(), cwd: "/w/gone".into() }],
            layers: vec![crate::drawer::Layer { key: "sudal".into(), name: "공용".into(), description: String::new(), dir: layer.clone(), roots: Vec::new() }],
        };
        std::fs::create_dir_all(memory_dir(&home, &folder_key("/w/gone"))).unwrap();
        std::fs::write(memory_dir(&home, &folder_key("/w/gone")).join("MEMORY.md"), "- [남은 기억](g.md) — x\n").unwrap();
        std::fs::write(memory_dir(&home, &folder_key("/w/gone")).join("g.md"), "남음\n").unwrap();
        let folders = list(&home, &members, &drawers);
        assert_eq!(folders.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), vec!["공용", "지운 주제", ""]);
        assert!(folders[0].layer && folders[1].members.is_empty());
        assert!(folders[0].members.is_empty(), "뿌리가 없으면 공용 층을 읽는 세션도 없다");
        let mut rooted = drawers.clone();
        rooted.layers[0].roots = vec!["/w/side".into()];
        assert_eq!(list(&home, &members, &rooted)[0].members, vec!["s1".to_owned(), "s2".to_owned()], "뿌리 아래 세션이 공용 층을 읽는다");
        assert_eq!(folders[1].notes[0].name, "남은 기억");
        assert!(read(&home, &members, &drawers, "layer:sudal", "p").unwrap().contains("공용 본문"));
        assert!(read(&home, &members, &drawers, &folder_key("/w/gone"), "g").is_ok(), "세션 없는 서랍도 연다");
        assert_eq!(titles(&home, "/w/gone", 5), vec!["남은 기억".to_owned()]);
        remove(&home, &data, &members, &drawers, "layer:sudal", "p").unwrap();
        assert!(!layer.join("p.md").exists());

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn 기억을_다른_주제로_옮기고_되돌린다() {
        let root = std::env::temp_dir().join(format!("nh-memory-test-{}", uuid::Uuid::new_v4()));
        let home = root.join("claude");
        let drawer = |key: &str| crate::drawer::Drawer { key: key.into(), name: key.into(), description: String::new(), cwd: format!("/w/{key}").into() };
        let drawers = Drawers { drawers: vec![drawer("ops"), drawer("house")], layers: Vec::new() };
        let (ops, house) = (folder_key("/w/ops"), folder_key("/w/house"));
        let (a, b) = (memory_dir(&home, &ops), memory_dir(&home, &house));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("MEMORY.md"), "- [식단](meal.md) — 식단\n- [보증금](rent.md) — 보증금 약속\n").unwrap();
        std::fs::write(a.join("meal.md"), "식단\n").unwrap();
        std::fs::write(a.join("rent.md"), "보증금\n").unwrap();
        std::fs::write(a.join("loose.md"), "---\nname: loose\ndescription: 목차에 없던 것\n---\n").unwrap();
        std::fs::write(b.join("MEMORY.md"), "- [계약](deal.md) — 계약").unwrap();
        std::fs::write(b.join("deal.md"), "계약\n").unwrap();
        std::fs::write(b.join("meal.md"), "다른 식단\n").unwrap();

        relocate(&home, &[], &drawers, &ops, "rent", &house).unwrap();
        assert!(!a.join("rent.md").exists() && std::fs::read_to_string(b.join("rent.md")).unwrap() == "보증금\n");
        assert_eq!(std::fs::read_to_string(a.join("MEMORY.md")).unwrap(), "- [식단](meal.md) — 식단\n");
        assert_eq!(std::fs::read_to_string(b.join("MEMORY.md")).unwrap(), "- [계약](deal.md) — 계약\n- [보증금](rent.md) — 보증금 약속\n");
        // 같은 이름이 있으면 덮어쓰지 않고, 없는 폴더·같은 폴더·목차는 거절한다.
        assert!(relocate(&home, &[], &drawers, &ops, "meal", &house).is_err());
        assert_eq!(std::fs::read_to_string(b.join("meal.md")).unwrap(), "다른 식단\n");
        assert!(a.join("meal.md").is_file());
        assert!(relocate(&home, &[], &drawers, &ops, "meal", "-nowhere").is_err());
        assert!(relocate(&home, &[], &drawers, &ops, "meal", &ops).is_err());
        assert!(relocate(&home, &[], &drawers, &ops, INDEX, &house).is_err());
        assert!(relocate(&home, &[], &drawers, &ops, "../x", &house).is_err());
        // 목차에 없던 기억은 받는 쪽 목차에 줄을 새로 적는다.
        relocate(&home, &[], &drawers, &ops, "loose", &house).unwrap();
        assert!(std::fs::read_to_string(b.join("MEMORY.md")).unwrap().ends_with("- [loose](loose.md) — 목차에 없던 것\n"));
        // 되돌리기: 방향을 바꿔 한 번 더.
        relocate(&home, &[], &drawers, &house, "rent", &ops).unwrap();
        assert!(a.join("rent.md").is_file() && !b.join("rent.md").exists());
        assert_eq!(std::fs::read_to_string(a.join("MEMORY.md")).unwrap(), "- [식단](meal.md) — 식단\n- [보증금](rent.md) — 보증금 약속\n");
        assert!(!std::fs::read_to_string(b.join("MEMORY.md")).unwrap().contains("rent.md"));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn 기억을_데이터_폴더로_모은다() {
        let root = std::env::temp_dir().join(format!("nh-memory-gather-{}", uuid::Uuid::new_v4()));
        let (home, gathered) = (root.join("claude"), root.join("data").join("memory"));
        let drawers = Drawers {
            drawers: vec![crate::drawer::Drawer { key: "ops".into(), name: "운영".into(), description: String::new(), cwd: "/w/ops".into() }],
            layers: Vec::new(),
        };
        // 서랍: Claude Code 의 자리에 있던 기억이 서랍 열쇠 이름으로 옮겨 온다.
        let old = claude_dir(&home, &folder_key("/w/ops"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("MEMORY.md"), "- [가](a.md) — x\n").unwrap();
        let new = gather_into(&gathered, &drawers, &home, "/w/ops/").unwrap();
        assert_eq!(new, gathered.join("ops"));
        assert_eq!(std::fs::read_to_string(new.join("MEMORY.md")).unwrap(), "- [가](a.md) — x\n");
        #[cfg(unix)]
        {
            assert!(std::fs::symlink_metadata(&old).unwrap().file_type().is_symlink(), "옛 자리에는 바로가기를 남긴다");
            assert_eq!(std::fs::read_to_string(old.join("MEMORY.md")).unwrap(), "- [가](a.md) — x\n");
        }
        // 다시 불러도 그대로다. 바로가기를 옮겨 오지 않는다.
        std::fs::write(new.join("a.md"), "가\n").unwrap();
        assert_eq!(gather_into(&gathered, &drawers, &home, "/w/ops").unwrap(), new);
        assert!(new.join("a.md").is_file());

        // 서랍이 아닌 작업 폴더는 작업 폴더 이름으로, 기억이 없으면 빈 폴더로.
        let side = gather_into(&gathered, &drawers, &home, "/w/side").unwrap();
        assert_eq!(side, gathered.join(folder_key("/w/side")));
        assert!(side.is_dir());
        // 나중에 서랍이 되면 작업 폴더 이름으로 모아 둔 것을 서랍 이름으로 옮긴다.
        std::fs::write(side.join("b.md"), "나\n").unwrap();
        let mut more = drawers.clone();
        more.drawers.push(crate::drawer::Drawer { key: "side".into(), name: "곁".into(), description: String::new(), cwd: "/w/side".into() });
        let named = gather_into(&gathered, &more, &home, "/w/side").unwrap();
        assert_eq!(named, gathered.join("side"));
        assert!(named.join("b.md").is_file() && !side.exists());

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn 세션이_치운_기억은_데이터_폴더_휴지통으로() {
        let root = std::env::temp_dir().join(format!("nh-memory-sweep-{}", uuid::Uuid::new_v4()));
        let home = root.join("claude");
        let data = root.join("data");
        let key = folder_key("/w/side");
        assert_eq!(sweep_trash(&home, &data, "/w/side").unwrap(), 0, "치운 게 없으면 아무 일 없다");

        let side = home.join("projects").join(&key).join("memory-trash");
        std::fs::create_dir_all(&side).unwrap();
        std::fs::write(side.join("a.md"), "가\n").unwrap();
        std::fs::write(side.join("MEMORY.md"), "목차\n").unwrap();
        std::fs::write(side.join(".DS_Store"), "").unwrap();
        assert_eq!(sweep_trash(&home, &data, "/w/side/").unwrap(), 2);
        let trashed: Vec<String> =
            std::fs::read_dir(data.join("memory-trash").join(&key)).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(trashed.iter().any(|f| f.starts_with("a.") && f.ends_with(".md")), "{trashed:?}");
        assert!(trashed.iter().any(|f| f.starts_with("MEMORY.") && f != "MEMORY.md"), "{trashed:?}");
        assert!(side.join(".DS_Store").exists(), "숨은 파일은 두고, 남은 게 있으니 폴더도 둔다");

        // 같은 초에 같은 이름이 또 오면 덮어쓰지 않는다.
        std::fs::write(side.join("a.md"), "가2\n").unwrap();
        std::fs::remove_file(side.join(".DS_Store")).unwrap();
        assert_eq!(sweep_trash(&home, &data, "/w/side").unwrap(), 1);
        assert!(!side.exists(), "비면 폴더를 지운다");

        // 모아 둔 기억 폴더 옆에 치운 것도 가져온다.
        let beside = data.join("memory").join("memory-trash");
        std::fs::create_dir_all(&beside).unwrap();
        std::fs::write(beside.join("c.md"), "다\n").unwrap();
        assert_eq!(sweep_trash(&home, &data, "/w/side").unwrap(), 1);
        assert!(!beside.exists());
        let a_count = std::fs::read_dir(data.join("memory-trash").join(&key)).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("a.")).count();
        assert_eq!(a_count, 2);

        std::fs::remove_dir_all(&root).ok();
    }
}
