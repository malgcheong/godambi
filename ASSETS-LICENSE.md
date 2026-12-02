# Assets not covered by the MIT license

The MIT license in `LICENSE` applies to the source code. The files below are **not** MIT licensed.

## Go Dambi logo and icons — all rights reserved

Copyright (c) 2026 NCW. All rights reserved.

You may keep these files in an unmodified copy of this repository and run them as part of Go Dambi.
You may not reuse, modify, or redistribute them in other projects, forks, or products without written permission.
See `TRADEMARKS.md`.

| Files | What |
|---|---|
| `assets/brand/godambi-logo-sheet.png`, `assets/brand/godambi-app-icon.png` | Go Dambi logo sheet and app icon (sources of the icons) |
| `assets/logo.svg`, `assets/logo-full.svg`, `assets/app.ico` | Go Dambi logo |
| `web/world/public/icon.svg`, `web/world/public/icon-192.png`, `web/world/public/icon-512.png`, `web/world/public/icon-maskable-512.png`, `web/world/public/apple-touch-icon.png` | App icons |

## Animal character models — no license granted

| Files | What |
|---|---|
| `web/world/public/otter-*.glb`, `web/world/public/penguin-*.glb`, `web/world/public/redpanda-*.glb`, `web/world/public/polarbear-*.glb`, `web/world/public/dambi-*.glb`, `web/world/public/dodo-*.glb`, `web/world/public/girl-*.glb` | Character models |

These models were generated with Tripo AI and then rigged and edited by the author. They are not MIT licensed, and the author
grants no license to use them outside an unmodified copy of Go Dambi. Tripo AI's terms of service may also apply to them.
Each file says so in its glTF `asset` metadata (`generator`, `copyright`, `extras.aiGenerated`); keep that metadata when
editing a model (`python3 tools/mark_tripo_glb.py <file.glb>` puts it back after a Blender export).

Without the `.glb` files the app still works and draws ghost characters instead.

## Third-party marks

`web/world/public/brands/*.svg` are the logos of Anthropic (Claude) and OpenAI, taken from
LobeHub Icons (MIT). They are trademarks of their owners and are used only to show which tool a session runs on.
See `web/world/public/brands/README.md`.

---

**한국어 요약.** 로고·앱 아이콘은 MIT 가 아니라 「모든 권리 보유」 다. 동물 캐릭터 모델도 MIT 가 아니고, 고담비를 그대로 돌리는 것 말고는
쓰도록 허락하지 않는다(Tripo AI 로 만든 뒤 뼈대를 넣고 고친 것이라 Tripo 약관도 따른다). 이 저장소를 그대로 받아 고담비로 돌리는 것은
괜찮지만, 다른 프로젝트·갈래·상품에 쓰거나 고쳐 쓰려면 허락이 필요하다. 모델 파일 안에 「Tripo AI 로 만듦」 표시가 있고(Tripo 약관 3.2 조),
Blender 로 다시 저장하면 지워지니 `tools/mark_tripo_glb.py` 로 되살린다. `.glb` 가 없으면 동물 대신 유령으로 그린다.
`brands/` 의 Claude·OpenAI 로고는 각 회사의 상표다.
