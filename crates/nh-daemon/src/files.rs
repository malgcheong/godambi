//! 파일: 고담비가 쌓아 둔 폴더(작업물·받은 파일·기억·매뉴얼)를 화면에서 폴더째 둘러보게 한다.
//!
//! 화면은 뿌리 하나와 그 안의 경로로 목록을 받고, 글 파일은 본문을 받아 그린다. 그림·영상·HTML 은
//! 데몬이 `/files/<뿌리>/<경로>` 로 내준다(`web` 모듈). 뿌리 밖은 보이지 않는다.
//! 고치지 않는다. 지우는 것은 작업물·받은 파일만, 그 뿌리의 `_지운것/` 으로 옮기는 것까지다.

use anyhow::{Context as _, Result, bail};
use nh_proto::{FileEntry, FileRoot};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 한 폴더에서 보내는 최대 항목 수.
const MAX_ENTRIES: usize = 2000;
/// 화면으로 보내는 글 파일의 최대 크기.
const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// 한 번에 지운 것으로 옮길 수 있는 최대 개수.
pub const MAX_TRASH: usize = 500;
/// 지운 것을 모아 두는 폴더 이름(뿌리 바로 아래).
const TRASH_DIR: &str = crate::reports::TRASH_DIR;
/// 화면에서 지울 수 있는 뿌리. 기억·매뉴얼은 저마다의 화면에서 다룬다.
const TRASHABLE: [&str; 2] = ["reports", "inbox"];

/// 둘러볼 수 있는 뿌리 폴더들: (열쇠, 화면 이름, 폴더).
pub fn roots(data_dir: &Path, reports_dir: &Path) -> Vec<(&'static str, &'static str, PathBuf)> {
    vec![
        ("reports", "보고서", reports_dir.to_path_buf()),
        ("inbox", "받은 파일", crate::inbox::dir(data_dir)),
        ("memory", "기억", data_dir.join("memory")),
        ("manuals", "매뉴얼", data_dir.join("manuals")),
    ]
}

pub fn root_infos(data_dir: &Path, reports_dir: &Path) -> Vec<FileRoot> {
    roots(data_dir, reports_dir)
        .into_iter()
        .map(|(key, name, dir)| FileRoot {
            key: key.into(),
            name: name.into(),
            dir: dir.display().to_string(),
            count: (key == "inbox").then(|| crate::inbox::count(data_dir)),
        })
        .collect()
}

/// 뿌리 `key` 안의 경로 `path`(`/` 로 구분, 빈 글이면 뿌리)를 실제 경로로 바꾼다. 뿌리 밖이면 거절한다.
fn resolve(data_dir: &Path, reports_dir: &Path, key: &str, path: &str) -> Result<PathBuf> {
    let Some((_, _, root)) = roots(data_dir, reports_dir).into_iter().find(|(k, _, _)| *k == key) else {
        bail!("둘러볼 수 없는 폴더예요: `{key}`");
    };
    let relative = Path::new(path);
    let plain = relative.components().all(|c| matches!(c, Component::Normal(_)));
    if !plain || path.split('/').any(|part| part.starts_with('.')) {
        bail!("경로가 올바르지 않아요: `{path}`");
    }
    let full = path.split('/').filter(|p| !p.is_empty()).fold(root.clone(), |dir, part| dir.join(part));
    // 바로가기로 밖을 가리키는 경우까지 막는다. 뿌리가 아직 없으면(처음 실행) 빈 폴더로 본다.
    let Ok(real_root) = root.canonicalize() else {
        if path.is_empty() {
            return Ok(root);
        }
        bail!("없는 경로예요: `{path}`");
    };
    let real = full.canonicalize().with_context(|| format!("없는 경로예요: `{path}`"))?;
    if !real.starts_with(&real_root) {
        bail!("폴더 밖은 볼 수 없어요");
    }
    Ok(real)
}

/// 폴더 하나의 항목들. 숨은 것(`.` 으로 시작)은 뺀다. 폴더 먼저, 그다음 이름 순.
pub fn list(data_dir: &Path, reports_dir: &Path, key: &str, path: &str) -> Result<Vec<FileEntry>> {
    let dir = resolve(data_dir, reports_dir, key, path)?;
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if let Some(found) = entry_of(&entry) {
            out.push(found);
        }
    }
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.cmp(&b.name)));
    out.truncate(MAX_ENTRIES);
    fill_origins(data_dir, key, path, &mut out);
    Ok(out)
}

