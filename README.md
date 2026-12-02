# 고담비 (Go Dambi)

<img src="assets/logo.svg" width="96" alt="고담비 로고">

> **English summary.** A personal tool that runs several coding agents (Claude Code, and optionally Codex CLI)
> as sessions and lets you watch and direct them from one screen: a 3D room where they work and rest, plus a chat with
> each one. Type a task into the bottom bar and it goes to the matching session, or a new one is created. Every session
> is a real CLI process that runs shell commands and edits files in its working folder. Shell commands ask for approval
> in the UI by default, including for sessions created from the bottom bar (`session_approval` in `config.toml`).
> Needs at least one logged-in agent CLI (Claude Code 2.1.280+ recommended); building from source needs Rust 1.85+ and Node 22.
> Start with `./run.sh` (macOS/Linux) or `./run.ps1` (Windows), or grab a bundle from Releases.
> The UI and docs are in Korean. The code is MIT licensed; the name, logo, and character models are not (see `TRADEMARKS.md`).

AI 코딩 에이전트(Claude Code, 원하면 Codex CLI) 여러 개를 구성원으로 두고, 한 화면에서 지켜보고 지시하는 개인 도구.
왼쪽은 구성원들이 일하고 쉬는 3D 방, 오른쪽은 고른 구성원과의 채팅이다. 아래 「시키기」 칸에 할 일을 쓰면 알맞은 세션으로 보내고,
맞는 세션이 없으면 새로 만든다.

> [!WARNING]
> 구성원 하나하나가 실제 CLI 프로세스(`claude`, `codex`)이고, 작업 폴더에서 셸 명령을 실행하고 파일을 고친다.
> - **승인**의 기본값은 "화면에서 물어보기" 다. 「시키기」 칸이 새로 만드는 세션도 같다. 셸 명령 같은 툴 실행은 화면의 승인 카드에서
>   허용해야 진행된다. 작업 폴더 안의 파일 편집과 `ls` 처럼 읽기만 하는 명령은 묻지 않고 실행된다(Claude Code 의 `acceptEdits` 와 같은 결).
> - 구성원 설정에서 "묻지 않고 허용" 으로 바꾸거나 `config.toml` 에 `session_approval = "auto"` 를 적으면
>   그 구성원(세션)은 **확인 없이 아무 명령이나 실행한다**. 믿을 수 있는 폴더에서, 결과를 감당할 수 있을 때만 켠다.
> - 구성원이 일하는 만큼 각 서비스의 구독 사용량(또는 API 비용)을 쓴다.

## 준비물

| 무엇 | 버전 | 비고 |
|---|---|---|
| Claude Code (`claude`) | **2.1.280 이상** | 기본 엔진. 로그인돼 있어야 한다. 낮은 버전은 기본 모델 목록에서 "does not support this model" 오류가 난다. `claude --version` 으로 확인, `claude update` 로 올린다 |
| Codex CLI (`codex`) | 선택 | 구성원마다 엔진으로 고를 수 있다. 화면의 「설정」 → 「AI 연결」 에서 설치·로그인 버튼으로 깔 수 있다(npm 이 있어야 한다). |
| Rust | 1.85 이상 (edition 2024) | 소스에서 빌드할 때만 |
| Node.js | 22 권장 (20.19 이상) | 소스에서 빌드할 때만 |

운영체제: macOS, Linux, Windows. 화면은 브라우저로 연다(Windows 는 창 껍데기 `sudal-app` 도 있다).

## 구성

| 위치 | 역할 |
|---|---|
| `crates/nh-proto` | 데몬과 화면이 주고받는 메시지 계약 |
| `crates/nh-daemon` | 감독자 데몬. `claude` 프로세스 관리, 기록 저장, 일 넘기기, 세션 교체, WebSocket 서버(127.0.0.1) |
| `crates/nh-app` | 창 껍데기(GPUI). 창 전체가 WebView 하나이고 화면은 `web/world` 가 그린다. 옛 GPUI 화면은 `NH_UI=classic` 으로만 뜬다 |
| `crates/nh-cli` | `sudal` 명령. 구성원(에이전트)이 팀을 보고 일을 넘길 때 부른다 |
| `web/world` | 3D 방(three.js). 데몬이 같은 포트로 내준다 |

## 실행

### 한 줄로 설치 (가장 빠름)

터미널에 한 줄을 붙여 넣으면 이 컴퓨터에 맞는 최신 묶음을 받아 체크섬을 확인하고, 풀어서 띄운다.
다시 돌리면 최신 묶음으로 바꾼다(데이터 폴더와 로그는 그대로 둔다).

```sh
# macOS / Linux — ~/.godambi 에 풀고 ./run.sh 로 띄운다
curl -fsSL https://raw.githubusercontent.com/malgcheong/sudal-gym/main/install.sh | bash
```

