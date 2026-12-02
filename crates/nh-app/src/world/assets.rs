//! 에셋 폴더 찾기.

use std::path::{Path, PathBuf};

/// 에셋 폴더를 직접 가리키는 환경 변수.
pub const ASSETS_ENV: &str = "NH_ASSETS_DIR";

const MAP_FILE: &str = "world/home.tmx";

/// 지도 파일 경로.
pub fn map_path(assets: &Path) -> PathBuf {
    assets.join(MAP_FILE)
}

pub fn avatars_dir(assets: &Path) -> PathBuf {
    assets.join("avatars")
}

/// 환경 변수가 있으면 그것을, 없으면 실행 파일 폴더에서 위로 올라가며
/// `assets/world/home.tmx` 가 있는 폴더를 찾는다.
pub fn find_assets_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os(ASSETS_ENV).filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let exe = std::env::current_exe().ok()?;
    search_upward(exe.parent()?)
}

pub(crate) fn search_upward(start: &Path) -> Option<PathBuf> {
    start.ancestors().map(|dir| dir.join("assets")).find(|assets| map_path(assets).is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 위로_올라가며_에셋_폴더를_찾는다() {
        let root = std::env::temp_dir().join(format!("nh-assets-test-{}", std::process::id()));
        let deep = root.join("target").join("debug");
        std::fs::create_dir_all(&deep).unwrap();
        assert_eq!(search_upward(&deep).filter(|found| found.starts_with(&root)), None);

        std::fs::create_dir_all(root.join("assets").join("world")).unwrap();
        std::fs::write(root.join("assets").join("world").join("home.tmx"), "<map/>").unwrap();
        assert_eq!(search_upward(&deep), Some(root.join("assets")));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
