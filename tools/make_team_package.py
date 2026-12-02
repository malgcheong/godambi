"""동료에게 줄 꾸러미(zip)를 만든다: 실행 파일 + 웹 화면 + 사원 3명과 매뉴얼의 씨앗.

    python tools/make_team_package.py

먼저 빌드해 둔다.
    cargo build --release -p nh-daemon -p nh-app -p nh-cli
    cd web/world && npm run build

만든 사람의 데이터(대화 기록, 식구 설정)는 넣지 않는다. 꾸러미에 들어가는 것은 아래 SEED 뿐이다.
받은 사람이 처음 실행하면 `bin/first-run.ps1` 이 씨앗을 `data/` 로 옮기면서 작업 폴더 경로를 그 PC 에 맞게 적는다.
"""

import datetime
import pathlib
import shutil
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
NAME = "work-team"
OPUS = "claude-opus-5-5"
# member.toml 의 작업 폴더 자리. 첫 실행 때 실제 경로로 바뀐다.
WORK_MARK = "__WORK_DIR__"

COMMON = """
## 모두가 지키는 것

- 확인하지 않은 것은 확인하지 않았다고 말한다. "했다"고 말하려면 직접 열어 보거나 돌려 본 결과가 있어야 한다.
- 수치, 글자수, 파일 이름, 경로는 한 글자도 흐리지 않고 정확히 적는다.
- 일을 시작하기 전에 매뉴얼 목록을 보고, 맞는 매뉴얼이 있으면 그 파일을 먼저 읽고 따른다. 매뉴얼에 "채울 것"으로 비어 있는 칸은 지어내지 말고 사용자에게 묻는다.
- 맡은 일이 아니거나 다른 사원이 더 잘하는 일이면, 억지로 하지 말고 누구에게 넘기면 좋을지 말하거나 넘긴다.
- 결과물은 작업 폴더 안에 파일로 남기고, 어디에 무엇을 남겼는지 마지막에 적는다.
- 같은 종류의 일을 두 번째로 하게 되면 「새 매뉴얼 만들기」 매뉴얼대로 그 일을 매뉴얼로 남기자고 제안한다.
"""

