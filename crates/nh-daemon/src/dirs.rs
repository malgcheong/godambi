//! 설정 창의 작업 폴더 고르기: 한 폴더 바로 아래의 폴더 이름을 준다.
//!
//! 화면은 웹 페이지라 브라우저의 폴더 고르기 창으로는 절대 경로를 알 수 없다. 그래서 데몬이 폴더를 한 칸씩 보여 준다.
//! 폴더 이름만 보내고 파일은 보내지 않는다. 숨김 폴더(`.` 으로 시작)는 뺀다.

use std::path::{Path, PathBuf};

/// 한 번에 보내는 폴더 수의 끝(node_modules 같은 큰 폴더에서 화면이 무거워지지 않게).
const MAX_DIRS: usize = 400;

fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

/// `~`·`~/…` 를 집 폴더로 푼다. 비어 있으면 집 폴더.
fn expand(path: Option<&str>, home: &Path) -> PathBuf {
    match path.map(str::trim).filter(|p| !p.is_empty()) {
        None => home.to_path_buf(),
        Some("~") => home.to_path_buf(),
        Some(p) => match p.strip_prefix("~/") {
            Some(rest) => home.join(rest),
            None => PathBuf::from(p),
        },
    }
}

/// 답 [`nh_proto::ServerMsg::Dirs`] 을 만든다.
pub fn list(path: Option<&str>) -> nh_proto::ServerMsg {
    let home = home_dir();
    list_in(path, &home)
}

fn list_in(path: Option<&str>, home: &Path) -> nh_proto::ServerMsg {
    let want = expand(path, home);
    let shown = |p: &Path| p.to_string_lossy().into_owned();
    let fail = |p: &Path, problem: String| nh_proto::ServerMsg::Dirs {
        path: shown(p),
        parent: p.parent().map(shown),
        home: shown(home),
        dirs: Vec::new(),
        problem: Some(problem),
    };
    if !want.is_absolute() {
        return fail(&want, "절대 경로가 아니에요".into());
    }
    // 심링크(workspace 같은)는 풀지 않고 사용자가 고른 경로 그대로 보여 준다.
    let entries = match std::fs::read_dir(&want) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return fail(&want, "없는 폴더예요".into()),
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => return fail(&want, "열어 볼 권한이 없어요".into()),
        Err(e) => return fail(&want, format!("열지 못했어요: {e}")),
    };
    let mut dirs: Vec<String> = entries
        .flatten()
        .filter(|e| std::fs::metadata(e.path()).map(|m| m.is_dir()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| !name.starts_with('.'))
        .collect();
    dirs.sort_by_key(|name| name.to_lowercase());
    dirs.truncate(MAX_DIRS);
    nh_proto::ServerMsg::Dirs { path: shown(&want), parent: want.parent().map(shown), home: shown(home), dirs, problem: None }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 폴더만_숨김_빼고_이름_차례로_준다() {
        let root = std::env::temp_dir().join(format!("nh-dirs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for d in ["b", "A", ".git", "c/d"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("file.txt"), "x").unwrap();
        let nh_proto::ServerMsg::Dirs { path, parent, dirs, problem, .. } = list_in(Some(root.to_str().unwrap()), &root) else { panic!() };
        assert_eq!(dirs, vec!["A", "b", "c"]);
        assert_eq!(problem, None);
        assert_eq!(path, root.to_string_lossy());
        assert_eq!(parent, root.parent().map(|p| p.to_string_lossy().into_owned()));
        // `~` 는 집 폴더, 비우면 집 폴더.
        let nh_proto::ServerMsg::Dirs { dirs, .. } = list_in(Some("~/c"), &root) else { panic!() };
        assert_eq!(dirs, vec!["d"]);
        let nh_proto::ServerMsg::Dirs { path, .. } = list_in(None, &root) else { panic!() };
        assert_eq!(path, root.to_string_lossy());
        let nh_proto::ServerMsg::Dirs { problem, .. } = list_in(Some(root.join("없음").to_str().unwrap()), &root) else { panic!() };
        assert_eq!(problem.as_deref(), Some("없는 폴더예요"));
        let nh_proto::ServerMsg::Dirs { problem, .. } = list_in(Some("상대/경로"), &root) else { panic!() };
        assert_eq!(problem.as_deref(), Some("절대 경로가 아니에요"));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
