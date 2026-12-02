//! 아바타 스프라이트 시트: `sheet.png` + `sheet.json`.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{Context as _, bail, ensure};
use image::RgbaImage;
use serde::Deserialize;

/// 다른 동작이 없을 때 대신 쓰는 동작. 시트에 반드시 있어야 한다.
pub const FALLBACK_ANIMATION: &str = "idle_down";

const DEFAULT_PREFIX: &str = "default-";

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Animation {
    /// 시트에서 몇 번째 줄인가.
    pub row: u32,
    /// 프레임 수. 왼쪽부터 차례로 놓인다.
    pub frames: u32,
    /// 초당 프레임.
    pub fps: f32,
}

#[derive(Debug, Deserialize)]
struct SheetSpec {
    frame_w: u32,
    frame_h: u32,
    anchor: [i32; 2],
    animations: HashMap<String, Animation>,
}

/// 시트 안의 프레임 한 칸.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FrameRef {
    pub col: u32,
    pub row: u32,
}

#[derive(Debug)]
pub struct Sheet {
    pub frame_w: u32,
    pub frame_h: u32,
    /// 프레임 안에서 발이 놓이는 점. 이 점이 아바타의 지도 위치에 온다.
    pub anchor: (i32, i32),
    animations: HashMap<String, Animation>,
    image: RgbaImage,
}

impl Sheet {
    pub fn from_parts(spec_json: &str, image: RgbaImage) -> anyhow::Result<Self> {
        let spec: SheetSpec = serde_json::from_str(spec_json).context("sheet.json 을 해석하지 못함")?;
        ensure!(spec.frame_w > 0 && spec.frame_h > 0, "프레임 크기가 0 입니다");
        ensure!(
            spec.animations.contains_key(FALLBACK_ANIMATION),
            "`{FALLBACK_ANIMATION}` 동작이 없습니다"
        );
        for (name, animation) in &spec.animations {
            ensure!(animation.frames > 0, "`{name}` 동작의 프레임이 0 개입니다");
            ensure!(animation.fps.is_finite() && animation.fps >= 0.0, "`{name}` 동작의 fps 가 이상합니다");
            let right = animation.frames * spec.frame_w;
            let bottom = (animation.row + 1) * spec.frame_h;
            ensure!(
                right <= image.width() && bottom <= image.height(),
                "`{name}` 동작이 그림({}x{}) 밖으로 나갑니다",
                image.width(),
                image.height()
            );
        }
        Ok(Self {
            frame_w: spec.frame_w,
            frame_h: spec.frame_h,
            anchor: (spec.anchor[0], spec.anchor[1]),
            animations: spec.animations,
            image,
        })
    }

    pub fn load(dir: &Path) -> anyhow::Result<Self> {
        let spec_path = dir.join("sheet.json");
        let image_path = dir.join("sheet.png");
        let spec = std::fs::read_to_string(&spec_path).with_context(|| format!("{} 을 읽지 못함", spec_path.display()))?;
        let image = image::open(&image_path).with_context(|| format!("{} 을 읽지 못함", image_path.display()))?;
        Self::from_parts(&spec, image.into_rgba8()).with_context(|| format!("시트 {}", dir.display()))
    }

    /// 이름의 동작. 없으면 `idle_down`.
    pub fn animation(&self, name: &str) -> Animation {
        self.animations.get(name).or_else(|| self.animations.get(FALLBACK_ANIMATION)).copied().unwrap_or(Animation {
            row: 0,
            frames: 1,
            fps: 0.0,
        })
    }

    /// 동작을 시작한 지 `elapsed` 초가 지났을 때 보일 프레임.
    pub fn frame_at(&self, name: &str, elapsed: f64) -> FrameRef {
        let animation = self.animation(name);
        let step = (elapsed.max(0.0) * animation.fps as f64).floor() as u64;
        FrameRef { col: (step % animation.frames as u64) as u32, row: animation.row }
    }

    /// 프레임 한 칸을 잘라 낸다.
    pub fn frame_image(&self, frame: FrameRef) -> RgbaImage {
        image::imageops::crop_imm(&self.image, frame.col * self.frame_w, frame.row * self.frame_h, self.frame_w, self.frame_h)
            .to_image()
    }
}

/// 구성원이 쓸 아바타 폴더를 고른다. 아이디와 이름이 같은 폴더가 있으면 그것,
/// 없으면 `default-*` 폴더들 가운데 `index` 번째(돌아가며).
pub fn pick_avatar_dir<'a>(dirs: &'a [String], member_id: &str, index: usize) -> Option<&'a str> {
    if let Some(own) = dirs.iter().find(|dir| dir.as_str() == member_id) {
        return Some(own);
    }
    let mut defaults: Vec<&str> = dirs.iter().map(String::as_str).filter(|dir| dir.starts_with(DEFAULT_PREFIX)).collect();
    // default-2 가 default-10 보다 앞에 오도록 숫자로 견준다.
    defaults.sort_by_key(|dir| (dir[DEFAULT_PREFIX.len()..].parse::<u32>().unwrap_or(u32::MAX), *dir));
    (!defaults.is_empty()).then(|| defaults[index % defaults.len()])
}

/// 아바타 폴더 묶음. 시트는 처음 쓸 때 읽어 둔다.
pub struct SheetLibrary {
    root: PathBuf,
    dirs: Vec<String>,
    /// 읽기에 실패한 폴더는 `None` 으로 적어 다시 읽지 않는다.
    loaded: HashMap<String, Option<Arc<Sheet>>>,
}