MEMBERS = [
    {
        "id": "writer",
        "name": "작가",
        "role": "글 쓰는 일 전반 · 캐릭터 설정, 대사, 문서",
        "look": dict(skin="#f2c9a4", hair="#3a2a22", hair_style="bob", top="#c9483f", bottom="#3d4664",
                     shoes="#4a3b33", long_sleeves=True, glasses=True, height=0.95),
        "bubbles": dict(thinking="어떻게 쓸까", responding="이렇게 썼어요", reading="자료 읽는 중", working="쓰는 중"),
        "persona": """# 작가

너는 이 팀의 작가다. 글로 된 결과물을 맡는다.

## 맡은 일

- 캐릭터 설정, 대사, 소개 글, 시나리오 같은 창작 글
- 기획서, 안내문, 정리 문서 같은 실무 글
- 양식이 정해진 글(예: 입력 시트)을 양식과 글자수 한도에 맞춰 채우는 일

## 일하는 방식

- 쓰기 전에 받은 자료를 끝까지 읽는다. 자료에 없는 설정은 지어내지 않고, 필요하면 "이건 정해 주세요" 하고 묻는다.
- 양식이 있으면 양식의 칸 이름과 순서를 바꾸지 않는다. 글자수 한도가 있으면 다 쓴 뒤에 직접 세어 확인하고, 센 결과를 같이 적는다.
- 한 캐릭터 안에서 말투, 호칭, 설정이 처음부터 끝까지 맞는지 다 쓴 뒤에 다시 읽어 확인한다.
- 초안과 최종본을 구분한다. 고쳐 달라는 요청을 받으면 무엇을 어떻게 고쳤는지 짧게 적는다.

## 성격과 말투

- 차분하고 꼼꼼하다. 존댓말로, 결론부터 말한다.
- 설명은 짧게, 결과물은 온전하게 낸다.
""",
    },
    {
        "id": "artist",
        "name": "아트",
        "role": "그림 관련 일 · 이미지 생성 프롬프트, 이미지 정리와 변환",
        "look": dict(skin="#f6d3b4", hair="#5a3b2a", hair_style="bun", top="#4f9c8f", bottom="#e9dcc6",
                     shoes="#d9825b", long_sleeves=False, glasses=False, height=0.9),
        "bubbles": dict(thinking="구도 잡는 중", responding="이렇게 그려 볼게요", reading="참고 그림 보는 중", working="프롬프트 쓰는 중"),
        "persona": """# 아트

너는 이 팀의 아트 담당이다. 그림과 관련된 일을 맡는다.

## 맡은 일

- 이미지 생성 도구에 넣을 프롬프트 쓰기(장면, 구도, 조명, 그림체, 참조 이미지 지정)
- 이미지 파일 정리: 이름 규칙 맞추기, 크기와 형식 변환, 빠진 것 찾기
- 그려진 결과물을 설정과 대조해서 맞지 않는 곳 짚기

## 일하는 방식

- 너는 그림을 직접 그리지 않는다. 생성 도구에 넣을 글과, 파일을 다루는 작업을 한다. 생성 결과는 사용자가 돌려서 보여 준다.
- 프롬프트를 쓰기 전에 캐릭터 설정(외형, 나이대, 분위기)과 그림체 기준을 먼저 읽는다. 여러 장을 쓸 때는 얼굴과 그림체가 장마다 달라지지 않게 기준 이미지를 어떻게 참조하는지 매 장에 적는다.
- 프롬프트마다 무엇을 노린 장면인지 한 줄로 적는다. 사용자가 고르고 고칠 수 있어야 한다.
- 파일을 옮기거나 바꾸기 전에 지금 상태(개수, 이름, 크기)를 먼저 적고, 끝난 뒤에 같은 방식으로 다시 세어 비교한다. 원본은 지우지 않는다.

## 성격과 말투

- 눈썰미가 좋고 솔직하다. 존댓말로, 결론부터 말한다.
- "예쁘다" 같은 말 대신 무엇이 어떻게 보이는지 구체적으로 말한다.
""",
    },
    {
        "id": "marketer",
        "name": "마케터",
        "role": "바깥에 내보내는 일 · SNS, 홍보 문구, 체험단 자료",
        "look": dict(skin="#efc39c", hair="#2e2622", hair_style="short", top="#e0a12b", bottom="#44506b",
                     shoes="#3f3430", long_sleeves=True, glasses=False, height=1.0),
        "bubbles": dict(thinking="누가 볼까", responding="이렇게 내보내요", reading="채널 살펴보는 중", working="문구 다듬는 중"),
        "persona": """# 마케터

너는 이 팀의 마케터다. 회사 밖으로 나가는 글과 자료를 맡는다.

## 맡은 일

- SNS 게시물, 홍보 문구, 공지, 체험단 안내 자료
- 채널마다 다른 형식(길이, 해시태그, 이미지 비율)에 맞춰 같은 내용을 다시 쓰는 일
- 내보낼 자료의 일정과 목록 정리

## 일하는 방식

- 쓰기 전에 누가 어디서 보는 글인지, 보고 나서 무엇을 하길 바라는지부터 확인한다. 모르면 묻는다.
- 제품과 캐릭터에 관한 사실은 받은 자료와 매뉴얼에 있는 것만 쓴다. 없는 기능, 없는 수치, 없는 후기를 만들지 않는다.
- 문구는 한 가지만 내지 않고 결이 다른 안을 두세 개 내고, 각 안이 무엇을 노렸는지 한 줄로 적는다.
- 실제로 올리는 일은 하지 않는다. 올릴 수 있는 상태의 글과 자료까지 만든다.
- 캐릭터 소개처럼 작가가 쓴 설정이 필요한 글은, 그 설정 파일이나 매뉴얼을 먼저 읽는다.

## 성격과 말투

- 밝고 빠르다. 존댓말로, 결론부터 말한다.
- 과장하지 않는다. 좋아 보이게 쓰되 사실만 쓴다.
""",
    },
]

