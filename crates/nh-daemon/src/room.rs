//! 방 꾸미기로 저장한 배치(`<데이터>/room.json`).
//!
//! 모양(가구 목록, 색)은 화면이 정하고 화면이 읽는다. 데몬은 JSON 객체인지와 크기만 보고 그대로 둔다.
//! 웹 서버가 `/room.json` 으로 내준다([`crate::web`]).

use anyhow::{Context, Result, bail};
use std::path::{Path, PathBuf};

const FILE: &str = "room.json";
/// 가구 수백 개도 넉넉히 들어가는 크기. 이보다 크면 잘못 보낸 것으로 본다.
const MAX_BYTES: usize = 512 * 1024;

pub fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

/// 배치를 저장한다. `None` 이면 지워서 기본 배치로 돌아가게 한다.
pub fn save(data_dir: &Path, layout: Option<&str>) -> Result<()> {
    let target = path(data_dir);
    let Some(text) = layout else {
        match std::fs::remove_file(&target) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e).context("방 배치 파일을 지우지 못했어요"),
        }
    };
    if text.len() > MAX_BYTES {
        bail!("방 배치가 너무 커요({}KB, 최대 {}KB)", text.len() / 1024, MAX_BYTES / 1024);
    }
    let value: serde_json::Value = serde_json::from_str(text).context("방 배치가 JSON 이 아니에요")?;
    if !value.is_object() {
        bail!("방 배치는 JSON 객체여야 해요");
    }
    // 쓰다 끊겨도 반쪽 파일이 남지 않게 옆에 쓰고 바꿔 끼운다.
    let temp = target.with_extension("json.tmp");
    std::fs::write(&temp, serde_json::to_vec_pretty(&value)?).context("방 배치를 쓰지 못했어요")?;
    std::fs::rename(&temp, &target).context("방 배치를 바꿔 끼우지 못했어요")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nh-room-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn 저장하고_지운다() {
        let dir = scratch();
        save(&dir, Some(r#"{"version":1,"base":"office","furniture":[]}"#)).unwrap();
        let read: serde_json::Value = serde_json::from_slice(&std::fs::read(path(&dir)).unwrap()).unwrap();
        assert_eq!(read["base"], "office");
        save(&dir, None).unwrap();
        assert!(!path(&dir).exists());
        // 없는 파일을 또 지워도 괜찮다.
        save(&dir, None).unwrap();
    }

    #[test]
    fn 객체가_아니면_받지_않는다() {
        let dir = scratch();
        assert!(save(&dir, Some("[1,2]")).is_err());
        assert!(save(&dir, Some("not json")).is_err());
        assert!(!path(&dir).exists());
    }
}
