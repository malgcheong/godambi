<div align="center">

<img src="assets/logo.svg" width="112" alt="고담비 로고">

# 고담비 GoDambi

**AI 코딩 에이전트 여럿을 한 체육관에 모아 두고, 한 화면에서 지켜보고 일을 시킵니다.**

[![Release](https://img.shields.io/github/v/release/malgcheong/godambi?color=f5c400&label=release)](https://github.com/malgcheong/godambi/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-2b2b2b)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20iPhone-2b2b2b)
![Rust](https://img.shields.io/badge/Rust-1.85%2B-b7410e?logo=rust&logoColor=white)

[웹사이트](https://godambi.dev) · [받기](#-빠른-시작) · [사용 안내](docs/guide.md) · [English](README.en.md)

<img src="assets/readme/s-route.jpg" alt="체육관에서 일하는 세션들과 채팅 화면" width="860">

</div>

## ✨ 무엇을 하나

Claude Code(원하면 Codex CLI) 세션 여러 개를 「구성원」으로 둡니다. 구성원들은 3D 체육관에서 일하고 쉬고, 오른쪽에서 한 명씩 골라 대화합니다.

- 🏊 **한눈에 보는 체육관**: 누가 일하고 누가 쉬는지, 지금 무슨 툴을 쓰는지 방에서 바로 보입니다.
- 📮 **시키기 한 칸**: 아래 칸에 할 일을 쓰면 알맞은 세션으로 보내고, 맞는 세션이 없으면 새로 만듭니다.
- 🤝 **구성원끼리 일 넘기기**: `dambi assign` 으로 서로 일을 맡기고 결과를 돌려받습니다. 저장소 일은 worktree 를 따로 떠 줍니다.
- 🧠 **기억과 매뉴얼**: 주제마다 기억이 쌓이고, 자주 하는 일은 매뉴얼로 남겨 다음 세션이 그대로 따릅니다.
- ♻️ **끊기지 않는 대화**: 컨텍스트가 차면 인계서를 받아 새 세션으로 갈아 끼웁니다. 채팅은 그대로 이어집니다.
- 📱 **아이폰 승인**: 셸 명령 승인을 아이폰 알림으로 받아 밖에서도 허용하거나 거절합니다.

<table>
  <tr>
    <td><img src="assets/readme/s-chat.jpg" alt="채팅"></td>
    <td><img src="assets/readme/s-notes.jpg" alt="노트"></td>
    <td><img src="assets/readme/s-remote.jpg" alt="원격 승인"></td>
  </tr>
</table>

## 🚀 빠른 시작

**macOS 앱**: [Releases](https://github.com/malgcheong/godambi/releases/latest) 에서 `.dmg` 를 받아 응용 프로그램 폴더로 끌어 놓습니다. Apple 공증을 받은 앱입니다.

**macOS · Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/malgcheong/godambi/main/install.sh | bash
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/malgcheong/godambi/main/install.ps1 | iex
```

띄우면 브라우저(또는 앱 창)로 `http://127.0.0.1:47610/` 이 열립니다. 「설정 → AI 연결」 에서 Claude Code 가 「연결됨」 인지 보고, 아래 칸에 첫 일을 시켜 보세요.

> **준비물**: 로그인된 [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 2.1.280 이상. Codex CLI 는 선택입니다.
> 소스에서 빌드하려면 Rust 1.85+ 와 Node 22 가 필요합니다 → [사용 안내](docs/guide.md#소스에서--macos--linux)

> [!WARNING]
> 구성원 하나하나가 실제 CLI 프로세스이고, 작업 폴더에서 셸 명령을 실행하고 파일을 고칩니다.
> 셸 명령은 기본으로 화면에서 승인을 받아야 실행됩니다. 「묻지 않고 허용」(`session_approval = "auto"`)은 믿을 수 있는 폴더에서만 켜세요.
> 구성원이 일하는 만큼 각 서비스의 구독 사용량(또는 API 비용)을 씁니다.

## 🧩 구성

```
crates/nh-daemon   감독자 데몬: 세션 관리·기록·일 넘기기·WebSocket (127.0.0.1 에만 열림)
crates/nh-cli      dambi 명령: 구성원이 팀을 보고 일을 넘길 때 부름
crates/nh-app      Windows 창 껍데기 (화면은 web/world 가 그림)
web/world          3D 체육관 (three.js)
ios/               아이폰 앱 (원격 보기·승인)
```

설정 파일, 데이터 폴더, 다른 기기에서 열기, 검증·릴리스 방법은 **[사용 안내](docs/guide.md)** 에 있습니다.

## 🛠️ 개발

```sh
git clone https://github.com/malgcheong/godambi.git && cd godambi
./run.sh --build                                  # 빌드하고 띄움 (처음 10분쯤)
cargo test -p nh-proto -p nh-daemon -p nh-cli     # CI 와 같은 시험
```

커밋 규칙은 [CONTRIBUTING.md](CONTRIBUTING.md) 를 봅니다.

## ✍️ 코드 서명 정책 (Code signing policy)

Windows 묶음은 SignPath Foundation 의 오픈소스 무료 서명을 받으려고 준비 중입니다.
승인되면: Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- 이 저장소의 GitHub Actions([release.yml](.github/workflows/release.yml))가 태그된 소스로 빌드한 실행 파일만 서명합니다.
- 커밋·검토: [malgcheong](https://github.com/malgcheong) / 서명 승인(매번): [malgcheong](https://github.com/malgcheong)
- 개인정보: 이 프로그램은 사용자나 설치·운영하는 사람이 요청하지 않는 한 어떤 정보도 다른 네트워크 시스템으로 보내지 않습니다.
  데몬은 127.0.0.1 에만 열립니다. 직접 고른 에이전트 CLI(Claude Code, Codex)는 각 회사의 약관에 따라 그 회사와 통신하고,
  아이폰 알림 중계기는 휴대폰을 짝지었을 때만 씁니다. → [개인정보 처리방침](https://godambi.dev/privacy)

## 📄 라이선스

코드는 [MIT](LICENSE) 입니다. 「고담비」·「GoDambi」 이름, 로고·앱 아이콘, 캐릭터 모델은 MIT 에 들어가지 않습니다.
갈래(fork)를 내놓을 때는 다른 이름과 아이콘을 써 주세요 → [TRADEMARKS.md](TRADEMARKS.md), [ASSETS-LICENSE.md](ASSETS-LICENSE.md)