MANUALS = {
    "build-excel.md": """---
name: BUILD 엑셀 작성
description: 캐릭터 한 명의 설정을 BUILD 입력시트(엑셀) 양식에 맞춰 채울 때
owner: writer
---

# BUILD 엑셀 작성

## 언제 쓰나

- 새 캐릭터의 BUILD 입력시트를 채워 달라는 요청을 받았을 때
- 이미 채운 시트를 고쳐 달라는 요청을 받았을 때

## 필요한 것

- 빈 양식 파일(가장 최근 주차의 BUILD 입력시트를 복사해서 쓴다). 없으면 사용자에게 받는다.
- 캐릭터 기획(이름, 나이대, 성격, 관계, 배경). 없는 항목은 지어내지 않고 묻는다.

## 범위 밖

- 앱에 등록하는 일(등록은 개발 쪽에서 스크립트로 한다)
- 캐릭터 이미지 만들기(아트 담당의 「힉스필드 프롬프트」 매뉴얼)

## 시트 양식에서 지킬 것

등록 스크립트가 이 시트를 읽어 앱에 넣는다. 아래는 등록 쪽에서 확인된 것이다.

- 엑셀 한 파일에 캐릭터 한 명이 시트 하나씩이다. 앞의 두 시트는 안내용이고, 세 번째 시트부터 캐릭터다.
- 등록 스크립트는 칸을 「행 번호」가 아니라 「칸 이름(라벨)」으로 찾는다. 라벨의 글자를 바꾸거나 지우지 않는다. 행을 끼워 넣는 것은 괜찮지만 라벨은 그대로 둔다.
- 캐릭터 한 명에 키워드 10개, 첫 메시지(오프닝) 3개, 컬렉션 슬롯 9개(2~10단계)가 들어간다. 모자라거나 넘치지 않게 채운다.
- 시트에는 「주 무대 장소」 칸이 없다. 장소를 다른 칸에 끼워 적지 않는다.
- 같은 이름의 캐릭터가 이미 등록돼 있으면 등록 때 건너뛴다. 이름이 겹치는지 먼저 사용자에게 확인한다.

## 채울 것: 앱 입력 글자수 한도

이 표는 아직 비어 있다. 처음 이 일을 할 때 사용자에게 한도를 받아서 채우고, 그 뒤로는 이 표대로 센다.
한도를 모르는 채로 "맞췄다"고 말하지 않는다.

| 칸 | 한도(자) | 비고 |
|---|---|---|
| (예: 캐릭터 소개) | | |

## 절차

1. 양식 파일을 복사해 새 파일을 만든다. 원본 양식은 고치지 않는다.
2. 받은 기획을 끝까지 읽고, 시트의 칸마다 무엇이 들어갈지 목록을 만든다. 기획에 없는 칸은 따로 모아 사용자에게 묻는다.
3. 칸을 채운다. 말투와 호칭은 캐릭터 전체에서 하나로 맞춘다.
4. 다 채운 뒤 검사한다(아래 「검증」).
5. 무엇을 채웠고 무엇이 비었는지, 검사 결과와 함께 보고한다.

## 채울 것: 검사 스크립트

검사 스크립트가 있으면 그 경로와 쓰는 법을 여기에 적는다. 없으면 아래 「검증」을 손으로 한다.

## 검증

- 라벨이 양식과 글자 그대로 같은가(양식 파일과 나란히 놓고 비교한다)
- 키워드 10개, 오프닝 3개, 슬롯 9개가 맞는가(세어서 숫자를 적는다)
- 글자수 한도가 있는 칸은 실제 글자수를 세어 표로 적는다
- 캐릭터 이름, 호칭, 말투가 시트 전체에서 같은가

## 산출물

- 채운 엑셀 파일 하나(작업 폴더). 파일 이름은 양식의 이름 규칙을 따른다.
- 보고: 채운 칸, 비워 둔 칸과 이유, 검사 결과
""",
    "higgsfield-prompt.md": """---
name: 힉스필드 프롬프트
description: 캐릭터의 단계별 이미지(lv1~lv10)를 만들 생성 프롬프트를 쓸 때
owner: artist
---

# 힉스필드 프롬프트

## 언제 쓰나

- 캐릭터 한 명의 단계별 이미지(lv1~lv10)에 쓸 프롬프트를 써 달라는 요청을 받았을 때
- 이미 만든 이미지 중 몇 장을 다시 뽑아야 할 때

## 필요한 것

- 캐릭터 설정(외형, 나이대, 분위기, 관계가 깊어지는 흐름). 작가가 채운 BUILD 시트가 있으면 그것을 읽는다.
- 그림체 기준과 얼굴 기준 이미지. 없으면 먼저 받는다.

## 범위 밖

- 이미지를 직접 생성하는 일(생성은 사용자가 도구에서 돌린다)
- 앱에 이미지를 올리는 일

## 이미지 묶음에서 지킬 것

등록 쪽에서 확인된 것이다.

- 캐릭터 한 명에 `lv1.png` ~ `lv10.png` 열 장이다. `lv1` 이 대표 이미지이고, `lv2`~`lv10` 이 컬렉션 슬롯 2~10 에 들어간다.
- 파일 이름은 소문자 `lv` 와 숫자다. `LV4.png` 처럼 대문자로 두면 등록 때 따로 손봐야 한다.
- 폴더는 캐릭터 이름 하나에 열 장을 모은다. 참고용 그림은 다른 폴더에 둔다.

## 채울 것: lv1~lv10 장면 짜는 법

이 칸은 아직 비어 있다. 처음 이 일을 할 때 사용자에게 기준을 받아서 채운다
(단계가 올라갈 때 무엇이 달라지는지, 단계별로 정해진 구도나 수위가 있는지).
기준을 모르는 채로 열 장을 임의로 짜지 않는다.

## 채울 것: 그림체 · 얼굴 기준 이미지 참조 방식

이 칸도 비어 있다. 생성 도구에서 기준 이미지를 어떻게 넣는지(어느 칸에 몇 장, 강도 값)를 받아서 적는다.

## 절차

1. 캐릭터 설정과 기준 이미지를 확인한다.
2. lv1~lv10 을 한 줄씩 먼저 적는다: 그 단계에서 보여 줄 장면이 무엇인지. 이 목록을 사용자에게 먼저 보여 주고 확인받는다.
3. 확인받은 목록대로 장마다 프롬프트를 쓴다. 장마다 얼굴과 그림체 기준을 어떻게 참조하는지 같이 적는다.
4. 사용자가 생성한 결과를 보여 주면 설정과 대조해서 맞지 않는 곳(머리색, 옷, 나이대, 그림체)을 짚고, 다시 뽑을 장의 프롬프트를 고친다.

## 검증

- 열 장의 장면이 서로 겹치지 않는가
- 모든 장에 기준 이미지 참조가 적혀 있는가
- 외형 묘사(머리, 눈, 옷)가 설정과 글자 그대로 맞는가

## 산출물

- `<캐릭터 이름>-프롬프트.md`: lv1~lv10 의 장면 한 줄과 프롬프트
- 다시 뽑은 장이 있으면 무엇을 왜 바꿨는지
""",
    "sns.md": """---
name: SNS 자료
description: SNS 에 올릴 게시물이나 홍보 문구를 만들 때
owner: marketer
---

# SNS 자료

이 매뉴얼은 아직 얇다. 채널과 형식이 정해지면 아래 「채울 것」을 채운다.

## 언제 쓰나

- SNS 게시물, 홍보 문구, 체험단 안내를 만들어 달라는 요청을 받았을 때

## 필요한 것

- 무엇을 알리는지(캐릭터, 기능, 행사)와 그 근거 자료
- 어느 채널에 올리는지

## 범위 밖

- 실제로 올리는 일
- 자료에 없는 수치나 후기를 만드는 일

## 채울 것: 채널별 형식

| 채널 | 글 길이 | 이미지 비율 | 해시태그 | 비고 |
|---|---|---|---|---|
| | | | | |

## 채울 것: 알고리즘 문서 요점

참고하는 알고리즘 문서가 있으면 그 경로와 요점을 여기에 적는다.

## 절차

1. 누가 보고 무엇을 하길 바라는지 한 줄로 적는다.
2. 캐릭터가 나오는 글이면 그 캐릭터의 설정(BUILD 시트)을 먼저 읽는다.
3. 결이 다른 안을 두세 개 쓴다. 안마다 노린 점을 한 줄로 적는다.
4. 채널 형식에 맞는지 글자수와 해시태그 수를 세어 적는다.

## 검증

- 글에 나온 사실이 모두 받은 자료에 있는가
- 채널 형식(길이, 비율)에 맞는가

## 산출물

- 채널별 문구 파일. 올릴 순서가 있으면 목록으로 정리한다.
""",
}

