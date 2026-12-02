# GPUI 픽셀아트 렌더링 — 실측 기록

- 실측일: 2026-11-17, gpui-kit 0.10.0 (gpui-pre 0.3.12), Rust 1.100.0, Windows 11, 화면 배율 150%
- 도구: `spikes/sprite-crisp` (앱) + `spikes/sprite-crisp/verify.py` (창 캡처 후 색 개수로 판정)

## 결론

GPUI 는 이미지를 항상 선형 보간으로 확대하지만, **CPU 에서 미리 정수배로 키워 실제 픽셀과 1:1 로 올리면 또렷하게 나온다.** 가장 까다로운 150% 배율에서 확인했다.

| 방식 | 144x144 영역의 서로 다른 색 수 | 판정 |
|---|---|---|
| A. 16x16 원본을 GPUI 가 확대 | 1,041 | 흐림 |
| B. 최근접으로 미리 9배 확대 후 1:1 | 9 (원본 8색 + 배경) | 또렷함 |

- 움직이는 스프라이트(C)도 실제 픽셀 단위로 좌표를 맞추면 또렷하다.
- 디버그 빌드에서 매 프레임 다시 그려 평균 59 fps (모니터 주사율에 맞춰짐).
- 첫 빌드 5분 34초, 이후 증분 빌드 약 13초.

## 지켜야 할 규칙

1. **확대 배수는 실제 픽셀 기준 정수로 정한다.** `k = round(원하는 논리 배수 × 화면 배율)`. 150% 에서 논리 6배는 실제 9배가 된다.
2. **그릴 크기와 위치를 실제 픽셀 격자에 맞춘다.** 논리 좌표 = 실제 픽셀 정수 ÷ 화면 배율.
3. **배수별로 확대본을 캐시한다.** 창이 다른 배율의 모니터로 옮겨 가면 새 배수로 다시 만든다.
4. **프레임마다 이미지를 따로 올린다.** 한 시트에서 잘라 그리면 이웃 프레임과 색이 번질 수 있다.
5. `RenderImage` 는 BGRA 순서를 기대한다. RGBA 에서 R 과 B 를 바꿔 넣는다.

## 쓰는 API (gpui-pre 0.3.12 소스에서 확인)

- 진입: `gpui_kit::application().run(|cx| { gpui_kit::init(cx); gpui_kit::open_window(opts, cx, |_, cx| cx.new(..)) })`
- 그리기: `canvas(prepaint, paint)` 안에서 `window.paint_quad(fill(bounds, color))`, `window.paint_image(bounds, image_bounds, corner_radii, Arc<RenderImage>, frame_index, grayscale)`
- 이미지 만들기: `RenderImage::new(vec![image::Frame::new(rgba_image)])`
- 배율: `window.scale_factor()`, 매 프레임 갱신: `window.request_animation_frame()`

## 아직 확인하지 않은 것

- Mac (레티나 2배)
- 배율이 다른 모니터 사이로 창을 옮길 때
- 타일 수천 장을 그릴 때의 프레임 수 (배경은 한 장으로 구워 올릴 계획)
