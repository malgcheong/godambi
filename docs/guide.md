# 고담비 사용 안내

설치·설정·운영의 자세한 내용. 짧은 소개는 [README](../README.md) 에 있다.

## 준비물

| 무엇 | 버전 | 비고 |
|---|---|---|
| Claude Code (`claude`) | **2.1.280 이상** | 기본 엔진. 로그인돼 있어야 한다. 낮은 버전은 기본 모델 목록에서 "does not support this model" 오류가 난다. `claude --version` 으로 확인, `claude update` 로 업데이트한다 |
| Codex CLI (`codex`) | 선택 | 세션마다 엔진으로 고를 수 있다. 화면의 「설정」 → 「AI 연결」 에서 설치·로그인 버튼으로 설치할 수 있다(npm 이 있어야 한다). |
| Rust | 1.85 이상 (edition 2024) | 소스에서 빌드할 때만 |
| Node.js | 22 권장 (20.19 이상) | 소스에서 빌드할 때만 |

운영체제: macOS, Linux, Windows. macOS 앱(.dmg)과 Windows 설치 파일에는 자기 창으로 뜨는 `godambi-app` 이 있고, 그 밖에는 화면을 브라우저로 연다.

## 구성

| 위치 | 역할 |
|---|---|
| `crates/nh-proto` | 데몬과 화면이 주고받는 메시지 계약 |
| `crates/nh-daemon` | 감독자 데몬. `claude` 프로세스 관리, 기록 저장, 일 넘기기, 세션 교체, WebSocket 서버(127.0.0.1) |
| `crates/nh-app` | 창 껍데기(GPUI). 창 전체가 WebView 하나이고 화면은 `web/world` 가 그린다. 옛 GPUI 화면은 `NH_UI=classic` 으로만 뜬다 |
| `crates/nh-cli` | `dambi` 명령. 세션(에이전트)이 팀을 보고 일을 넘길 때 부른다 |
| `web/world` | 3D 방(three.js). 데몬이 같은 포트로 내준다 |

## 실행

### macOS 앱 (.dmg)