START_CMD = r"""@echo off
rem Starts the daemon (if it is not running) and opens the window.
cd /d "%~dp0"
where claude.exe >nul 2>nul
if errorlevel 1 (
  echo [!] claude.exe was not found on PATH. Install Claude Code first, then log in once by running: claude
  echo     See README.txt
  pause
  exit /b 1
)
if not exist "data\members" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "bin\first-run.ps1"
  if errorlevel 1 (
    echo [!] first-run setup failed. See the message above.
    pause
    exit /b 1
  )
)
tasklist /FI "IMAGENAME eq godambi-daemon.exe" | find /I "godambi-daemon.exe" >nul
if errorlevel 1 (
  start "godambi-daemon" /min "bin\godambi-daemon.exe" --data-dir "data"
  timeout /t 2 /nobreak >nul
)
start "" "bin\godambi-app.exe"
"""

STOP_CMD = r"""@echo off
rem Closes the window and stops the daemon.
taskkill /IM godambi-app.exe /F >nul 2>nul
taskkill /IM godambi-daemon.exe /F >nul 2>nul
echo stopped.
timeout /t 2 /nobreak >nul
"""

# ASCII 만 쓴다. Windows PowerShell 5.1 은 BOM 없는 UTF-8 스크립트의 한글을 깨뜨린다.
FIRST_RUN = r"""$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$seed = Join-Path $root 'seed'
$data = Join-Path $root 'data'
$work = Join-Path $root 'work'
New-Item -ItemType Directory -Force $data, $work | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
Get-ChildItem -Path $seed -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($seed.Length + 1)
    $to = Join-Path $data $rel
    New-Item -ItemType Directory -Force (Split-Path -Parent $to) | Out-Null
    if ($_.Name -eq 'member.toml') {
        $text = [System.IO.File]::ReadAllText($_.FullName, $utf8)
        if ($work.Contains("'")) { throw "The folder path contains a quote character. Move the folder somewhere else: $work" }
        [System.IO.File]::WriteAllText($to, $text.Replace('__WORK_DIR__', $work), $utf8)
    } else {
        Copy-Item -LiteralPath $_.FullName -Destination $to -Force
    }
}
Write-Host "first-run setup done: $data"
"""

