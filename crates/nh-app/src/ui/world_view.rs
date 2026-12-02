//! 월드 뷰: 지도와 아바타를 그린다. 판단은 모두 `world::sim` 이 하고 여기는 그리기만 한다.
//!
//! 매 프레임 다시 그리므로 채팅과는 별개의 뷰다. 픽셀아트 규칙(`docs/gpui-pixel-art.md`):
//! CPU 에서 실제 픽셀 기준 정수배로 미리 키우고, 실제 픽셀 격자에 1:1 로 올린다.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::PathBuf,
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

use gpui_kit::component::{ActiveTheme as _, h_flex, v_flex};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use image::{Frame, RgbaImage};

use crate::world::{
    assets,
    layout::{self, Placement},
    map::WorldMap,
    sheet::{FrameRef, Sheet, SheetLibrary},
    sim::{ActorInput, ActorView, Bubble, BubbleTone, Sim, hit_test},
};

/// 에셋을 찾지 못했을 때 다시 찾아보는 간격.
const RETRY_EVERY: Duration = Duration::from_secs(2);
/// 창이 가려졌다 돌아왔을 때 한꺼번에 흐르지 않도록 한 프레임에 흘리는 시간의 상한.
const MAX_FRAME_SECS: f32 = 0.1;
/// 검증용: 이 환경 변수에 경로를 주면 1초마다 배치와 아바타 사각형을 JSON 으로 적는다.
const STATS_ENV: &str = "NH_WORLD_STATS";

const PANEL_BG: u32 = 0x14161f;
/// 고른 구성원의 이름표와 발밑 테 색.
const SELECTED_COLOR: u32 = 0xffe27a;
const TAG_WIDTH: f32 = 200.0;
const BUBBLE_WIDTH: f32 = 260.0;
const BUBBLE_HEIGHT: f32 = 44.0;

/// 월드에서 아바타를 눌렀다.
#[derive(Debug, Clone)]
pub enum WorldEvent {
    Selected(String),
}

/// 최근접 방식으로 정수배 확대.
fn upscale_nearest(source: &RgbaImage, zoom: u32) -> RgbaImage {
    RgbaImage::from_fn(source.width() * zoom, source.height() * zoom, |x, y| *source.get_pixel(x / zoom, y / zoom))
}

/// GPUI 의 RenderImage 는 BGRA 순서를 기대한다.
fn to_render_image(mut image: RgbaImage) -> Arc<RenderImage> {
    for pixel in image.pixels_mut() {
        pixel.0.swap(0, 2);
    }
    Arc::new(RenderImage::new(vec![Frame::new(image)]))
}

/// 배수 하나에 대해 미리 키워 둔 그림들. 배수가 바뀌면 통째로 버린다.
#[derive(Default)]
struct ImageCache {
    zoom: u32,
    under: Option<Arc<RenderImage>>,
    above: Option<Arc<RenderImage>>,
    /// (아바타 폴더, 프레임) 마다 한 장. 시트에서 잘라 그리지 않는다.
    frames: HashMap<(String, FrameRef), Arc<RenderImage>>,
}

impl ImageCache {
    fn reset(&mut self, zoom: u32, window: &mut Window) {
        let old = std::mem::take(self);
        for image in old.under.into_iter().chain(old.above).chain(old.frames.into_values()) {
            let _ = window.drop_image(image);
        }
        self.zoom = zoom;
    }
}

struct Loaded {
    map: Arc<WorldMap>,
    sheets: SheetLibrary,
    sim: Sim,
    /// 위 층에 그릴 것이 하나라도 있는가.
    has_above: bool,
}

enum Stage {
    Missing { message: String, retry_at: Instant },
    Ready(Loaded),
}

/// 마지막으로 그린 프레임의 배치. 말풍선 위치와 클릭 판정에 쓴다.
#[derive(Clone, Copy)]
struct FrameLayout {
    scale: f32,
    /// 판 왼쪽 위의 창 안 논리 좌표.
    panel_x: f32,
    panel_y: f32,
    placement: Placement,
}

/// 한 프레임에 그릴 아바타 한 명.
struct Sprite {
    view: ActorView,
    dir: String,
    sheet: Arc<Sheet>,
    frame: FrameRef,
    selected: bool,
}

pub struct WorldView {
    stage: Stage,
    inputs: Vec<ActorInput>,
    selected: Option<String>,
    last_frame: Option<Instant>,
    cache: Rc<RefCell<ImageCache>>,
    layout: Rc<Cell<Option<FrameLayout>>>,
    stats_path: Option<PathBuf>,
    stats_at: Rc<Cell<Option<Instant>>>,
    /// 지금까지 그린 프레임 수(검증용 기록에만 쓴다).
    frames: u64,
}