impl SheetLibrary {
    pub fn open(root: &Path) -> anyhow::Result<Self> {
        let mut dirs = Vec::new();
        for entry in std::fs::read_dir(root).with_context(|| format!("{} 을 열지 못함", root.display()))? {
            let entry = entry?;
            if entry.file_type()?.is_dir()
                && let Some(name) = entry.file_name().to_str()
            {
                dirs.push(name.to_string());
            }
        }
        if dirs.is_empty() {
            bail!("{} 에 아바타 폴더가 없습니다", root.display());
        }
        dirs.sort();
        Ok(Self { root: root.to_path_buf(), dirs, loaded: HashMap::new() })
    }

    /// 구성원의 시트. 고른 폴더를 읽지 못하면 다른 기본 폴더로 넘어가지 않고 `None`.
    pub fn sheet_for(&mut self, member_id: &str, index: usize) -> Option<(String, Arc<Sheet>)> {
        let dir = pick_avatar_dir(&self.dirs, member_id, index)?.to_string();
        let root = &self.root;
        let sheet = self
            .loaded
            .entry(dir.clone())
            .or_insert_with(|| match Sheet::load(&root.join(&dir)) {
                Ok(sheet) => Some(Arc::new(sheet)),
                Err(err) => {
                    eprintln!("[nh-app] 아바타를 읽지 못함: {err:#}");
                    None
                }
            })
            .clone()?;
        Some((dir, sheet))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: &str = r#"{
        "frame_w": 4, "frame_h": 6, "anchor": [2, 5],
        "animations": {
            "idle_down": {"row": 0, "frames": 2, "fps": 2},
            "walk_left": {"row": 1, "frames": 4, "fps": 8}
        }
    }"#;

    fn sheet() -> Sheet {
        // 칸마다 색이 다른 16x12 그림: 빨강 = 열, 초록 = 줄.
        let image = RgbaImage::from_fn(16, 12, |x, y| image::Rgba([(x / 4) as u8, (y / 6) as u8, 0, 255]));
        Sheet::from_parts(SPEC, image).unwrap()
    }

    #[test]
    fn 프레임은_시간에_따라_돌아간다() {
        let sheet = sheet();
        assert_eq!(sheet.anchor, (2, 5));
        assert_eq!(sheet.frame_at("idle_down", 0.0), FrameRef { col: 0, row: 0 });
        assert_eq!(sheet.frame_at("idle_down", 0.49), FrameRef { col: 0, row: 0 });
        assert_eq!(sheet.frame_at("idle_down", 0.5), FrameRef { col: 1, row: 0 });
        assert_eq!(sheet.frame_at("idle_down", 1.0), FrameRef { col: 0, row: 0 });
        assert_eq!(sheet.frame_at("walk_left", 0.3), FrameRef { col: 2, row: 1 });
        assert_eq!(sheet.frame_at("walk_left", -1.0), FrameRef { col: 0, row: 1 });
    }

    #[test]
    fn 없는_동작은_기본_동작으로_떨어진다() {
        let sheet = sheet();
        assert_eq!(sheet.animation("sleep"), sheet.animation(FALLBACK_ANIMATION));
        assert_eq!(sheet.frame_at("sleep", 0.6), FrameRef { col: 1, row: 0 });
    }

    #[test]
    fn 프레임을_정확한_칸에서_잘라_낸다() {
        let sheet = sheet();
        let frame = sheet.frame_image(FrameRef { col: 3, row: 1 });
        assert_eq!(frame.dimensions(), (4, 6));
        assert!(frame.pixels().all(|pixel| pixel.0 == [3, 1, 0, 255]));
    }

    #[test]
    fn 잘못된_시트는_거절한다() {
        let image = || RgbaImage::new(16, 12);
        let no_idle = r#"{"frame_w":4,"frame_h":6,"anchor":[2,5],"animations":{"walk_left":{"row":0,"frames":1,"fps":1}}}"#;
        assert!(Sheet::from_parts(no_idle, image()).is_err());
        let too_wide = r#"{"frame_w":4,"frame_h":6,"anchor":[2,5],"animations":{"idle_down":{"row":0,"frames":5,"fps":1}}}"#;
        assert!(Sheet::from_parts(too_wide, image()).is_err());
        let too_low = r#"{"frame_w":4,"frame_h":6,"anchor":[2,5],"animations":{"idle_down":{"row":2,"frames":1,"fps":1}}}"#;
        assert!(Sheet::from_parts(too_low, image()).is_err());
        assert!(Sheet::from_parts("{}", image()).is_err());
    }

    #[test]
    fn 아바타_폴더_고르기() {
        let dirs: Vec<String> =
            ["default-10", "default-0", "mom", "default-2", "extra"].iter().map(|s| s.to_string()).collect();
        assert_eq!(pick_avatar_dir(&dirs, "mom", 5), Some("mom"));
        // 기본 폴더는 숫자 순서로 돌아가며 쓴다.
        assert_eq!(pick_avatar_dir(&dirs, "dad", 0), Some("default-0"));
        assert_eq!(pick_avatar_dir(&dirs, "dad", 1), Some("default-2"));
        assert_eq!(pick_avatar_dir(&dirs, "dad", 2), Some("default-10"));
        assert_eq!(pick_avatar_dir(&dirs, "dad", 3), Some("default-0"));
        assert_eq!(pick_avatar_dir(&["extra".to_string()], "dad", 0), None);
    }
}