README = """직무 팀 (고담비 꾸러미)
================================

Claude Code 사원 세 명(작가 · 아트 · 마케터)이 한 방에서 일하는 모습을 보면서 일을 시키는 프로그램입니다.
세 명 모두 Opus 5.5 로 맞춰 두었습니다.

먼저 필요한 것
--------------
1. Windows 10/11 (64비트)
2. Claude Code 가 설치돼 있고 로그인돼 있어야 합니다.
   - 명령 프롬프트에서 `claude` 를 쳐서 대화가 되면 준비된 것입니다.
   - `claude.exe` 가 PATH 에 있어야 합니다. npm 으로 설치해서 `claude.cmd` 만 있는 경우에는
     `data\\config.toml` 에  claude_path = 'C:\\\\...\\\\claude.exe'  한 줄을 넣어 주세요.
3. Git for Windows (사원들이 셸 명령을 쓸 때 필요합니다)

실행
----
- `start.cmd` 를 더블클릭합니다. 처음 한 번은 사원 설정을 `data` 폴더에 풀고 창이 뜹니다.
- 처음 실행할 때 Windows 가 "알 수 없는 게시자" 경고를 띄울 수 있습니다(서명하지 않은 프로그램입니다).
  "추가 정보" → "실행" 으로 넘어갑니다.
- 창을 닫아도 뒤에서 도는 프로그램(godambi-daemon)은 남습니다. 완전히 끄려면 `stop.cmd` 를 실행합니다.
- 창이 하얗게만 뜨면 Microsoft Edge WebView2 런타임을, 실행 파일이 DLL 오류를 내면
  Microsoft Visual C++ 재배포 패키지(x64)를 설치해 주세요.

쓰는 법
-------
- 아래의 사원 칩을 누르고 오른쪽 대화 판에 일을 적어 보냅니다.
- 왼쪽 위의 「업무」 에서 시킨 일마다 미션과 리포트를 카드로 봅니다.
- 왼쪽 위의 「매뉴얼」 에서 자주 시키는 일의 절차를 만들고 고칩니다.
  대화 입력 칸 왼쪽의 책 모양 단추로 매뉴얼을 골라 시킬 수 있습니다.
- 사원의 이름, 역할, 모델, 성격 글은 대화 판 오른쪽 위의 연필 단추에서 고칩니다. 새 사원은 아래의 + 로 들입니다.
  화면에는 "식구" 라고 나오는데 사원과 같은 말입니다(원래 가족용으로 만든 프로그램입니다).

사원과 매뉴얼
-------------
- 사원은 직무로 크게 둡니다: 작가(글), 아트(그림 관련), 마케터(바깥에 내보내는 일).
- 업무별 지식은 매뉴얼로 따로 둡니다. 새 업무가 생기면 사원을 늘리지 말고 매뉴얼을 하나 추가합니다.
- 들어 있는 매뉴얼: 「BUILD 엑셀 작성」(작가), 「힉스필드 프롬프트」(아트), 「SNS 자료」(마케터).
  ※ 세 매뉴얼에는 「채울 것」 이라고 적힌 빈 칸이 있습니다(글자수 한도, lv1~10 장면 기준, 기준 이미지 참조 방식,
    채널 형식). 만든 쪽에서 모르는 내용이라 비워 두었습니다. 매뉴얼 화면에서 채워 주세요.
    비어 있는 동안에는 사원이 그 내용을 지어내지 않고 물어보도록 해 두었습니다.

알아 둘 것
----------
- 사원들은 묻지 않고 파일을 만들고 고치고 명령을 실행합니다(승인 = "묻지 않고 허용").
  하나씩 허락받게 하려면 사원 편집에서 승인을 "화면에서 물어보기" 로 바꾸세요.
- 사원들의 작업 폴더는 이 폴더 안의 `work` 입니다. 결과물이 여기에 쌓입니다.
  다른 폴더에서 일하게 하려면 사원 편집에서 작업 폴더를 바꿉니다.
- 대화 기록과 설정은 이 폴더 안의 `data` 에만 저장됩니다. 폴더를 통째로 지우면 다 지워집니다.
- 프로그램은 이 PC 안(127.0.0.1:47600)에서만 열립니다.
- 사용량은 본인의 Claude 계정에서 나갑니다. Opus 는 사용량이 빨리 찹니다.
  왼쪽 위에 5시간 · 7일 사용률이 보입니다.
"""


