//! 기억 정리: 노트 화면의 「정리」 버튼. 치울 만한 것을 찾아 제안하고, 사용자가 고른 것만 적용한다.
//!
//! 제안은 네 가지다.
//! - 빈 주제: 기억도 세션도 보고서도 없고 작업 폴더가 빈 주제를 목록에서 뺀다.
//! - 주인 없는 기억 폴더: 어느 주제·세션·공용 층 것도 아닌 `memory/` 아래 폴더를 치운다.
//! - 겹친 기억: 같은 폴더에서 내용이 같은 기억 둘 중 하나를 치운다(모델에게 한 번 묻는다).
//! - 다른 주제에 맞는 기억: 다른 주제 세션에 할 말을 잘못 말해 들어간 기억을 맞는 주제로 옮긴다(모델에게 한 번 묻는다).
//!
//! 아무것도 지우지 않는다. 옮기는 기억은 받는 주제 폴더로 바로 가고, 나머지는 `<데이터 폴더>/memory-trash/tidy-<초>/` 로 옮긴다.
//! 무엇을 했는지는 그 폴더의 `log.txt` 에 적는다.
//! 작업 폴더는 건드리지 않는다. 되돌리기는 그 `log.txt` 를 읽어 거꾸로 한다.

use crate::{drawer::Drawers, memory};
use anyhow::{Context, Result, bail};
use nh_proto::{MemoryFolder, TidyItem, TidyLast};
use serde::Deserialize;
use std::path::{Path, PathBuf};

/// 정리 제안을 계산하는 데 쓰는 지금 상태.
pub struct Scene {
    pub data_dir: PathBuf,
    /// 기본 작업 폴더. 주제 밖 세션과 고담비 밖에서 띄운 Claude Code 의 기억이 이 폴더 이름으로 쌓인다.
    pub base: PathBuf,
    pub drawers: Drawers,
    /// 세션마다 (작업 폴더, 같이 쓰기로 고른 주제 열쇠들).
    pub sessions: Vec<(String, Vec<String>)>,
    /// 보고서가 묶여 있는 주제 열쇠들.
    pub report_topics: Vec<String>,
    /// 화면에 보이는 기억 폴더들(겹친 기억을 찾을 때 쓴다).
    pub folders: Vec<MemoryFolder>,
}

/// 모델이 찾은 겹친 기억 한 쌍.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dup {
    pub folder: String,
    pub keep: String,
    pub drop: String,
    pub why: String,
}

/// 모델이 찾은, 다른 주제에 더 맞는 기억 하나.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Move {
    pub from: String,
    pub file: String,
    pub to: String,
    pub why: String,
}

/// 모델이 찾은 것들. 적용할 때 모델에게 다시 묻지 않고 마지막 것을 쓴다.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Found {
    pub dups: Vec<Dup>,
    pub moves: Vec<Move>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Act {
    Topic(String),
    Stray(String),
    Dup { folder: String, file: String },
    Move { from: String, file: String, to: String },
}

struct Plan {
    item: TidyItem,
    act: Act,
}

static FOUND: std::sync::Mutex<Found> = std::sync::Mutex::new(Found { dups: Vec::new(), moves: Vec::new() });

pub fn remember(found: Found) {
    *FOUND.lock().unwrap_or_else(|p| p.into_inner()) = found;
}

pub fn remembered() -> Found {
    FOUND.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// 기억을 주고받을 수 있는 폴더: 이름이 있는 주제. 공용 층과 주제 밖 작업 폴더는 뺀다.
fn movable(f: &MemoryFolder) -> bool {
    !f.layer && !f.name.is_empty()
}

/// 폴더 안의 기억 파일 수(목차와 숨은 파일은 빼고).
fn note_count(dir: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            name.ends_with(".md") && !name.starts_with('.') && name != format!("{}.md", memory::INDEX) && e.path().is_file()
        })
        .count()
}

/// 작업 폴더가 비었거나 없는지(`.DS_Store` 는 없는 것으로 본다).
fn folder_empty(dir: &Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(entries) => entries.flatten().all(|e| e.file_name() == ".DS_Store"),
        Err(_) => !dir.exists(),
    }
}

