//! 파일: 고담비가 쌓아 둔 폴더(작업물·받은 파일·기억·매뉴얼)를 화면에서 폴더째 둘러보게 한다.
//!
//! 화면은 뿌리 하나와 그 안의 경로로 목록을 받고, 글 파일은 본문을 받아 그린다. 그림·영상·HTML 은
//! 데몬이 `/files/<뿌리>/<경로>` 로 내준다(`web` 모듈). 뿌리 밖은 보이지 않는다. 고치거나 지우지 않는다.

use anyhow::{Context as _, Result, bail};
use nh_proto::{FileEntry, FileRoot};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 한 폴더에서 보내는 최대 항목 수.
const MAX_ENTRIES: usize = 2000;
/// 화면으로 보내는 글 파일의 최대 크기.
const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// 둘러볼 수 있는 뿌리 폴더들: (열쇠, 화면 이름, 폴더).
pub fn roots(data_dir: &Path, reports_dir: &Path) -> Vec<(&'static str, &'static str, PathBuf)> {
    vec![
        ("reports", "작업물", reports_dir.to_path_buf()),
        ("inbox", "받은 파일", crate::inbox::dir(data_dir)),
        ("memory", "기억", data_dir.join("memory")),
        ("manuals", "매뉴얼", data_dir.join("manuals")),
    ]
}

pub fn root_infos(data_dir: &Path, reports_dir: &Path) -> Vec<FileRoot> {
    roots(data_dir, reports_dir)
        .into_iter()
        .map(|(key, name, dir)| FileRoot { key: key.into(), name: name.into(), dir: dir.display().to_string() })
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
        let name = entry.file_name().to_string_lossy().into_owned();
        // 바로가기는 따라가지 않는다(폴더 밖으로 나가거나 제자리를 맴돈다).
        let Ok(meta) = entry.metadata() else { continue };
        if name.starts_with('.') || meta.file_type().is_symlink() {
            continue;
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
        out.push(FileEntry { name, dir: is_dir, size: if is_dir { 0 } else { meta.len() }, modified_ms, items, report, cover });
    }
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.cmp(&b.name)));
    out.truncate(MAX_ENTRIES);
    Ok(out)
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
        bail!("너무 커서 보여 줄 수 없어요({} 바이트). 내려받아서 보세요", meta.len());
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
}