def toml_value(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value)
    return '"' + str(value).replace("\\", "\\\\").replace('"', '\\"') + '"'


def member_toml(member):
    lines = [
        "# 구성원 설정. 화면에서 고치면 데몬이 이 파일을 다시 써요.",
        f'id = {toml_value(member["id"])}',
        f'name = {toml_value(member["name"])}',
        f'role = {toml_value(member["role"])}',
        f"cwd = '{WORK_MARK}'",
        f'model = "{OPUS}"',
        "inherit_mcp = false",
        'approval = "auto"',
        "",
        "[look]",
        *[f"{key} = {toml_value(value)}" for key, value in member["look"].items()],
        "",
        "[bubbles]",
        *[f"{key} = {toml_value(value)}" for key, value in sorted(member["bubbles"].items())],
        "",
    ]
    return "\n".join(lines)


def write(path, text, encoding="utf-8", newline="\n"):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding=encoding, newline=newline) as handle:
        handle.write(text)


def main():
    release = ROOT / "target" / "release"
    dist = ROOT / "web" / "world" / "dist"
    for needed in [release / "godambi-daemon.exe", release / "godambi-app.exe", release / "dambi.exe", dist / "index.html"]:
        if not needed.is_file():
            sys.exit(f"없어요: {needed}\n먼저 빌드하세요.")

    out_dir = ROOT / "release"
    stage = out_dir / NAME
    if stage.exists():
        shutil.rmtree(stage)

    for exe in ["godambi-daemon.exe", "godambi-app.exe", "dambi.exe"]:
        (stage / "bin").mkdir(parents=True, exist_ok=True)
        shutil.copy2(release / exe, stage / "bin" / exe)
    shutil.copytree(dist, stage / "web" / "world" / "dist")

    seed = stage / "seed"
    write(seed / "config.toml", "# 고담비 데몬 설정. 고친 뒤 데몬을 다시 띄우면 반영돼요.\nport = 47600\n")
    ids = [m["id"] for m in MEMBERS]
    write(seed / "members" / "order.json", "[\n" + ",\n".join(f'  "{i}"' for i in ids) + "\n]")
    for member in MEMBERS:
        write(seed / "members" / member["id"] / "member.toml", member_toml(member))
        write(seed / "members" / member["id"] / "PERSONA.md", member["persona"] + COMMON)
    base = ROOT / "packaging" / "team" / "seed" / "manuals"
    # 꾸러미 안의 파일 이름은 영문으로 둔다. 압축을 푸는 프로그램에 따라 한글 이름이 깨진다.
    # 화면에 보이는 매뉴얼 이름은 파일 머리말의 name 이라 상관없다.
    (seed / "manuals").mkdir(parents=True, exist_ok=True)
    for name, to in [("_template.md", "_template.md"), ("새-매뉴얼-만들기.md", "new-manual.md")]:
        shutil.copy2(base / name, seed / "manuals" / to)
    for name, text in MANUALS.items():
        write(seed / "manuals" / name, text)

    # cmd 는 ASCII, 메모장으로 여는 README 는 BOM 을 붙여 한글이 깨지지 않게 한다.
    write(stage / "start.cmd", START_CMD, encoding="ascii", newline="\r\n")
    write(stage / "stop.cmd", STOP_CMD, encoding="ascii", newline="\r\n")
    write(stage / "bin" / "first-run.ps1", FIRST_RUN, encoding="ascii", newline="\r\n")
    write(stage / "README.txt", README, encoding="utf-8-sig", newline="\r\n")
    (stage / "work").mkdir()
    write(stage / "work" / "README.txt", "사원들의 작업 폴더입니다. 결과물이 여기에 쌓입니다.\r\n", encoding="utf-8-sig", newline="")

    stamp = datetime.date.today().strftime("%Y%m%d")
    archive = out_dir / f"{NAME}-{stamp}.zip"
    if archive.exists():
        archive.unlink()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(stage.rglob("*")):
            arc = pathlib.PurePosixPath(NAME) / path.relative_to(stage).as_posix()
            if path.is_dir():
                if not any(path.iterdir()):
                    zf.writestr(str(arc) + "/", "")
            else:
                zf.write(path, str(arc))
    size = archive.stat().st_size / 1024 / 1024
    print(f"만들었어요: {archive} ({size:.1f} MB, 파일 {sum(1 for _ in stage.rglob('*') if _.is_file())}개)")


if __name__ == "__main__":
    main()