```powershell
# Windows (PowerShell) — %LOCALAPPDATA%\Programs\godambi 에 풀고, 시작 메뉴에 「고담비」 를 넣고 띄운다
irm https://raw.githubusercontent.com/malgcheong/sudal-gym/main/install.ps1 | iex
```

| 환경 변수 | 뜻 |
|---|---|
| `GODAMBI_VERSION` | 받을 릴리스 태그(기본: 최신 릴리스) |
| `GODAMBI_HOME` | 풀어 둘 폴더 |
| `GODAMBI_NO_RUN=1` | 설치만 하고 띄우지 않는다 |

Windows 실행 파일은 아직 서명하지 않았다. 위 명령으로 받으면 "인터넷에서 받음" 표시가 붙지 않아 SmartScreen 경고 없이 실행되고,
브라우저로 zip 을 직접 받으면 경고가 뜬다(「추가 정보」 → 「실행」).

### 빌드된 묶음을 직접 받아서

[Releases](https://github.com/malgcheong/sudal-gym/releases) 에서 운영체제에 맞는 묶음을 받아 푼다. 안에 데몬(`sudal-daemon`), `sudal` 명령, 화면(`web/world/dist`)이 다 들어 있다.
묶음에는 소스가 없다. 이 글의 「구성」, 「검증」, 「문서」 가 가리키는 `crates/`, `tools/`, `docs/` 는 [저장소](https://github.com/malgcheong/sudal-gym)에 있다.

```sh
# macOS / Linux
tar -xzf sudal-gym-<버전>-<타깃>.tar.gz
cd sudal-gym-<버전>-<타깃>
xattr -dr com.apple.quarantine .   # macOS 만: 서명하지 않은 실행 파일이라 처음 한 번 필요하다
./run.sh                           # 데몬을 띄우고 브라우저로 http://127.0.0.1:47610/ 을 연다
```

Windows 는 zip 을 풀고 `.\run.ps1`.

### 소스에서 — macOS / Linux

```sh
# Rust 가 없으면 (1.85 이상 필요)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
. "$HOME/.cargo/env"

git clone https://github.com/malgcheong/sudal-gym.git
cd sudal-gym
./run.sh --build        # 빌드하고(처음에는 10분쯤) 띄운다
```

`run.sh` 는 하는 일이 이렇다. 손으로 해도 같다.

```sh
cargo build --release -p nh-daemon -p nh-cli
(cd web/world && npm install && npm run build)
./target/release/sudal-daemon    # 127.0.0.1:47610. 옆의 sudal 과 위쪽의 web/world/dist 를 스스로 찾는다
```

| 명령 | 하는 일 |
|---|---|
| `./run.sh` | 데몬이 없으면 띄우고(로그 `logs/sudal-daemon.log`) 화면을 연다. 이미 떠 있으면 화면만 연다 |
| `./run.sh --build` | 먼저 빌드한다 |
| `./run.sh --restart` | 데몬을 내리고 다시 띄운다. **데몬 아래서 돌던 구성원 세션도 끊긴다** |
| `./run.sh --no-open` | 화면은 열지 않는다 |
| `./run.sh -- --port 47611 --data-dir /tmp/nh` | `--` 뒤는 데몬에 그대로 넘긴다(포트와 데이터 폴더를 달리 하면 여러 개를 띄울 수 있다) |

터미널을 닫아도 데몬은 계속 돈다. 로그인할 때 자동으로 띄우려면 macOS 는 launchd 의 LaunchAgent,
Linux 는 systemd `--user` 서비스로 `sudal-daemon` 을 등록한다(구성원이 사용자 계정의 Claude 로그인을 써야 하므로 시스템 서비스가 아니라 사용자 서비스로).

### 소스에서 — Windows

Rust 는 `%USERPROFILE%\.cargo\bin` 에 있고 PATH 에 없으면 앞에 붙인다.

```
cargo build --release -p nh-daemon -p nh-app -p nh-cli
cd web\world; npm install; npm run build; cd ..\..
.\run.ps1             # 데몬과 화면을 띄운다 (dist\ 로 복사해 실행)
.\run.ps1 -Restart    # 내리고 최신 빌드로 다시 띄운다
```

### 처음 띄운 뒤

1. 위의 「설정」 을 열어 「AI 연결」 에서 쓸 AI 도구가 「연결됨」 인지 본다. 아니면 그 자리의 설치·로그인 버튼을 누른다.
2. 처음에는 구성원이 없다. 아래 「시키기」 칸에 할 일을 쓰면 그 일을 맡을 세션이 생긴다.
   새 세션은 `session_cwd`(없으면 데이터 폴더 아래 `workspace`)에서 일을 시작한다.
3. 세션의 이름·역할·작업 폴더·엔진·모델·승인은 채팅 머리말의 「…」(설정)에서 고친다. **작업 폴더는 이미 있는 폴더여야 한다**.

### 다른 기기에서 열기

데몬은 일부러 `127.0.0.1` 에만 열리고, 자기 주소가 아닌 웹 출처(Origin)의 WebSocket 접속은 거절한다.
같은 네트워크의 다른 기기에서 쓰려면 `0.0.0.0` 으로 바꾸지 말고 HTTPS 프록시를 앞에 둔다. 예: Tailscale

```sh
tailscale serve --bg --https=9444 http://127.0.0.1:47610
```

그리고 `config.toml` 에 그 주소를 허용한다. 포트까지 정확히 같아야 WebSocket 이 붙는다.

```toml
allowed_origins = ["https://<기기 이름>.<tailnet>.ts.net:9444"]
```

## 데이터 폴더

| 운영체제 | 위치 |
|---|---|
| macOS | `~/Library/Application Support/sudal-gym` |
| Linux | `$XDG_DATA_HOME/sudal-gym` (보통 `~/.local/share/sudal-gym`) |
| Windows | `%LOCALAPPDATA%\sudal-gym` |

`sudal-daemon --data-dir <폴더>` 로 바꿀 수 있다.
남홀딩스(nam-holdings) 시절의 옛 폴더 `nam-holdings-simple` 만 있으면 그 폴더와 그 안의 `nam-holdings.db` 를 그대로 쓴다.

| 파일 | 내용 |
|---|---|
| `config.toml` | 데몬 설정(아래 표) |
| `members/<id>/member.toml` | 구성원 한 명의 설정. 화면에서 고치면 데몬이 쓴다 |
| `members/<id>/PERSONA.md` | 성격과 규칙 |
| `members/<id>/handoffs/` | 세션을 갈아 끼울 때마다 남긴 인계서 |
| `members/order.json` | 구성원 순서(방 안의 자리 순서) |
| `manuals/<이름>.md` | 매뉴얼. `_template.md` 가 양식 |
| `sudal-gym.db` | 채팅 기록, 세션 이력, 넘긴 일 |
| `reports/` | 구성원이 쓴 리포트(화면의 「리포트」) |

`config.toml` 에 쓸 수 있는 것(모두 생략 가능):

| 열쇠 | 기본 | 뜻 |
|---|---|---|
| `port` | `47610` | 데몬 포트(127.0.0.1 에만 열린다) |
| `session_approval` | `"ask"` | 「시키기」 칸이 새로 만드는 세션의 승인 방식. `"auto"` 면 묻지 않고 허용 |
| `user_name` | 없음 | 새 세션 지침에 적을 내 이름. 적으면 「사용자는 민수다」, 「## 민수가 정할 것」 처럼 부른다 |
| `session_cwd` | 데이터 폴더/`workspace` | 새 세션이 일을 시작하는 폴더 |
| `reports_dir` | 데이터 폴더/`reports` | 리포트를 모으는 폴더 |
| `rotate_tokens` | `150000` | 컨텍스트가 이만큼 넘으면 세션을 새것으로 갈아 끼운다. `0` 이면 하지 않는다 |
| `allowed_origins` | 없음 | 데몬 주소가 아닌 곳에서 화면을 열 때 허용할 웹 출처(아래 「다른 기기에서 열기」) |
| `claude_path` | PATH 에서 찾음 | `claude` 실행 파일 경로 |
| `[[model]]` | 기본 목록 | 화면의 모델 목록(아래 「모델」) |

## 쓰는 법

- **시키기**: 아래 칸에 할 일을 쓰면 알맞은 세션으로 보낸다. 맞는 세션이 없으면 새로 만든다.
- **말 걸기**: 방에서 캐릭터를 누르거나 위의 구성원 띠에서 고르고, 오른쪽에 입력한다.
- **구성원 고치기**: 채팅 머리말의 「…」(설정). 이름, 역할, 작업 폴더, 엔진, 모델, 승인, 모습, 성격 글을 고친다.
  같은 머리말에서 대화를 갈래로 나누거나(갈래 치기) 다시 합친다. 잘못 합쳤으면 30분 안에 「되돌리기」 로 돌린다.
- **방**: 왼쪽 위에서 수영장 / 헬스장 / 클라이밍을 고른다. 방을 바꿔도 세션과 대화는 그대로다.
  사무실과 「꾸미기」(가구 옮기기, 유령 / 동물 캐릭터 고르기)는 당분간 숨겼다. 주소 뒤에 `?layout=office` 를 붙이면 열린다
  (동물은 수달·펭귄 모델 파일 `web/world/public/*.glb` 로 그린다. Tripo 로 만든 것이다).
- **리포트·사용량**: 위의 「리포트」 에서 구성원이 쓴 리포트를 보고, 「사용량」 에서 각 서비스의 사용량을 본다.
- **일 넘기기**: 구성원들이 스스로 `sudal assign` 으로 넘긴다. 맡은 사람의 턴이 끝나면 결과가 맡긴 사람에게 돌아가고,
  양쪽 대화에 "맡긴 일" 과 "돌아온 결과" 카드가 남는다. 방에서는 그 사람에게 걸어갔다 온다.
  저장소에서 따로 작업할 일은 `sudal assign <id> --repo <저장소>` 로 넘기면 그 일만의 worktree 를 만들어 준다
  (`<작업 폴더>/worktrees/task-<번호>`, 브랜치 `sudal/task-<번호>`). worktree 는 자동으로 지우지 않는다.
- **매뉴얼**: 자주 하는 일의 절차를 `manuals/<이름>.md` 로 둔다. 구성원들은 목록만 알고 있다가 해당하는 일이 오면 본문을 읽는다.
- **세션 교체**: 컨텍스트가 `rotate_tokens`(기본 150,000)를 넘으면 턴 사이에 인계서를 받아 새 세션으로 갈아 끼운다.
  채팅은 그대로 이어지고 화면에는 드러나지 않는다.
- **승인**: 기본은 "화면에서 물어보기". 툴 실행 요청이 채팅 위에 카드로 뜨고, 허용하거나 거절할 때까지 그 구성원은 기다린다.
  구성원 설정에서 "묻지 않고 허용" 으로 바꾸면 데몬이 대신 허용한다(맨 위 경고 참고). `member.toml` 에 `approval` 이 없으면 물어보기로 읽는다.
  「시키기」 칸이 만드는 새 세션은 `config.toml` 의 `session_approval` 을 따른다(기본 물어보기).
  구성원끼리 일을 넘기는 `sudal assign` 도 셸 명령이라, 물어보기인 구성원은 넘길 때마다 한 번 허용해야 한다.
- **모델**: 편집의 모델 목록은 기본으로 Fable 5.2 / Opus 5.5 / Sonnet 5.5 / Haiku 5.5 이다. 계정이나 Claude Code 버전에 따라
  쓸 수 없는 모델이 있으면 "기본 모델"(Claude Code 의 기본값)을 고르거나, `config.toml` 에 목록을 직접 적는다.

  ```toml
  [[model]]
  id = "claude-sonnet-5-5"
  label = "Sonnet 5.5"
  ```

## 검증

```
cargo test -p nh-proto -p nh-daemon -p nh-cli   # 릴리스 빌드(CI)와 같은 범위
python tools/live_check.py            # 데몬 통합 검증: 실제 claude 를 붙인다 (구독 사용량을 쓴다)
python tools/ui_check.py <폴더>       # 화면 확인: 지금 설정의 사본으로 띄워 편집 판과 넘긴 일 카드를 캡처한다
python tools/app_check.py <폴더>      # 화면 통합 확인: 구성원 여럿이 동시에 일하는 모습을 캡처한다
cd web/world && node tools/snap.mjs <png> <장면>   # 3D 방 한 장면 캡처 (가짜 데몬과 개발 서버가 떠 있어야 한다)
```

## 릴리스 만들기

`v` 로 시작하는 태그를 올리면 `.github/workflows/release.yml` 이 macOS(arm64, x86_64), Linux(x86_64), Windows(x86_64) 묶음을
빌드해 Releases 에 **초안**으로 올린다. 확인한 뒤 화면에서 공개한다. 로컬에서 한 묶음만 만들려면 빌드한 뒤 `packaging/package.sh v0.1.0`.

```sh
git tag v0.1.0 && git push origin v0.1.0
```

## 문서

- `docs/PLAN.md`: 구현 계획과 진행 기록
- `docs/claude-cli-protocol.md`: Claude Code CLI 헤드리스 프로토콜 실측 기록
- `docs/gpui-pixel-art.md`: GPUI 픽셀아트 렌더링 실측 기록(처음 만든 픽셀 방. 지금은 3D 방으로 바뀌었다)
- `web/world/README.md`: 3D 방의 개발 방법

## 라이선스

- 코드: MIT. `LICENSE` 를 본다.
- 「고담비」·「Go Dambi」 이름, 수달 로고·앱 아이콘, 동물 캐릭터 모델은 MIT 에 들어가지 않는다(모든 권리 보유).
  갈래를 내놓을 때는 다른 이름과 아이콘을 쓴다. `TRADEMARKS.md`, `ASSETS-LICENSE.md` 를 본다.