fn plans(scene: &Scene, found: &Found) -> Vec<Plan> {
    let root = memory::gathered_root(&scene.data_dir);
    let mut out = Vec::new();

    for d in &scene.drawers.drawers {
        let used = scene.sessions.iter().any(|(cwd, also)| crate::drawer::same_dir(Path::new(cwd), &d.cwd) || also.contains(&d.key));
        if used || scene.report_topics.contains(&d.key) || note_count(&root.join(&d.key)) > 0 || !folder_empty(&d.cwd) {
            continue;
        }
        out.push(Plan {
            item: TidyItem { id: format!("topic:{}", d.key), kind: "topic".into(), title: d.name.clone(), detail: "기억 0 · 세션 0".into(), pick: true, why: String::new() },
            act: Act::Topic(d.key.clone()),
        });
    }

    // 주인이 있는 폴더 이름: 주제 열쇠, 세션 작업 폴더, 기본 작업 폴더, 이 아래에 있는 공용 층.
    let mut owned: Vec<String> = scene.drawers.drawers.iter().map(|d| d.key.clone()).collect();
    owned.extend(scene.sessions.iter().map(|(cwd, _)| memory::folder_key(cwd)));
    owned.push(memory::folder_key(&scene.base.display().to_string()));
    owned.extend(scene.drawers.layers.iter().filter(|l| l.dir.parent() == Some(root.as_path())).filter_map(|l| Some(l.dir.file_name()?.to_string_lossy().into_owned())));
    let mut strays: Vec<(String, usize)> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let real_dir = std::fs::symlink_metadata(e.path()).is_ok_and(|m| m.is_dir());
            (real_dir && !name.starts_with('.') && name != "memory-trash" && !owned.contains(&name)).then(|| (name, note_count(&e.path())))
        })
        .collect();
    strays.sort();
    for (name, count) in strays {
        out.push(Plan {
            item: TidyItem {
                id: format!("stray:{name}"),
                kind: "stray".into(),
                title: name.clone(),
                detail: if count == 0 { "비어 있음".into() } else { format!("기억 {count}") },
                // 기억이 든 폴더는 사용자가 직접 골라야 치운다.
                pick: count == 0,
                why: String::new(),
            },
            act: Act::Stray(name),
        });
    }

    for dup in &found.dups {
        let Some(folder) = scene.folders.iter().find(|f| f.key == dup.folder) else { continue };
        let name_of = |file: &str| folder.notes.iter().find(|n| n.file == file && n.replaced_by.is_empty()).map(|n| n.name.clone());
        let (Some(keep), Some(drop)) = (name_of(&dup.keep), name_of(&dup.drop)) else { continue };
        if dup.keep == dup.drop || out.iter().any(|p: &Plan| matches!(&p.act, Act::Dup { folder: f, file } if *f == dup.folder && (*file == dup.drop || *file == dup.keep))) {
            continue;
        }
        let place = if folder.name.is_empty() { String::new() } else { format!("{} · ", folder.name) };
        out.push(Plan {
            item: TidyItem { id: format!("dup:{}/{}", dup.folder, dup.drop), kind: "dup".into(), title: drop, detail: format!("{place}「{keep}」와 같음"), pick: true, why: String::new() },
            act: Act::Dup { folder: dup.folder.clone(), file: dup.drop.clone() },
        });
    }

    for mv in &found.moves {
        let folder = |key: &str| scene.folders.iter().find(|f| f.key == key && movable(f));
        let (Some(from), Some(to)) = (folder(&mv.from), folder(&mv.to)) else { continue };
        let Some(note) = from.notes.iter().find(|n| n.file == mv.file && n.replaced_by.is_empty()) else { continue };
        let id = format!("move:{}/{}", mv.from, mv.file);
        if mv.from == mv.to || to.notes.iter().any(|n| n.file == mv.file) || out.iter().any(|p: &Plan| p.item.id == id) {
            continue;
        }
        out.push(Plan {
            // 모델이 틀릴 수 있으니 사용자가 직접 골라야 옮긴다.
            item: TidyItem { id, kind: "move".into(), title: note.name.clone(), detail: format!("{} → {}", from.name, to.name), pick: false, why: mv.why.clone() },
            act: Act::Move { from: mv.from.clone(), file: mv.file.clone(), to: mv.to.clone() },
        });
    }
    out
}

/// 지금 낼 수 있는 제안들. `found` 는 모델이 찾은 것(아직 없으면 빈 것).
pub fn items(scene: &Scene, found: &Found) -> Vec<TidyItem> {
    plans(scene, found).into_iter().map(|p| p.item).collect()
}