/// 폴더 항목 하나. 숨은 것과 바로가기는 `None`.
fn entry_of(entry: &std::fs::DirEntry) -> Option<FileEntry> {
    let name = entry.file_name().to_string_lossy().into_owned();
    // 바로가기는 따라가지 않는다(폴더 밖으로 나가거나 제자리를 맴돈다).
    let meta = entry.metadata().ok()?;
    if name.starts_with('.') || meta.file_type().is_symlink() {
        return None;
    }
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
    let (is_dir, items, report, cover) = if meta.is_dir() {
        let mut inside: Vec<String> = std::fs::read_dir(entry.path())
            .map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| !n.starts_with('.')).collect())
            .unwrap_or_default();
        inside.sort();
        let cover = inside.iter().find(|n| is_image(n) && entry.path().join(n).is_file()).cloned();
        (true, Some(u32::try_from(inside.len()).unwrap_or(u32::MAX)), inside.iter().any(|n| n.eq_ignore_ascii_case("index.html")), cover)
    } else {
        (false, None, false, None)
    };
    Some(FileEntry { name, dir: is_dir, size: if is_dir { 0 } else { meta.len() }, modified_ms, items, report, cover, from: None, from_id: None })
}

/// 받은 파일이면 붙인 세션을 채운다. `path` 는 `entries` 의 이름이 기준 삼는 폴더.
fn fill_origins(data_dir: &Path, key: &str, path: &str, entries: &mut [FileEntry]) {
    if key != "inbox" {
        return;
    }
    let origins = crate::inbox::origins(data_dir);
    if origins.is_empty() {
        return;
    }
    let path = path.trim_matches('/');
    for entry in entries.iter_mut().filter(|e| !e.dir) {
        let rel = if path.is_empty() { entry.name.clone() } else { format!("{path}/{}", entry.name) };
        if let Some(origin) = origins.get(&rel) {
            entry.from = Some(origin.name.clone());
            entry.from_id = Some(origin.member_id.clone());
        }
    }
}

/// 폴더 아래의 파일을 폴더를 타고 내려가며 한꺼번에 모은다. 이름은 `path` 기준 경로(`/` 로 구분)다.
/// 새 것부터. 맨 위의 `_` 로 시작하는 폴더(지운 것)는 들어가지 않고 폴더 항목으로 맨 앞에 둔다.
pub fn list_deep(data_dir: &Path, reports_dir: &Path, key: &str, path: &str) -> Result<Vec<FileEntry>> {
    let top = resolve(data_dir, reports_dir, key, path)?;
    let (mut files, mut kept) = (Vec::new(), Vec::new());
    let mut todo = vec![(top, String::new())];
    while let Some((dir, prefix)) = todo.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Some(mut found) = entry_of(&entry) else { continue };
            let inner = if prefix.is_empty() { found.name.clone() } else { format!("{prefix}/{}", found.name) };
            if !found.dir {
                found.name = inner;
                files.push(found);
            } else if prefix.is_empty() && found.name.starts_with('_') {
                kept.push(found);
            } else if inner.split('/').count() < MAX_DEPTH {
                todo.push((entry.path(), inner));
            }
        }
        if files.len() > MAX_ENTRIES * 4 {
            break;
        }
    }
    files.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.cmp(&b.name)));
    files.truncate(MAX_ENTRIES);
    fill_origins(data_dir, key, path, &mut files);
    kept.extend(files);
    Ok(kept)
}

/// 한꺼번에 모을 때 내려가는 폴더 깊이.
const MAX_DEPTH: usize = 6;