impl EventEmitter<WorldEvent> for WorldView {}

fn load() -> Result<Loaded, String> {
    let dir = assets::find_assets_dir().ok_or_else(|| {
        format!("에셋 폴더를 찾지 못했습니다. assets/world/home.tmx 를 두거나 {} 로 알려 주세요", assets::ASSETS_ENV)
    })?;
    let map = WorldMap::load(&assets::map_path(&dir)).map_err(|err| format!("{err:#}"))?;
    let sheets = SheetLibrary::open(&assets::avatars_dir(&dir)).map_err(|err| format!("{err:#}"))?;
    let has_above = map.above.pixels().any(|pixel| pixel.0[3] != 0);
    Ok(Loaded { map: Arc::new(map), sheets, sim: Sim::new(), has_above })
}

impl WorldView {
    pub fn new(_cx: &mut Context<Self>) -> Self {
        let mut view = Self {
            stage: Stage::Missing { message: String::new(), retry_at: Instant::now() },
            inputs: Vec::new(),
            selected: None,
            last_frame: None,
            cache: Rc::new(RefCell::new(ImageCache::default())),
            layout: Rc::new(Cell::new(None)),
            stats_path: std::env::var_os(STATS_ENV).filter(|v| !v.is_empty()).map(PathBuf::from),
            stats_at: Rc::new(Cell::new(None)),
            frames: 0,
        };
        view.try_load();
        view
    }

    fn try_load(&mut self) {
        match load() {
            Ok(mut loaded) => {
                loaded.sim.set_inputs(&loaded.map, &self.inputs);
                self.stage = Stage::Ready(loaded);
            }
            Err(message) => self.stage = Stage::Missing { message, retry_at: Instant::now() + RETRY_EVERY },
        }
    }

    /// 채팅 쪽 모델이 바뀔 때마다 불린다.
    pub fn set_state(&mut self, inputs: Vec<ActorInput>, selected: Option<String>) {
        self.selected = selected;
        if let Stage::Ready(loaded) = &mut self.stage {
            loaded.sim.set_inputs(&loaded.map, &inputs);
        }
        self.inputs = inputs;
    }

    fn on_mouse_down(&mut self, event: &MouseDownEvent, cx: &mut Context<Self>) {
        let (Stage::Ready(loaded), Some(layout)) = (&mut self.stage, self.layout.get()) else {
            return;
        };
        let device_x = f32::from(event.position.x) * layout.scale;
        let device_y = f32::from(event.position.y) * layout.scale;
        let (x, y) = layout.placement.to_map(device_x, device_y);
        let views = loaded.sim.views();
        let sheets = &mut loaded.sheets;
        let frames: HashMap<String, (u32, u32, i32, i32)> = views
            .iter()
            .filter_map(|view| {
                let (_, sheet) = sheets.sheet_for(&view.id, view.index)?;
                Some((view.id.clone(), (sheet.frame_w, sheet.frame_h, sheet.anchor.0, sheet.anchor.1)))
            })
            .collect();
        if let Some(hit) = hit_test(&views, |view| frames.get(&view.id).copied(), x, y) {
            self.selected = Some(hit.id.clone());
            cx.emit(WorldEvent::Selected(hit.id.clone()));
            cx.notify();
        }
    }

    /// 이번 프레임에 그릴 아바타. 발이 위쪽에 있는 것부터(뒤에 있는 것부터) 그린다.
    fn sprites(&mut self) -> Vec<Sprite> {
        let Stage::Ready(loaded) = &mut self.stage else {
            return Vec::new();
        };
        let mut sprites: Vec<Sprite> = loaded
            .sim
            .views()
            .into_iter()
            .filter_map(|view| {
                let (dir, sheet) = loaded.sheets.sheet_for(&view.id, view.index)?;
                let frame = sheet.frame_at(&view.animation, view.elapsed);
                let selected = self.selected.as_deref() == Some(view.id.as_str());
                Some(Sprite { view, dir, sheet, frame, selected })
            })
            .collect();
        sprites.sort_by(|a, b| a.view.y.total_cmp(&b.view.y));
        sprites
    }