/// 고른 제안을 적용한다. 제안을 다시 계산해 지금도 맞는 것만 한다. (적용한 수, 실패한 것의 제목과 까닭)
/// `remove_note(폴더 열쇠, 파일)` 은 기억 하나를 휴지통으로 옮기고 목차 줄을 빼는 일이다.
/// `move_note(폴더 열쇠, 파일, 받는 폴더 열쇠)` 는 기억 하나를 목차 줄과 함께 다른 폴더로 옮기는 일이다.
pub fn apply(
    scene: &Scene,
    found: &Found,
    ids: &[String],
    stamp: u64,
    remove_note: impl Fn(&str, &str) -> Result<()>,
    move_note: impl Fn(&str, &str, &str) -> Result<()>,
) -> (u32, Vec<String>) {
    let trash = scene.data_dir.join("memory-trash").join(format!("tidy-{stamp}"));
    let root = memory::gathered_root(&scene.data_dir);
    let mut done = 0;
    let mut failed = Vec::new();
    let mut log = String::new();
    for plan in plans(scene, found).into_iter().filter(|p| ids.contains(&p.item.id)) {
        let result: Result<String> = (|| {
            std::fs::create_dir_all(trash.join("memory"))?;
            match &plan.act {
                Act::Topic(key) => {
                    let list = scene.data_dir.join(crate::drawer::FILE);
                    let copy = trash.join(crate::drawer::FILE);
                    if !copy.exists() {
                        std::fs::copy(&list, &copy).context("주제 목록 사본을 남기지 못했어요")?;
                    }
                    let removed = crate::drawer::remove(&scene.data_dir, key)?;
                    let mut line = format!("주제 뺌: {key} 「{}」 (작업 폴더 {} 는 그대로, 목록 사본 {})", removed.name, removed.cwd.display(), copy.display());
                    let dir = root.join(key);
                    if std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
                        let to = trash.join("memory").join(key);
                        std::fs::rename(&dir, &to).context("기억 폴더를 옮기지 못했어요")?;
                        line.push_str(&format!("\n폴더 옮김: {} -> {}", dir.display(), to.display()));
                    }
                    Ok(line)
                }
                Act::Stray(name) => {
                    let (from, to) = (root.join(name), trash.join("memory").join(name));
                    std::fs::rename(&from, &to).context("기억 폴더를 옮기지 못했어요")?;
                    Ok(format!("폴더 옮김: {} -> {}", from.display(), to.display()))
                }
                Act::Dup { folder, file } => {
                    remove_note(folder, file)?;
                    Ok(format!("겹친 기억 치움: {folder}/{file}.md -> {}", scene.data_dir.join("memory-trash").join(folder.replace(':', "-")).display()))
                }
                Act::Move { from, file, to } => {
                    move_note(from, file, to)?;
                    Ok(format!("기억 옮김: {from}/{file}.md -> {to}"))
                }
            }
        })();
        match result {
            Ok(line) => {
                done += 1;
                log.push_str(&line);
                log.push('\n');
            }
            Err(e) => {
                log.push_str(&format!("실패: {} — {e:#}\n", plan.item.id));
                failed.push(format!("{}: {e:#}", plan.item.title));
            }
        }
    }
    if !log.is_empty() {
        let _ = std::fs::create_dir_all(&trash);
        if let Err(e) = std::fs::write(trash.join("log.txt"), log) {
            tracing::warn!("기억 정리 기록을 남기지 못했어요: {e}");
        }
    }
    (done, failed)
}

/// `log.txt` 한 줄이 뜻하는, 정리 때 한 일.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Did {
    Topic(String),
    Moved(PathBuf, PathBuf),
    Dup { folder: String, file: String },
    Note { from: String, file: String, to: String },
}

/// 정리 기록을 읽는다. (한 일, 그 줄). 모르는 줄(실패 기록 등)은 건너뛴다.
fn parse_log(text: &str) -> Vec<(Did, String)> {
    text.lines()
        .filter_map(|line| {
            let did = if let Some(rest) = line.strip_prefix("주제 뺌: ") {
                Did::Topic(rest.split_once(" 「")?.0.to_owned())
            } else if let Some(rest) = line.strip_prefix("폴더 옮김: ") {
                let (from, to) = rest.split_once(" -> ")?;
                Did::Moved(PathBuf::from(from), PathBuf::from(to))
            } else if let Some(rest) = line.strip_prefix("겹친 기억 치움: ") {
                let (folder, file) = rest.split_once(" -> ")?.0.strip_suffix(".md")?.rsplit_once('/')?;
                Did::Dup { folder: folder.to_owned(), file: file.to_owned() }
            } else if let Some(rest) = line.strip_prefix("기억 옮김: ") {
                let (source, to) = rest.split_once(" -> ")?;
                let (from, file) = source.strip_suffix(".md")?.rsplit_once('/')?;
                Did::Note { from: from.to_owned(), file: file.to_owned(), to: to.to_owned() }
            } else {
                return None;
            };
            Some((did, line.to_owned()))
        })
        .collect()
}

/// 뺀 주제의 기억 폴더를 옮긴 줄인지(주제와 한 묶음이라 따로 세지 않는다).
fn part_of_topic(did: &Did, all: &[(Did, String)]) -> bool {
    let Did::Moved(_, to) = did else { return false };
    all.iter().any(|(d, _)| matches!(d, Did::Topic(key) if to.file_name().is_some_and(|n| n.to_string_lossy() == *key)))
}

fn tidy_dir(data_dir: &Path, stamp: u64) -> PathBuf {
    data_dir.join("memory-trash").join(format!("tidy-{stamp}"))
}