[Releases](https://github.com/malgcheong/godambi/releases/latest) 에서 `godambi-<버전>-macos-arm64.dmg` 를 받아 「고담비」 를 응용 프로그램 폴더로 끌어 놓는다.
Apple 공증을 받아 경고 없이 열리고, 브라우저가 아니라 자기 창으로 뜬다. 지금은 Apple 칩(M1 이후)용만 있다.

### 한 줄로 설치

터미널에 한 줄을 붙여 넣으면 이 컴퓨터에 맞는 최신 설치 파일을 받아 체크섬을 확인하고, 풀어서 실행한다.
다시 실행하면 최신 버전으로 바꾼다(데이터 폴더와 로그는 그대로 둔다).

```sh
# macOS / Linux — ~/.godambi 에 풀고 ./run.sh 로 띄운다
curl -fsSL https://raw.githubusercontent.com/malgcheong/godambi/main/install.sh | bash
```

```powershell
# Windows (PowerShell) — %LOCALAPPDATA%\Programs\godambi 에 풀고, 바탕 화면에 「고담비」 아이콘을 놓고 띄운다
irm https://raw.githubusercontent.com/malgcheong/godambi/main/install.ps1 | iex
```

| 환경 변수 | 뜻 |
|---|---|
| `GODAMBI_VERSION` | 받을 릴리스 태그(기본: 최신 릴리스) |
| `GODAMBI_HOME` | 풀어 둘 폴더 |
| `GODAMBI_NO_RUN=1` | 설치만 하고 실행하지 않는다 |

Windows 실행 파일은 아직 서명하지 않았다. 위 명령으로 받으면 "인터넷에서 받음" 표시가 붙지 않아 SmartScreen 경고 없이 실행되고,
브라우저로 zip 을 직접 받으면 경고가 뜬다(「추가 정보」 → 「실행」).

### 빌드된 설치 파일을 직접 받아서

[Releases](https://github.com/malgcheong/godambi/releases) 에서 운영체제에 맞는 설치 파일을 받아 푼다. 안에 데몬(`godambi-daemon`), `dambi` 명령, 화면(`web/world/dist`)이 다 들어 있다.
설치 파일에는 소스가 없다. 이 글의 「구성」, 「검증」, 「문서」 가 가리키는 `crates/`, `tools/`, `docs/` 는 [저장소](https://github.com/malgcheong/godambi)에 있다.

```sh
# macOS / Linux
tar -xzf godambi-<버전>-<타깃>.tar.gz
cd godambi-<버전>-<타깃>
xattr -dr com.apple.quarantine .   # macOS 만: 서명하지 않은 실행 파일이라 처음 한 번 필요하다
./run.sh                           # 데몬을 띄우고 브라우저로 http://127.0.0.1:47610/ 을 연다
```

Windows 는 zip 을 풀고 `.\run.ps1`.

### 소스에서 — macOS / Linux

```sh
# Rust 가 없으면 (1.85 이상 필요)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
. "$HOME/.cargo/env"

git clone https://github.com/malgcheong/godambi.git
cd godambi
./run.sh --build        # 빌드하고(처음에는 10분쯤) 띄운다
```

`run.sh` 는 하는 일이 이렇다. 손으로 해도 같다.

```sh
cargo build --release -p nh-daemon -p nh-cli
(cd web/world && npm install && npm run build)
./target/release/godambi-daemon    # 127.0.0.1:47610. 옆의 dambi 과 위쪽의 web/world/dist 를 스스로 찾는다
```

맥에서 개발자 인증서가 있으면 빌드 뒤에 `SIGN_ID="Developer ID Application: 이름 (팀ID)" packaging/macos/sign-daemon.sh` 를 실행한다.
서명하지 않은 데몬은 빌드할 때마다 macOS 가 다른 프로그램으로 보아, 화면 기록·폴더 접근 허용이 풀린다.

| 명령 | 하는 일 |
|---|---|
| `./run.sh` | 데몬이 없으면 실행하고(로그 `logs/godambi-daemon.log`) 화면을 연다. 이미 실행 중이면 화면만 연다 |
| `./run.sh --build` | 먼저 빌드한다 |
| `./run.sh --restart` | 데몬을 종료하고 다시 실행한다. **데몬 아래서 실행 중이던 세션도 끊긴다** |
| `./run.sh --no-open` | 화면은 열지 않는다 |
| `./run.sh -- --port 47611 --data-dir /tmp/nh` | `--` 뒤는 데몬에 그대로 넘긴다(포트와 데이터 폴더를 달리 하면 여러 개를 실행할 수 있다) |

터미널을 닫아도 데몬은 계속 실행된다. 로그인할 때 자동으로 실행하려면 macOS 는 launchd 의 LaunchAgent,
Linux 는 systemd `--user` 서비스로 `godambi-daemon` 을 등록한다(세션이 사용자 계정의 Claude 로그인을 써야 하므로 시스템 서비스가 아니라 사용자 서비스로).

### 소스에서 — Windows

Rust 는 `%USERPROFILE%\.cargo\bin` 에 있고 PATH 에 없으면 앞에 붙인다.

```
cargo build --release -p nh-daemon -p nh-app -p nh-cli
cd web\world; npm install; npm run build; cd ..\..
.\run.ps1             # 데몬과 화면을 띄운다 (dist\ 로 복사해 실행)
.\run.ps1 -Restart    # 내리고 최신 빌드로 다시 띄운다
```

### 처음 실행한 뒤

1. 위의 「설정」 을 열어 「AI 연결」 에서 쓸 AI 도구가 「연결됨」 인지 본다. 아니면 그 자리의 설치·로그인 버튼을 누른다.
2. 처음에는 세션이 없다. 아래 「시키기」 입력창에 할 일을 쓰면 그 일을 맡을 세션이 생긴다.
   새 세션은 `session_cwd`(없으면 데이터 폴더 아래 `workspace`)에서 일을 시작한다.
3. 세션의 이름·역할·작업 폴더·엔진·모델·승인은 채팅 머리말의 「…」(설정)에서 고친다. **작업 폴더는 이미 있는 폴더여야 한다**.

### 새 버전으로 업데이트

릴리스로 설치한 고담비(맥 앱, 한 줄 설치)는 자동으로 업데이트된다. 소스에서 빌드해 실행한 것은 하지 않는다.

- 데몬이 켜진 1분 뒤와 그 뒤 6시간마다 [Releases](https://github.com/malgcheong/godambi/releases/latest) 의 최신 버전을 본다.
- 새 버전이 있으면 받아서 검사한다. 설치 파일은 릴리스의 `SHA256SUMS.txt` 와 맞춰 보고, 맥 앱은 지금 앱과 같은 개발자 서명인지와 Apple 공증을 본다.
- 일하는 세션이 없고 10분 동안 아무것도 시키지 않았을 때 업데이트를 설치하고 다시 켠다. 새 버전이 실행되지 않으면 이전 버전으로 되돌리고, 그 버전은 자동으로 다시 시도하지 않는다.
- 「설정 → 업데이트」 에서 지금 버전을 보고, 바로 업데이트하거나, 「모두 쉴 때 자동으로 업데이트」 를 끌 수 있다. 끄면 새 버전이 나왔을 때 알려만 준다.
- 기록은 데이터 폴더의 `updates/apply.log`, 설정은 `update.json` 에 남는다.

### 다른 기기에서 열기

데몬은 일부러 `127.0.0.1` 에만 열리고, 자기 주소가 아닌 웹 출처(Origin)의 WebSocket 접속은 거절한다.
같은 네트워크의 다른 기기에서 쓰려면 `0.0.0.0` 으로 바꾸지 말고 HTTPS 프록시를 앞에 둔다. 예: Tailscale

```sh
tailscale serve --bg --https=9444 http://127.0.0.1:47610
```

그리고 `config.toml` 에 그 주소를 허용한다. 포트까지 정확히 같아야 WebSocket 이 연결된다.

```toml
allowed_origins = ["https://<기기 이름>.<tailnet>.ts.net:9444"]
```

## 데이터 폴더

| 운영체제 | 위치 |
|---|---|
| macOS | `~/Library/Application Support/godambi` |
| Linux | `$XDG_DATA_HOME/godambi` (보통 `~/.local/share/godambi`) |
| Windows | `%LOCALAPPDATA%\godambi` |

`godambi-daemon --data-dir <폴더>` 로 바꿀 수 있다.
남홀딩스(nam-holdings) 시절의 옛 폴더 `nam-holdings-simple` 만 있으면 그 폴더와 그 안의 `nam-holdings.db` 를 그대로 쓴다.

| 파일 | 내용 |
|---|---|
| `config.toml` | 데몬 설정(아래 표) |
| `members/<id>/member.toml` | 세션 하나의 설정. 화면에서 고치면 데몬이 쓴다 |
| `members/<id>/PERSONA.md` | 성격과 규칙 |
| `members/<id>/handoffs/` | 세션을 교체할 때마다 남긴 인계 요약 |
| `members/order.json` | 세션 순서(방 안의 자리 순서) |
| `manuals/<이름>.md` | 매뉴얼. `_template.md` 가 양식 |
| `godambi.db` | 채팅 기록, 세션 이력, 넘긴 일 |
| `reports/` | 세션이 쓴 보고서(화면의 「보고서」) |

`config.toml` 에 쓸 수 있는 것(모두 생략 가능):

| 키 | 기본 | 뜻 |
|---|---|---|
| `port` | `47610` | 데몬 포트(127.0.0.1 에만 열린다) |
| `session_approval` | `"ask"` | 「시키기」 입력창이 새로 만드는 세션의 승인 방식. `"auto"` 면 묻지 않고 허용 |
| `user_name` | 없음 | 새 세션 지침에 적을 내 이름. 적으면 「사용자는 민수다」, 「## 민수가 정할 것」 처럼 부른다 |
| `session_cwd` | 데이터 폴더/`workspace` | 새 세션이 일을 시작하는 폴더 |
| `reports_dir` | 데이터 폴더/`reports` | 보고서를 모으는 폴더 |
| `rotate_tokens` | `150000` | 대화 길이가 이만큼 넘으면 세션을 새것으로 교체한다. `0` 이면 하지 않는다 |
| `allowed_origins` | 없음 | 데몬 주소가 아닌 곳에서 화면을 열 때 허용할 웹 출처(아래 「다른 기기에서 열기」) |
| `claude_path` | PATH 에서 찾음 | `claude` 실행 파일 경로 |
| `[[model]]` | 기본 목록 | 화면의 모델 목록(아래 「모델」) |

## 쓰는 법

- **시키기**: 아래 입력창에 할 일을 쓰면 알맞은 세션으로 보낸다. 맞는 세션이 없으면 새로 만든다.
- **말 걸기**: 방에서 캐릭터를 누르거나 위의 세션 띠에서 고르고, 오른쪽에 입력한다.
- **세션 수정**: 채팅 머리말의 「…」(설정). 이름, 역할, 작업 폴더, 엔진, 모델, 승인, 모습, 성격 글을 고친다.
  같은 머리말에서 세션을 복제하거나(세션 복제) 다시 합친다. 잘못 합쳤으면 30분 안에 「되돌리기」 로 돌린다.
- **방**: 왼쪽 위에서 수영장 / 헬스장 / 클라이밍을 고른다. 방을 바꿔도 세션과 대화는 그대로다.
  사무실과 「꾸미기」(가구 옮기기, 유령 / 동물 캐릭터 고르기)는 당분간 숨겼다. 주소 뒤에 `?layout=office` 를 붙이면 열린다
  (동물은 수달·펭귄 모델 파일 `web/world/public/*.glb` 로 그린다. Tripo 로 만든 것이다).
- **보고서·사용량**: 위의 「보고서」 에서 세션이 쓴 보고서를 보고, 「사용량」 에서 각 서비스의 사용량을 본다.
- **일 넘기기**: 세션들이 스스로 `dambi assign` 으로 넘긴다. 맡은 세션의 응답이 끝나면 결과가 맡긴 세션에게 돌아가고,
  양쪽 대화에 "맡긴 일" 과 "돌아온 결과" 카드가 남는다. 방에서는 그 세션에게 걸어갔다 온다.
  저장소에서 따로 작업할 일은 `dambi assign <id> --repo <저장소>` 로 넘기면 그 일만의 worktree 를 만들어 준다
  (`<작업 폴더>/worktrees/task-<번호>`, 브랜치 `godambi/task-<번호>`). worktree 는 자동으로 지우지 않는다.
- **매뉴얼**: 자주 하는 일의 절차를 `manuals/<이름>.md` 로 둔다. 세션들은 목록만 알고 있다가 해당하는 일이 오면 본문을 읽는다.
- **세션 교체**: 대화 길이가 `rotate_tokens`(기본 150,000)를 넘으면 응답 사이에 인계 요약을 받아 새 세션으로 교체한다.
  채팅은 그대로 이어지고 화면에는 드러나지 않는다.
- **승인**: 기본은 "화면에서 물어보기". 도구 실행 요청이 채팅 위에 카드로 뜨고, 허용하거나 거절할 때까지 그 세션은 기다린다.
  세션 설정에서 "묻지 않고 허용" 으로 바꾸면 데몬이 대신 허용한다(맨 위 경고 참고). `member.toml` 에 `approval` 이 없으면 물어보기로 읽는다.
  「시키기」 입력창이 만드는 새 세션은 `config.toml` 의 `session_approval` 을 따른다(기본 물어보기).
  세션끼리 일을 넘기는 `dambi assign` 도 셸 명령이라, 물어보기인 세션은 넘길 때마다 한 번 허용해야 한다.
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

`v` 로 시작하는 태그를 올리면 `.github/workflows/release.yml` 이 macOS(arm64, x86_64), Linux(x86_64), Windows(x86_64) 설치 파일을
빌드해 Releases 에 **초안**으로 올린다. 확인한 뒤 화면에서 공개한다. 로컬에서 설치 파일 하나만 만들려면 빌드한 뒤 `packaging/package.sh v0.1.0`.

```sh
git tag v0.1.0 && git push origin v0.1.0
```

## 문서

- `docs/PLAN.md`: 구현 계획과 진행 기록
- `docs/claude-cli-protocol.md`: Claude Code CLI 헤드리스 프로토콜 실측 기록
- `docs/gpui-pixel-art.md`: GPUI 픽셀아트 렌더링 실측 기록(처음 만든 픽셀 방. 지금은 3D 방으로 바뀌었다)
- `web/world/README.md`: 3D 방의 개발 방법