/// 작업물·받은 파일의 파일이나 폴더 하나를 그 뿌리의 `_지운것/<같은 경로>` 로 옮긴다. 옮긴 곳을 돌려준다.
/// 같은 이름이 이미 있으면 뒤에 번호를 붙인다. 비게 된 위 폴더는 치운다.
pub fn trash(data_dir: &Path, reports_dir: &Path, key: &str, path: &str) -> Result<PathBuf> {
    if !TRASHABLE.contains(&key) {
        bail!("이 폴더의 것은 여기서 지울 수 없어요");
    }
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        bail!("폴더 전체는 지울 수 없어요");
    }
    if parts[0] == TRASH_DIR {
        bail!("이미 휴지통에 있어요");
    }
    let from = resolve(data_dir, reports_dir, key, path)?;
    let real_root = resolve(data_dir, reports_dir, key, "")?.canonicalize()?;
    // 바로가기를 거친 경로면(실제 자리가 다르면) 옮기지 않는다.
    if from != parts.iter().fold(real_root.clone(), |dir, part| dir.join(part)) {
        bail!("바로가기는 옮기지 않아요: `{path}`");
    }
    let mut to = parts.iter().fold(real_root.join(TRASH_DIR), |dir, part| dir.join(part));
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
    std::fs::rename(&from, &to).with_context(|| format!("옮기지 못했어요: `{path}`"))?;
    // 비게 된 위 폴더(날짜·달 폴더)는 치운다. 무엇이 남아 있으면 remove_dir 가 그대로 둔다.
    if let Some(parent) = from.parent().filter(|p| *p != real_root) {
        let _ = std::fs::remove_dir(parent);
    }
    Ok(to)
}

fn is_image(name: &str) -> bool {
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    matches!(ext.as_deref(), Some("png" | "jpg" | "jpeg" | "webp" | "gif"))
}