/// 되돌릴 수 있는 마지막 정리. 이미 되돌렸거나 기록이 없으면 그 앞의 것을 본다.
pub fn last(data_dir: &Path) -> Option<TidyLast> {
    let mut stamps: Vec<u64> = std::fs::read_dir(data_dir.join("memory-trash"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_prefix("tidy-")?.parse().ok())
        .collect();
    stamps.sort_unstable_by(|a, b| b.cmp(a));
    stamps.into_iter().find_map(|stamp| {
        let did = parse_log(&std::fs::read_to_string(tidy_dir(data_dir, stamp).join("log.txt")).ok()?);
        let count = did.iter().filter(|(d, _)| !part_of_topic(d, &did)).count() as u32;
        (count > 0).then_some(TidyLast { stamp, count })
    })
}

/// 정리 한 번을 되돌린다. (되돌린 수, 실패한 것의 제목과 까닭)
/// `restore_note(폴더 열쇠, 파일)` 은 휴지통의 기억 하나를 제자리로 옮기고 목차 줄을 되살리는 일이다.
/// `move_note(폴더 열쇠, 파일, 받는 폴더 열쇠)` 는 [`apply`] 의 것과 같다. 옮긴 기억은 방향을 바꿔 불러 되돌린다.
/// 되돌린 줄은 `log.txt` 에서 빠지고(전체 기록은 `log.undone.txt` 에 남는다), 실패한 줄만 남아 다시 해 볼 수 있다.
pub fn undo(data_dir: &Path, stamp: u64, restore_note: impl Fn(&str, &str) -> Result<()>, move_note: impl Fn(&str, &str, &str) -> Result<()>) -> (u32, Vec<String>) {
    let trash = tidy_dir(data_dir, stamp);
    let root = memory::gathered_root(data_dir);
    let log_path = trash.join("log.txt");
    let Ok(text) = std::fs::read_to_string(&log_path) else { return (0, vec!["되돌릴 정리 기록이 없어요".into()]) };
    let all = parse_log(&text);
    let before = crate::drawer::load(&trash);
    let mut done = 0;
    let mut failed = Vec::new();
    let mut left = Vec::new();
    // 한 순서의 거꾸로: 폴더를 먼저 제자리에 놓고 주제를 목록에 되돌린다.
    for (did, line) in all.iter().rev() {
        let (title, result): (String, Result<()>) = match did {
            // 기록의 경로를 그대로 믿지 않고 폴더 이름만 쓴다(데이터 폴더를 옮긴 뒤에도 되고, 다른 곳은 건드리지 않는다).
            Did::Moved(_, to) => {
                let name = to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let (from, to) = (root.join(&name), trash.join("memory").join(&name));
                let result = (|| {
                    if name.is_empty() || !to.is_dir() {
                        bail!("휴지통에 폴더가 없어요");
                    }
                    // 그 사이 생긴 빈 폴더는 치우고 놓는다. 무언가 들어 있으면 덮어쓰지 않는다.
                    if from.exists() && std::fs::remove_dir(&from).is_err() {
                        bail!("같은 이름의 폴더가 이미 있어요");
                    }
                    std::fs::rename(&to, &from).context("폴더를 되돌리지 못했어요")
                })();
                (name, result)
            }
            Did::Topic(key) => match before.drawers.iter().position(|d| d.key == *key) {
                Some(at) => (before.drawers[at].name.clone(), crate::drawer::restore(data_dir, before.drawers[at].clone(), at)),
                None => (key.clone(), Err(anyhow::anyhow!("주제 목록 사본에 없어요"))),
            },
            Did::Dup { folder, file } => (file.clone(), restore_note(folder, file)),
            Did::Note { from, file, to } => (file.clone(), move_note(to, file, from)),
        };
        match result {
            Ok(()) => done += u32::from(!part_of_topic(did, &all)),
            Err(e) => {
                failed.push(format!("{title}: {e:#}"));
                left.push(line.clone());
            }
        }
    }
    let _ = std::fs::write(trash.join("log.undone.txt"), &text);
    left.reverse();
    let kept = if left.is_empty() { std::fs::remove_file(&log_path) } else { std::fs::write(&log_path, left.join("\n") + "\n") };
    if let Err(e) = kept {
        tracing::warn!("기억 정리 기록을 고치지 못했어요: {e}");
    }
    (done, failed)
}

/// 겹친 기억을 찾아 달라는 질문. 기억이 둘 이상인 폴더가 없으면 `None`(물을 것이 없다).
pub fn dup_prompt(folders: &[MemoryFolder]) -> Option<String> {
    let mut list = String::new();
    for f in folders {
        let notes: Vec<_> = f.notes.iter().filter(|n| n.replaced_by.is_empty()).collect();
        if notes.len() < 2 {
            continue;
        }
        list.push_str(&format!("\n## folder: {}\n", f.key));
        for n in notes {
            let description: String = n.description.chars().take(160).collect();
            list.push_str(&format!("- {} | {} | {}\n", n.file, n.name, description));
        }
    }
    if list.is_empty() {
        return None;
    }
    Some(format!(
        "아래는 폴더별 기억 목록이다(파일 | 제목 | 한 줄 설명). 같은 폴더 안에서 내용이 확실히 같은 쌍만 찾는다: 하나를 치워도 잃는 사실이 없어야 한다.\n\
         주제가 비슷해도 담은 사실이 다르면 넣지 않는다. 확신이 없으면 넣지 않는다. 다른 폴더끼리는 짝짓지 않는다.\n\
         keep 은 남길 파일(더 자세하거나 새 것), drop 은 치울 파일, why 는 까닭 한 줄(30자 안)이다. 파일 이름은 목록에 적힌 그대로 쓴다.\n\
         JSON 배열 하나만 출력한다. 설명·코드 블록 없이. 없으면 [] 만 출력한다:\n\
         [{{\"folder\":\"...\",\"keep\":\"...\",\"drop\":\"...\",\"why\":\"...\"}}]\n{list}"
    ))
}

/// 모델 답을 읽는다. 목록에 실제로 있는 폴더·파일만 받는다.
pub fn parse_dups(answer: &str, folders: &[MemoryFolder]) -> Result<Vec<Dup>> {
    #[derive(Deserialize)]
    struct Raw {
        #[serde(default)]
        folder: String,
        #[serde(default)]
        keep: String,
        #[serde(default)]
        drop: String,
        #[serde(default)]
        why: String,
    }
    let (Some(start), Some(end)) = (answer.find('['), answer.rfind(']')) else { bail!("JSON 배열이 없어요") };
    if end < start {
        bail!("JSON 이 올바르지 않아요");
    }
    let raw: Vec<Raw> = serde_json::from_str(&answer[start..=end])?;
    let has = |folder: &str, file: &str| folders.iter().any(|f| f.key == folder && f.notes.iter().any(|n| n.file == file && n.replaced_by.is_empty()));
    Ok(raw
        .into_iter()
        .filter(|r| r.keep != r.drop && has(&r.folder, &r.keep) && has(&r.folder, &r.drop))
        .map(|r| Dup { folder: r.folder, keep: r.keep, drop: r.drop, why: r.why.chars().take(40).collect() })
        .collect())
}

/// 다른 주제에 더 맞는 기억을 찾아 달라는 질문. 주제가 둘이 안 되거나 기억이 없으면 `None`.
pub fn move_prompt(folders: &[MemoryFolder]) -> Option<String> {
    let topics: Vec<&MemoryFolder> = folders.iter().filter(|f| movable(f)).collect();
    if topics.len() < 2 {
        return None;
    }
    let mut list = String::new();
    let mut count = 0;
    for f in topics {
        let about: String = f.description.chars().take(200).collect();
        list.push_str(&format!("\n## folder: {} | 주제: {} | {}\n", f.key, f.name, about));
        for n in f.notes.iter().filter(|n| n.replaced_by.is_empty()) {
            let description: String = n.description.chars().take(160).collect();
            list.push_str(&format!("- {} | {} | {}\n", n.file, n.name, description));
            count += 1;
        }
    }
    if count == 0 {
        return None;
    }
    Some(format!(
        "아래는 주제별 기억 목록이다(파일 | 제목 | 한 줄 설명). 폴더마다 주제 이름과 설명이 붙어 있다.\n\
         사용자가 다른 주제의 세션에 할 말을 잘못 말해 엉뚱한 주제에 들어간 기억만 찾는다: 지금 주제와는 상관이 없고 다른 주제 하나에 확실히 맞아야 한다.\n\
         지금 주제에서도 쓰이는 기억, 사용자 취향·일하는 방식처럼 어느 주제에나 해당하는 기억, 확신이 없는 기억은 넣지 않는다. 대부분의 기억은 제자리에 있다.\n\
         from 은 지금 폴더, file 은 파일, to 는 옮길 폴더, why 는 까닭 한 줄(40자 안, 해요체)이다. 폴더와 파일 이름은 목록에 적힌 그대로 쓴다.\n\
         JSON 배열 하나만 출력한다. 설명·코드 블록 없이. 없으면 [] 만 출력한다:\n\
         [{{\"from\":\"...\",\"file\":\"...\",\"to\":\"...\",\"why\":\"...\"}}]\n{list}"
    ))
}

/// 모델 답을 읽는다. 목록에 실제로 있는 주제·파일만 받고, 기억 하나에 제안 하나만 받는다.
pub fn parse_moves(answer: &str, folders: &[MemoryFolder]) -> Result<Vec<Move>> {
    #[derive(Deserialize)]
    struct Raw {
        #[serde(default)]
        from: String,
        #[serde(default)]
        file: String,
        #[serde(default)]
        to: String,
        #[serde(default)]
        why: String,
    }
    let (Some(start), Some(end)) = (answer.find('['), answer.rfind(']')) else { bail!("JSON 배열이 없어요") };
    if end < start {
        bail!("JSON 이 올바르지 않아요");
    }
    let raw: Vec<Raw> = serde_json::from_str(&answer[start..=end])?;
    let topic = |key: &str| folders.iter().find(|f| f.key == key && movable(f));
    let mut out: Vec<Move> = Vec::new();
    for r in raw {
        let (Some(from), Some(_)) = (topic(&r.from), topic(&r.to)) else { continue };
        if r.from == r.to || !from.notes.iter().any(|n| n.file == r.file && n.replaced_by.is_empty()) || out.iter().any(|m| m.from == r.from && m.file == r.file) {
            continue;
        }
        out.push(Move { from: r.from, file: r.file, to: r.to, why: r.why.chars().take(60).collect() });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drawer::{Drawer, Layer};
    use nh_proto::MemoryNote;

    fn note(file: &str, name: &str) -> MemoryNote {
        MemoryNote { file: file.into(), name: name.into(), description: String::new(), kind: None, indexed: true, modified_ms: 0, slug: String::new(), links: Vec::new(), via: String::new(), replaced_by: String::new() }
    }

    /// 주제 넷(빈 것, 기억 있는 것, 세션 있는 것, 다른 세션이 고른 것)과 기억 폴더 몇 개.
    fn scene(tag: &str) -> Scene {
        let root = std::env::temp_dir().join(format!("nh-memory-tidy-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let drawer = |key: &str| Drawer { key: key.into(), name: format!("{key} 주제"), description: String::new(), cwd: root.join("w").join(key) };
        let drawers = Drawers {
            drawers: ["empty", "full", "busy", "picked", "filed", "files"].map(drawer).to_vec(),
            layers: vec![Layer { key: "all".into(), name: "공용".into(), description: String::new(), dir: root.join("memory/layer-all"), roots: Vec::new() }],
        };
        for dir in ["w/empty", "w/files", "memory/empty", "memory/full", "memory/layer-all", "memory/-tmp-old", "memory/-tmp-kept", "memory/-base", "memory/-w-out", "memory/.hidden"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        std::fs::write(root.join("w/empty/.DS_Store"), "").unwrap();
        std::fs::write(root.join("w/files/a.txt"), "x").unwrap();
        std::fs::write(root.join("memory/empty/MEMORY.md"), "").unwrap();
        std::fs::write(root.join("memory/full/a.md"), "a").unwrap();
        std::fs::write(root.join("memory/-tmp-kept/a.md"), "a").unwrap();
        std::fs::write(root.join("memory/-tmp-kept/b.md"), "b").unwrap();
        std::fs::write(root.join(crate::drawer::FILE), toml::to_string_pretty(&drawers).unwrap()).unwrap();
        Scene {
            base: PathBuf::from("/base"),
            sessions: vec![(root.join("w/busy").display().to_string(), vec!["picked".into()]), ("/w/out".into(), Vec::new())],
            report_topics: vec!["filed".into()],
            folders: vec![MemoryFolder { key: "f1".into(), cwd: String::new(), members: Vec::new(), notes: vec![note("a", "가"), note("b", "나"), note("c", "다")], name: "주제1".into(), description: String::new(), layer: false }],
            drawers,
            data_dir: root,
        }
    }

    #[test]
    fn 쓰는_주제와_주인_있는_폴더는_제안하지_않는다() {
        let s = scene("plan");
        let got: Vec<(String, bool)> = items(&s, &Found::default()).into_iter().map(|i| (i.id, i.pick)).collect();
        assert_eq!(got, vec![("topic:empty".to_owned(), true), ("stray:-tmp-kept".to_owned(), false), ("stray:-tmp-old".to_owned(), true)]);
        let _ = std::fs::remove_dir_all(&s.data_dir);
    }

    #[test]
    fn 적용하면_휴지통으로_옮기고_기록을_남긴다() {
        let s = scene("apply");
        let dups = Found { dups: vec![Dup { folder: "f1".into(), keep: "a".into(), drop: "b".into(), why: String::new() }], moves: Vec::new() };
        let removed = std::cell::RefCell::new(Vec::new());
        let ids = ["topic:empty", "stray:-tmp-kept", "dup:f1/b", "topic:full", "stray:../x"].map(str::to_owned);
        let (done, failed) = apply(&s, &dups, &ids, 7, |folder, file| {
            removed.borrow_mut().push(format!("{folder}/{file}"));
            Ok(())
        }, |_, _, _| Ok(()));
        assert_eq!((done, failed.len()), (3, 0), "{failed:?}");
        assert_eq!(*removed.borrow(), vec!["f1/b".to_owned()]);
        let trash = s.data_dir.join("memory-trash/tidy-7");
        assert!(trash.join("memory/-tmp-kept/a.md").is_file() && trash.join("memory/empty/MEMORY.md").is_file());
        assert!(!s.data_dir.join("memory/empty").exists() && !s.data_dir.join("memory/-tmp-kept").exists());
        // 작업 폴더와 고르지 않은 것은 그대로다.
        assert!(s.data_dir.join("w/empty").is_dir() && s.data_dir.join("memory/-tmp-old").is_dir() && s.data_dir.join("memory/full/a.md").is_file());
        let keys: Vec<String> = crate::drawer::load(&s.data_dir).drawers.into_iter().map(|d| d.key).collect();
        assert_eq!(keys, ["full", "busy", "picked", "filed", "files"]);
        assert!(crate::drawer::load(&s.data_dir).layers.len() == 1);
        let log = std::fs::read_to_string(trash.join("log.txt")).unwrap();
        assert!(log.contains("주제 뺌: empty") && log.contains("-tmp-kept") && log.contains("f1/b.md"), "{log}");
        assert!(std::fs::read_to_string(trash.join(crate::drawer::FILE)).unwrap().contains("\"empty\""));
        let _ = std::fs::remove_dir_all(&s.data_dir);
    }

    #[test]
    fn 되돌리면_폴더와_주제가_제자리로_온다() {
        let s = scene("undo");
        assert_eq!(last(&s.data_dir), None);
        let dups = Found { dups: vec![Dup { folder: "f1".into(), keep: "a".into(), drop: "b".into(), why: String::new() }], moves: Vec::new() };
        let ids = ["topic:empty", "stray:-tmp-kept", "dup:f1/b"].map(str::to_owned);
        assert_eq!(apply(&s, &dups, &ids, 7, |_, _| Ok(()), |_, _, _| Ok(())).0, 3);
        assert_eq!(last(&s.data_dir), Some(TidyLast { stamp: 7, count: 3 }));
        // 그 사이 같은 이름의 빈 폴더가 다시 생겨도 되돌린다.
        std::fs::create_dir_all(s.data_dir.join("memory/empty")).unwrap();

        let restored = std::cell::RefCell::new(Vec::new());
        let (done, failed) = undo(&s.data_dir, 7, |folder, file| {
            restored.borrow_mut().push(format!("{folder}/{file}"));
            Ok(())
        }, |_, _, _| Ok(()));
        assert_eq!((done, failed.len()), (3, 0), "{failed:?}");
        assert_eq!(*restored.borrow(), vec!["f1/b".to_owned()]);
        assert!(s.data_dir.join("memory/-tmp-kept/a.md").is_file() && s.data_dir.join("memory/empty/MEMORY.md").is_file());
        let keys: Vec<String> = crate::drawer::load(&s.data_dir).drawers.into_iter().map(|d| d.key).collect();
        assert_eq!(keys, ["empty", "full", "busy", "picked", "filed", "files"]);
        // 한 번 되돌린 정리는 다시 나오지 않고, 기록은 남는다.
        assert_eq!(last(&s.data_dir), None);
        assert!(s.data_dir.join("memory-trash/tidy-7/log.undone.txt").is_file());
        assert_eq!(undo(&s.data_dir, 7, |_, _| Ok(()), |_, _, _| Ok(())).0, 0);
        let _ = std::fs::remove_dir_all(&s.data_dir);
    }

    #[test]
    fn 되돌리다_막힌_것만_기록에_남는다() {
        let s = scene("undo-fail");
        let ids = ["topic:empty", "stray:-tmp-kept"].map(str::to_owned);
        assert_eq!(apply(&s, &Found::default(), &ids, 9, |_, _| Ok(()), |_, _, _| Ok(())).0, 2);
        // 같은 이름의 폴더에 무언가 들어 있으면 덮어쓰지 않는다.
        std::fs::create_dir_all(s.data_dir.join("memory/-tmp-kept")).unwrap();
        std::fs::write(s.data_dir.join("memory/-tmp-kept/new.md"), "n").unwrap();
        let (done, failed) = undo(&s.data_dir, 9, |_, _| Ok(()), |_, _, _| Ok(()));
        assert_eq!((done, failed.len()), (1, 1), "{failed:?}");
        assert!(s.data_dir.join("memory-trash/tidy-9/memory/-tmp-kept/a.md").is_file());
        assert_eq!(last(&s.data_dir), Some(TidyLast { stamp: 9, count: 1 }));
        // 기록 밖의 경로는 옮기지 않는다.
        std::fs::write(s.data_dir.join("memory-trash/tidy-9/log.txt"), format!("폴더 옮김: /tmp/x -> {}\n", s.data_dir.join("memory/full").display())).unwrap();
        assert_eq!(undo(&s.data_dir, 9, |_, _| Ok(()), |_, _, _| Ok(())), (0, vec!["full: 휴지통에 폴더가 없어요".to_owned()]));
        assert!(s.data_dir.join("memory/full/a.md").is_file());
        let _ = std::fs::remove_dir_all(&s.data_dir);
    }

    #[test]
    fn 겹친_기억_답은_있는_파일만_받는다() {
        let s = scene("dup");
        let prompt = dup_prompt(&s.folders).unwrap();
        assert!(prompt.contains("## folder: f1") && prompt.contains("- a | 가 |"), "{prompt}");
        assert!(dup_prompt(&[]).is_none());
        let answer = "```json\n[{\"folder\":\"f1\",\"keep\":\"a\",\"drop\":\"b\",\"why\":\"같은 규칙\"},{\"folder\":\"f1\",\"keep\":\"a\",\"drop\":\"zz\"},{\"folder\":\"f9\",\"keep\":\"a\",\"drop\":\"b\"},{\"folder\":\"f1\",\"keep\":\"c\",\"drop\":\"c\"}]\n```";
        let dups = parse_dups(answer, &s.folders).unwrap();
        assert_eq!(dups, vec![Dup { folder: "f1".into(), keep: "a".into(), drop: "b".into(), why: "같은 규칙".into() }]);
        assert!(parse_dups("[]", &s.folders).unwrap().is_empty() && parse_dups("없어요", &s.folders).is_err());
        let got = items(&s, &Found { dups, moves: Vec::new() });
        let dup = got.iter().find(|i| i.kind == "dup").unwrap();
        assert_eq!((dup.id.as_str(), dup.title.as_str(), dup.detail.as_str()), ("dup:f1/b", "나", "주제1 · 「가」와 같음"));
        let _ = std::fs::remove_dir_all(&s.data_dir);
    }

    #[test]
    fn 다른_주제에_맞는_기억은_골라야_옮기고_되돌린다() {
        let mut s = scene("move");
        let folder = |key: &str, name: &str, layer: bool, notes: Vec<MemoryNote>| MemoryFolder { key: key.into(), cwd: String::new(), members: Vec::new(), notes, name: name.into(), description: format!("{name} 설명"), layer };
        s.folders = vec![
            folder("f1", "생활", false, vec![note("a", "가"), note("b", "나"), note("same", "같은 이름")]),
            folder("f2", "집", false, vec![note("same", "이미 있음")]),
            folder("layer:all", "공용", true, vec![note("p", "공용 기억")]),
            folder("-w-out", "", false, vec![note("x", "주제 밖")]),
        ];
        let prompt = move_prompt(&s.folders).unwrap();
        assert!(prompt.contains("## folder: f1 | 주제: 생활 | 생활 설명") && prompt.contains("## folder: f2") && !prompt.contains("layer:all") && !prompt.contains("-w-out"), "{prompt}");
        assert!(move_prompt(&s.folders[..1]).is_none(), "주제가 하나면 묻지 않는다");

        // 없는 파일, 공용 층, 주제 밖 폴더, 같은 폴더, 같은 기억의 두 번째 제안은 받지 않는다.
        let answer = r#"[{"from":"f1","file":"a","to":"f2","why":"집 계약 이야기예요."},{"from":"f1","file":"zz","to":"f2"},{"from":"f1","file":"b","to":"layer:all"},
            {"from":"-w-out","file":"x","to":"f2"},{"from":"f1","file":"b","to":"f1"},{"from":"f1","file":"a","to":"f2"},{"from":"f1","file":"same","to":"f2"}]"#;
        let moves = parse_moves(answer, &s.folders).unwrap();
        assert_eq!(moves.iter().map(|m| m.file.as_str()).collect::<Vec<_>>(), ["a", "same"]);
        assert!(parse_moves("[]", &s.folders).unwrap().is_empty() && parse_moves("없어요", &s.folders).is_err());

        let found = Found { dups: Vec::new(), moves };
        // 받는 주제에 같은 이름이 있으면 제안하지 않는다. 처음에는 골라 두지 않는다.
        let got: Vec<TidyItem> = items(&s, &found).into_iter().filter(|i| i.kind == "move").collect();
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].id.as_str(), got[0].title.as_str(), got[0].detail.as_str(), got[0].pick, got[0].why.as_str()), ("move:f1/a", "가", "생활 → 집", false, "집 계약 이야기예요."));

        let moved = std::cell::RefCell::new(Vec::new());
        let record = |from: &str, file: &str, to: &str| {
            moved.borrow_mut().push(format!("{from}/{file}>{to}"));
            Ok(())
        };
        let (done, failed) = apply(&s, &found, &["move:f1/a".to_owned(), "move:f1/same".to_owned()], 11, |_, _| Ok(()), record);
        assert_eq!((done, failed.len()), (1, 0), "{failed:?}");
        assert_eq!(std::fs::read_to_string(s.data_dir.join("memory-trash/tidy-11/log.txt")).unwrap(), "기억 옮김: f1/a.md -> f2\n");
        assert_eq!(last(&s.data_dir), Some(TidyLast { stamp: 11, count: 1 }));
        // 되돌릴 때는 받은 주제에서 원래 주제로.
        let (done, failed) = undo(&s.data_dir, 11, |_, _| Ok(()), record);
        assert_eq!((done, failed.len()), (1, 0), "{failed:?}");
        assert_eq!(*moved.borrow(), ["f1/a>f2".to_owned(), "f2/a>f1".to_owned()]);
        assert_eq!(last(&s.data_dir), None);
        // 옮기지 못하면 실패로 알린다.
        let (done, failed) = apply(&s, &found, &["move:f1/a".to_owned()], 12, |_, _| Ok(()), |_, _, _| bail!("막힘"));
        assert_eq!((done, failed), (0, vec!["가: 막힘".to_owned()]));
        let _ = std::fs::remove_dir_all(&s.data_dir);
    }
}