    /// 이름표와 말풍선. 앞 프레임의 배치를 쓴다(매 프레임 그리므로 한 프레임 늦어도 티가 나지 않는다).
    fn overlays(&self, sprites: &[Sprite], now: f64, cx: &App) -> Vec<AnyElement> {
        let Some(layout) = self.layout.get() else {
            return Vec::new();
        };
        let theme = cx.theme();
        let (tag_bg, tag_fg) = (theme.background.opacity(0.78), theme.foreground);
        let zoom = layout.placement.zoom as f32;
        let mut elements = Vec::new();
        for sprite in sprites {
            let (feet_x, feet_y) = layout.placement.to_device(sprite.view.x, sprite.view.y);
            // 실제 픽셀을 판 안의 논리 좌표로.
            let x = feet_x as f32 / layout.scale - layout.panel_x;
            let feet = feet_y as f32 / layout.scale - layout.panel_y;
            let foot_room = (sprite.sheet.frame_h as i32 - sprite.sheet.anchor.1) as f32 * zoom / layout.scale;
            let head = feet - sprite.sheet.anchor.1 as f32 * zoom / layout.scale;

            elements.push(
                h_flex()
                    .absolute()
                    .left(px(x - TAG_WIDTH / 2.0))
                    .top(px(feet + foot_room + 2.0))
                    .w(px(TAG_WIDTH))
                    .justify_center()
                    .child(
                        div()
                            .px_1p5()
                            .rounded_sm()
                            .text_xs()
                            .map(|this| {
                                if sprite.selected {
                                    this.bg(rgb(SELECTED_COLOR)).text_color(rgb(0x1c1c28)).font_weight(FontWeight::BOLD)
                                } else {
                                    this.bg(tag_bg).text_color(tag_fg)
                                }
                            })
                            .child(sprite.view.name.clone()),
                    )
                    .into_any_element(),
            );

            if let Some(bubble) = &sprite.view.bubble {
                // 승인 대기는 위아래로 흔들어 눈에 띄게 한다.
                let bob = if bubble.bob { ((now * 7.0).sin() as f32) * 4.0 } else { 0.0 };
                elements.push(
                    v_flex()
                        .absolute()
                        .left(px(x - BUBBLE_WIDTH / 2.0))
                        .top(px(head - BUBBLE_HEIGHT - 2.0 + bob))
                        .w(px(BUBBLE_WIDTH))
                        .h(px(BUBBLE_HEIGHT))
                        .justify_end()
                        .items_center()
                        .child(render_bubble(bubble))
                        .into_any_element(),
                );
            }
        }
        elements
    }
}

fn render_bubble(bubble: &Bubble) -> impl IntoElement {
    let (bg, fg): (Hsla, Hsla) = match bubble.tone {
        BubbleTone::Normal => (rgb(0xf4f1e8).into(), rgb(0x1c1c28).into()),
        BubbleTone::Alert => (rgb(0xf5a524).into(), rgb(0x1c1c28).into()),
        BubbleTone::Error => (rgb(0xd9363e).into(), rgb(0xffffff).into()),
    };
    div()
        .max_w_full()
        .px_2()
        .py_0p5()
        .rounded_md()
        .bg(bg)
        .text_color(fg)
        .text_xs()
        .whitespace_nowrap()
        .overflow_hidden()
        .when(bubble.tone != BubbleTone::Normal, |this| this.font_weight(FontWeight::BOLD).border_1().border_color(fg.opacity(0.5)))
        .when(bubble.tone == BubbleTone::Alert, |this| this.px_3().text_base())
        .child(bubble.text.clone())
}

/// 실제 픽셀 사각형을 논리 좌표로.
fn device_rect(x: i32, y: i32, width: u32, height: u32, scale: f32) -> Bounds<Pixels> {
    Bounds::new(
        point(px(x as f32 / scale), px(y as f32 / scale)),
        size(px(width as f32 / scale), px(height as f32 / scale)),
    )
}

