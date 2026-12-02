//! 실험: GPUI 는 이미지를 항상 선형 보간으로 확대한다. 픽셀아트를 또렷하게 그릴 수 있는가?
//!
//! 왼쪽(A)  : 16x16 원본을 그대로 올리고 GPUI 가 확대하게 둔다. 흐려질 것으로 예상.
//! 가운데(B): CPU 에서 최근접 방식으로 미리 정수배 확대해, 화면 실제 픽셀과 1:1 로 올린다.
//! 아래(C)  : B 방식 스프라이트를 매 프레임 실제 픽셀 단위로 움직인다.
//!
//! 240프레임 뒤 out/stats.json 에 배율, 초당 프레임, 각 스프라이트의 실제 픽셀 좌표를 적는다.

use gpui_kit::*;
use image::{Frame, RgbaImage};
use std::{cell::RefCell, collections::HashMap, rc::Rc, sync::Arc, time::Instant};

const SRC: u32 = 16;
/// 논리 픽셀 기준으로 원하는 확대 배수. 실제 배수는 화면 배율을 곱해 정수로 맞춘다.
const ZOOM: f32 = 6.0;
const STATS_FRAME: u32 = 240;

const ART: [&str; 16] = [
    "................",
    ".....hhhhhh.....",
    "....hhhhhhhh....",
    "...hhhhhhhhhh...",
    "...hhsssssshh...",
    "...hsesssseSh...",
    "...ssesssseSs...",
    "...ssssssssss...",
    "....ssmmmmss....",
    ".....ssssss.....",
    "...bbbbwwbbbb...",
    "..bbbbbwwbbbbb..",
    "..sbbbbwwbbbbs..",
    "..sbbbbbbbbbbs..",
    "....pppppppp....",
    "....pp....pp....",
];

fn palette(c: u8) -> [u8; 4] {
    match c {
        b'h' => [0x4a, 0x2f, 0x1e, 0xff],
        b's' => [0xf2, 0xc9, 0xa0, 0xff],
        b'S' => [0xd9, 0xa8, 0x7c, 0xff],
        b'e' => [0x1c, 0x1c, 0x28, 0xff],
        b'm' => [0xc8, 0x4b, 0x4b, 0xff],
        b'b' => [0x2f, 0x6f, 0xd6, 0xff],
        b'w' => [0xf5, 0xf5, 0xf5, 0xff],
        b'p' => [0x30, 0x34, 0x4a, 0xff],
        _ => [0, 0, 0, 0],
    }
}

fn base_sprite() -> RgbaImage {
    let mut img = RgbaImage::new(SRC, SRC);
    for (y, row) in ART.iter().enumerate() {
        for (x, c) in row.bytes().enumerate() {
            img.put_pixel(x as u32, y as u32, image::Rgba(palette(c)));
        }
    }
    img
}

fn upscale_nearest(src: &RgbaImage, k: u32) -> RgbaImage {
    RgbaImage::from_fn(src.width() * k, src.height() * k, |x, y| *src.get_pixel(x / k, y / k))
}

/// GPUI 의 RenderImage 는 BGRA 순서를 기대한다.
fn to_render_image(mut img: RgbaImage) -> Arc<RenderImage> {
    for px in img.pixels_mut() {
        px.0.swap(0, 2);
    }
    Arc::new(RenderImage::new(vec![Frame::new(img)]))
}

struct Spike {
    base: Rc<RgbaImage>,
    raw: Arc<RenderImage>,
    /// 실제 픽셀 배수별로 미리 확대해 둔 이미지.
    scaled: Rc<RefCell<HashMap<u32, Arc<RenderImage>>>>,
    frames: u32,
    started: Instant,
}

impl Spike {
    fn new() -> Self {
        let base = base_sprite();
        Self {
            raw: to_render_image(base.clone()),
            base: Rc::new(base),
            scaled: Rc::new(RefCell::new(HashMap::new())),
            frames: 0,
            started: Instant::now(),
        }
    }
}

impl Render for Spike {
    fn render(&mut self, window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        self.frames += 1;
        window.request_animation_frame();

        let frame = self.frames;
        let fps = frame as f32 / self.started.elapsed().as_secs_f32().max(0.001);
        let scale = window.scale_factor();
        let base = self.base.clone();
        let raw = self.raw.clone();
        let scaled = self.scaled.clone();

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(0x1e2230))
            .text_color(rgb(0xffffff))
            .child(div().p_2().child(format!(
                "배율 {scale:.2} | 프레임 {frame} | 평균 {fps:.1} fps | 왼쪽 A=GPUI 확대, 가운데 B=미리 확대, 아래 C=이동"
            )))
            .child(
                canvas(
                    |_, _, _| {},
                    move |bounds, _, window, _| {
                        let s = window.scale_factor();
                        // 논리 좌표를 실제 픽셀 격자에 맞춘다.
                        let dev = |logical: f32| (logical * s).round();
                        let ox = dev(f32::from(bounds.origin.x));
                        let oy = dev(f32::from(bounds.origin.y));
                        let k = ((ZOOM * s).round() as u32).max(1);
                        let side_dev = (SRC * k) as f32;
                        let rect = |dx: f32, dy: f32| {
                            Bounds::new(
                                point(px((ox + dx) / s), px((oy + dy) / s)),
                                size(px(side_dev / s), px(side_dev / s)),
                            )
                        };

                        window.paint_quad(fill(bounds, rgb(0x2b3140)));

                        let big = scaled
                            .borrow_mut()
                            .entry(k)
                            .or_insert_with(|| to_render_image(upscale_nearest(&base, k)))
                            .clone();

                        let a = rect(dev(40.0), dev(30.0));
                        let b = rect(dev(40.0) + side_dev + dev(60.0), dev(30.0));
                        // C: 한 프레임에 실제 픽셀 2칸씩, 400픽셀 폭을 왕복.
                        let span = 400.0;
                        let t = (frame as f32 * 2.0) % (span * 2.0);
                        let cx_dev = if t < span { t } else { span * 2.0 - t };
                        let c = rect(dev(40.0) + cx_dev, dev(30.0) + side_dev + dev(40.0));

                        let radii = Corners::default();
                        let _ = window.paint_image(a, a, radii, raw.clone(), 0, false);
                        let _ = window.paint_image(b, b, radii, big.clone(), 0, false);
                        let _ = window.paint_image(c, c, radii, big, 0, false);

                        if frame == STATS_FRAME {
                            let r = |q: Bounds<Pixels>| {
                                format!(
                                    "[{},{},{},{}]",
                                    dev(f32::from(q.origin.x)),
                                    dev(f32::from(q.origin.y)),
                                    dev(f32::from(q.size.width)),
                                    dev(f32::from(q.size.height))
                                )
                            };
                            let json = format!(
                                "{{\"scale\":{s},\"k\":{k},\"fps\":{fps:.1},\"a\":{},\"b\":{}}}",
                                r(a),
                                r(b)
                            );
                            let _ = std::fs::create_dir_all("out");
                            let _ = std::fs::write("out/stats.json", json);
                        }
                    },
                )
                .size_full(),
            )
    }
}

fn main() {
    gpui_kit::application().run(|cx: &mut App| {
        gpui_kit::init(cx);
        let bounds = Bounds::centered(None, size(px(760.0), px(420.0)), cx);
        gpui_kit::open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions {
                    title: Some("famtown-sprite-crisp".into()),
                    ..Default::default()
                }),
                ..Default::default()
            },
            cx,
            |_, cx| cx.new(|_| Spike::new()),
        )
        .expect("창을 열지 못함");
        cx.activate(true);
    });
}