/// 글 파일 하나의 본문(UTF-8 이 아닌 곳은 깨진 글자로 바꾼다).
pub fn read(data_dir: &Path, reports_dir: &Path, key: &str, path: &str) -> Result<String> {
    let file = resolve(data_dir, reports_dir, key, path)?;
    let meta = std::fs::metadata(&file)?;
    if !meta.is_file() {
        bail!("파일이 아니에요: `{path}`");
    }
    if meta.len() > MAX_BYTES {
        bail!("너무 커서 보여 줄 수 없어요({} 바이트). 다운로드해서 보세요", meta.len());
    }
    Ok(String::from_utf8_lossy(&std::fs::read(&file)?).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 뿌리_안만_둘러본다() {
        let base = std::env::temp_dir().join(format!("nh-files-{}", uuid::Uuid::new_v4()));
        let (data, reports) = (base.join("data"), base.join("data").join("reports"));
        std::fs::create_dir_all(reports.join("2026-12").join("시안")).unwrap();
        std::fs::write(reports.join("2026-12").join("시안").join("index.html"), "<html>").unwrap();
        std::fs::write(reports.join("2026-12").join("시안").join("a.png"), [1, 2, 3]).unwrap();
        std::fs::write(reports.join("2026-12").join("글.md"), "# 글\n").unwrap();
        std::fs::write(reports.join("2026-12").join(".DS_Store"), "").unwrap();
        std::fs::write(data.join("config.toml"), "secret").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&data, reports.join("2026-12").join("밖")).unwrap();

        assert_eq!(root_infos(&data, &reports).iter().map(|r| r.key.as_str()).collect::<Vec<_>>(), ["reports", "inbox", "memory", "manuals"]);
        let month = list(&data, &reports, "reports", "2026-12").unwrap();
        assert_eq!(month.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["시안", "글.md"], "폴더 먼저, 숨은 것과 바로가기는 뺀다");
        assert!(month[0].dir && month[0].report && month[0].items == Some(2));
        assert_eq!(month[0].cover.as_deref(), Some("a.png"), "폴더 안 첫 그림이 표지다");
        assert_eq!((month[1].dir, month[1].size), (false, 6));
        assert_eq!(list(&data, &reports, "reports", "").unwrap().len(), 1);
        assert!(list(&data, &reports, "memory", "").unwrap().is_empty(), "아직 없는 뿌리는 빈 폴더");
        assert_eq!(read(&data, &reports, "reports", "2026-12/글.md").unwrap(), "# 글\n");

        for bad in ["..", "../config.toml", "2026-12/../../config.toml", "/etc/passwd", "2026-12/.DS_Store", "2026-12/밖/config.toml", "없음"] {
            assert!(list(&data, &reports, "reports", bad).is_err() || read(&data, &reports, "reports", bad).is_err(), "{bad}");
            assert!(read(&data, &reports, "reports", bad).is_err(), "{bad}");
        }
        assert!(list(&data, &reports, "data", "").is_err(), "모르는 뿌리");
        assert!(read(&data, &reports, "reports", "2026-12").is_err(), "폴더는 읽지 않는다");
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn 한꺼번에_모으고_지운_것으로_옮긴다() {
        let base = std::env::temp_dir().join(format!("nh-files-trash-{}", uuid::Uuid::new_v4()));
        let (data, reports) = (base.join("data"), base.join("data").join("reports"));
        let inbox = data.join("inbox");
        std::fs::create_dir_all(inbox.join("2026-12-01")).unwrap();
        std::fs::create_dir_all(inbox.join("2026-12-02")).unwrap();
        std::fs::create_dir_all(reports.join("2026-12").join("시안")).unwrap();
        std::fs::write(inbox.join("2026-12-01").join("a.png"), [1]).unwrap();
        std::fs::write(inbox.join("2026-12-02").join("b.png"), [1, 2]).unwrap();
        std::fs::write(inbox.join("2026-12-02").join("c.txt"), "c").unwrap();
        std::fs::write(reports.join("2026-12").join("시안").join("index.html"), "<html>").unwrap();
        std::fs::write(data.join("config.toml"), "secret").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(data.join("config.toml"), inbox.join("2026-12-02").join("밖.toml")).unwrap();

        let names = |v: Vec<FileEntry>| v.into_iter().map(|e| e.name).collect::<std::collections::BTreeSet<_>>();
        let all = list_deep(&data, &reports, "inbox", "").unwrap();
        assert!(all.iter().all(|e| !e.dir));
        assert_eq!(names(all), ["2026-12-01/a.png", "2026-12-02/b.png", "2026-12-02/c.txt"].map(String::from).into(), "바로가기는 뺀다");

        // 파일 하나: 같은 경로로 지운 것에 간다. 남은 것이 있으면 날짜 폴더는 그대로.
        let to = trash(&data, &reports, "inbox", "2026-12-02/b.png").unwrap();
        assert!(to.ends_with("_지운것/2026-12-02/b.png") && to.is_file());
        assert!(inbox.join("2026-12-02").join("c.txt").is_file());
        // 같은 이름을 또 지우면 번호가 붙는다.
        std::fs::write(inbox.join("2026-12-02").join("b.png"), [9]).unwrap();
        assert!(trash(&data, &reports, "inbox", "2026-12-02/b.png").unwrap().ends_with("_지운것/2026-12-02/b-2.png"));
        // 마지막 파일을 지우면 빈 날짜 폴더도 사라진다.
        trash(&data, &reports, "inbox", "2026-12-01/a.png").unwrap();
        assert!(!inbox.join("2026-12-01").exists());
        // 폴더째(HTML 리포트 폴더).
        let to = trash(&data, &reports, "reports", "2026-12/시안").unwrap();
        assert!(to.join("index.html").is_file() && !reports.join("2026-12").exists());

        // 지운 것은 맨 앞의 폴더로만 보이고, 그 안은 모으지 않는다.
        let after = list_deep(&data, &reports, "inbox", "").unwrap();
        assert_eq!(after.iter().map(|e| (e.name.as_str(), e.dir)).collect::<Vec<_>>(), [("_지운것", true), ("2026-12-02/c.txt", false)]);

        for (root, bad) in [
            ("inbox", ""),
            ("inbox", "_지운것"),
            ("inbox", "_지운것/2026-12-02/b.png"),
            ("inbox", "../config.toml"),
            ("inbox", "2026-12-02/없음.png"),
            ("inbox", "2026-12-02/밖.toml"),
            ("memory", "MEMORY.md"),
            ("manuals", "a.md"),
            ("data", "config.toml"),
        ] {
            assert!(trash(&data, &reports, root, bad).is_err(), "{root} {bad}");
        }
        assert!(data.join("config.toml").is_file());
        std::fs::remove_dir_all(&base).ok();
    }
}