impl Render for WorldView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        window.request_animation_frame();

        let now = Instant::now();
        let dt = self.last_frame.map_or(0.0, |last| (now - last).as_secs_f32().min(MAX_FRAME_SECS));
        self.last_frame = Some(now);
        self.frames += 1;
        let frames = self.frames;

        if let Stage::Missing { retry_at, .. } = &self.stage
            && now >= *retry_at
        {
            self.try_load();
        }
        let (map, has_above, sim_now) = match &mut self.stage {
            Stage::Ready(loaded) => {
                loaded.sim.tick(&loaded.map, dt);
                (loaded.map.clone(), loaded.has_above, loaded.sim.now())
            }
            Stage::Missing { message, .. } => {
                self.layout.set(None);
                return div()
                    .size_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .p_6()
                    .bg(rgb(PANEL_BG))
                    .text_sm()
                    .text_color(cx.theme().muted_foreground)
                    .child(format!("지도를 불러오지 못했습니다 · {message}"))
                    .into_any_element();
            }
        };

        let sprites = self.sprites();
        let overlays = self.overlays(&sprites, sim_now, cx);
        let cache = self.cache.clone();
        let layout_cell = self.layout.clone();
        let stats_path = self.stats_path.clone();
        let stats_at = self.stats_at.clone();

        let scene = canvas(
            |_, _, _| {},
            move |bounds, _, window, _| {
                let scale = window.scale_factor();
                // 판을 실제 픽셀 격자에 맞춘다.
                let panel_x = (f32::from(bounds.origin.x) * scale).round() as i32;
                let panel_y = (f32::from(bounds.origin.y) * scale).round() as i32;
                let panel_w = (f32::from(bounds.size.width) * scale).floor().max(0.0) as u32;
                let panel_h = (f32::from(bounds.size.height) * scale).floor().max(0.0) as u32;
                let (map_w, map_h) = map.pixel_size();
                let placement = layout::place(panel_x, panel_y, panel_w, panel_h, map_w, map_h);
                let zoom = placement.zoom;
                layout_cell.set(Some(FrameLayout {
                    scale,
                    panel_x: f32::from(bounds.origin.x),
                    panel_y: f32::from(bounds.origin.y),
                    placement,
                }));

                let mut cache = cache.borrow_mut();
                if cache.zoom != zoom {
                    cache.reset(zoom, window);
                }
                let no_radius = Corners::default();
                let map_rect = device_rect(placement.origin_x, placement.origin_y, map_w * zoom, map_h * zoom, scale);

                let under =
                    cache.under.get_or_insert_with(|| to_render_image(upscale_nearest(&map.under, zoom))).clone();
                let _ = window.paint_image(map_rect, map_rect, no_radius, under, 0, false);

                let mut rects = Vec::new();
                for sprite in &sprites {
                    let (feet_x, feet_y) = placement.to_device(sprite.view.x, sprite.view.y);
                    let sheet = &sprite.sheet;
                    let left = feet_x - sheet.anchor.0 * zoom as i32;
                    let top = feet_y - sheet.anchor.1 * zoom as i32;
                    let (width, height) = (sheet.frame_w * zoom, sheet.frame_h * zoom);

                    // 발밑 그림자. 고른 구성원은 밝은 테를 두른다.
                    let shadow_w = width * 3 / 4;
                    let shadow_h = (zoom * 4).max(2);
                    let shadow = device_rect(
                        feet_x - (shadow_w / 2) as i32,
                        feet_y - (shadow_h / 2) as i32,
                        shadow_w,
                        shadow_h,
                        scale,
                    );
                    let radius = px(shadow_h as f32 / scale / 2.0);
                    let mut quad = fill(shadow, gpui_kit::black().opacity(0.28)).corner_radii(radius);
                    if sprite.selected {
                        quad = quad.border_widths(px((zoom as f32 / scale).max(1.0))).border_color(rgb(SELECTED_COLOR));
                    }
                    window.paint_quad(quad);

                    let image = cache
                        .frames
                        .entry((sprite.dir.clone(), sprite.frame))
                        .or_insert_with(|| to_render_image(upscale_nearest(&sheet.frame_image(sprite.frame), zoom)))
                        .clone();
                    let rect = device_rect(left, top, width, height, scale);
                    let _ = window.paint_image(rect, rect, no_radius, image, 0, false);
                    rects.push((sprite.view.id.clone(), sprite.view.animation.clone(), left, top, width, height));
                }

                if has_above {
                    let above =
                        cache.above.get_or_insert_with(|| to_render_image(upscale_nearest(&map.above, zoom))).clone();
                    let _ = window.paint_image(map_rect, map_rect, no_radius, above, 0, false);
                }

                if let Some(path) = &stats_path
                    && stats_at.get().is_none_or(|at| at.elapsed() >= Duration::from_secs(1))
                {
                    stats_at.set(Some(Instant::now()));
                    let avatars: Vec<serde_json::Value> = rects
                        .iter()
                        .map(|(id, animation, x, y, w, h)| {
                            serde_json::json!({"id": id, "animation": animation, "rect": [x, y, w, h]})
                        })
                        .collect();
                    let stats = serde_json::json!({
                        "frames": frames,
                        "sim_secs": sim_now,
                        "scale": scale,
                        "zoom": zoom,
                        "map": [placement.origin_x, placement.origin_y, map_w * zoom, map_h * zoom],
                        "panel": [panel_x, panel_y, panel_w, panel_h],
                        "avatars": avatars,
                    });
                    let _ = std::fs::write(path, stats.to_string());
                }
            },
        )
        .absolute()
        .size_full();

        div()
            .id("world")
            .relative()
            .size_full()
            .overflow_hidden()
            .bg(rgb(PANEL_BG))
            .on_mouse_down(MouseButton::Left, cx.listener(|this, event: &MouseDownEvent, _, cx| this.on_mouse_down(event, cx)))
            .child(scene)
            .children(overlays)
            .into_any_element()
    }
}
