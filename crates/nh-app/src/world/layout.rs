//! 지도를 판 안에 어떻게 놓을지: 실제 픽셀 기준 정수 배수와 위치.
//!
//! 모든 값은 실제(장치) 픽셀이다. 논리 좌표로 바꾸는 일은 그리는 쪽이 한다.

/// 판 안에서 지도가 놓이는 자리.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Placement {
    /// 원본 1픽셀이 실제 픽셀 몇 칸인가.
    pub zoom: u32,
    /// 지도 왼쪽 위의 실제 픽셀 좌표(판이 놓인 좌표계 그대로).
    pub origin_x: i32,
    pub origin_y: i32,
}

/// 지도 전체가 판에 들어가는 가장 큰 정수 배수. 아무리 작아도 1.
pub fn fit_zoom(panel_w: u32, panel_h: u32, map_w: u32, map_h: u32) -> u32 {
    if map_w == 0 || map_h == 0 {
        return 1;
    }
    (panel_w / map_w).min(panel_h / map_h).max(1)
}

/// 지도를 판 가운데에 놓는다. 배수 1에서도 넘치면 양쪽이 똑같이 잘린다.
pub fn place(panel_x: i32, panel_y: i32, panel_w: u32, panel_h: u32, map_w: u32, map_h: u32) -> Placement {
    let zoom = fit_zoom(panel_w, panel_h, map_w, map_h);
    let center = |start: i32, panel: u32, map: u32| start + (panel as i32 - (map * zoom) as i32).div_euclid(2);
    Placement { zoom, origin_x: center(panel_x, panel_w, map_w), origin_y: center(panel_y, panel_h, map_h) }
}

impl Placement {
    /// 지도 좌표(원본 픽셀, 소수 가능)를 실제 픽셀로. 움직임이 실제 픽셀 단위로 매끄럽도록 반올림한다.
    pub fn to_device(&self, map_x: f32, map_y: f32) -> (i32, i32) {
        let zoom = self.zoom as f32;
        (self.origin_x + (map_x * zoom).round() as i32, self.origin_y + (map_y * zoom).round() as i32)
    }

    /// 실제 픽셀을 지도 좌표로.
    pub fn to_map(&self, device_x: f32, device_y: f32) -> (f32, f32) {
        let zoom = self.zoom as f32;
        ((device_x - self.origin_x as f32) / zoom, (device_y - self.origin_y as f32) / zoom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 배수는_들어가는_가장_큰_정수다() {
        // 320x224 지도.
        assert_eq!(fit_zoom(1000, 800, 320, 224), 3);
        assert_eq!(fit_zoom(960, 672, 320, 224), 3);
        assert_eq!(fit_zoom(959, 672, 320, 224), 2);
        assert_eq!(fit_zoom(2000, 500, 320, 224), 2);
        assert_eq!(fit_zoom(100, 100, 320, 224), 1);
        assert_eq!(fit_zoom(100, 100, 0, 0), 1);
    }

    #[test]
    fn 지도는_가운데에_놓인다() {
        let placement = place(10, 20, 1000, 800, 320, 224);
        assert_eq!(placement, Placement { zoom: 3, origin_x: 10 + 20, origin_y: 20 + 64 });
        let cramped = place(0, 0, 100, 100, 320, 224);
        assert_eq!((cramped.zoom, cramped.origin_x, cramped.origin_y), (1, -110, -62));
    }

    #[test]
    fn 좌표를_오가도_제자리다() {
        let placement = Placement { zoom: 4, origin_x: 7, origin_y: -3 };
        assert_eq!(placement.to_device(10.0, 5.0), (47, 17));
        // 소수 위치는 실제 픽셀로 반올림된다.
        assert_eq!(placement.to_device(10.3, 5.6), (48, 19));
        assert_eq!(placement.to_map(47.0, 17.0), (10.0, 5.0));
    }
}
