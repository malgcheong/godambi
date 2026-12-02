# 커밋 규칙

> **English.** Commit subjects follow `<type>(<scope>): <summary>` (Conventional Commits types), written in Korean.
> Keep history linear: rebase instead of merge. A `commit-msg` hook in `tools/git-hooks/` checks the subject line.

## 첫 줄

```
<종류>(<범위>): <요약>
```

- **종류** (꼭 쓴다)

  | 종류 | 쓰는 때 |
  |---|---|
  | `feat` | 쓰는 사람이 알아챌 새 기능·그림·화면 |
  | `fix` | 잘못 돌던 것을 고침 |
  | `refactor` | 동작은 그대로, 코드·이름만 바꿈 |
  | `perf` | 빠르게·가볍게 |
  | `test` | 시험만 더하거나 고침 |
  | `docs` | README·문서·주석만 |
  | `build` | 빌드·의존성·실행 스크립트(`run.sh`·`run.ps1`·`package.sh`) |
  | `ci` | `.github/workflows` |
  | `chore` | 위에 안 맞는 잡일(설정 파일, 저장소 정리) |
  | `revert` | 되돌림 |

- **범위** (고친 곳이 한 군데면 쓴다, 여럿이면 뺀다)
  `app`(데스크톱 앱 `crates/nh-app`) · `cli`(`dambi` 명령) · `daemon` · `proto` · `web`(3D 방·채팅 화면 `web/world`) ·
  `win`(Windows 전용: `start.vbs`·`run.ps1`) · `release`(묶음·배포) · `assets`(로고·아이콘·모델 파일) · `docs`
- **요약**: 한국어 한 줄, 무엇이 달라지는지 「~한다」 로 끝낸다. 마침표는 찍지 않는다. 50자 안팎.
- 쓰는 사람이 바꿔야 하는 것이 생기면(설정·데이터 폴더·명령 이름) 종류 뒤에 `!` 를 붙인다. 예) `refactor!: 앱 이름을 수달짐으로 바꾼다`

## 본문 (선택)

첫 줄 다음 한 줄 비우고, **왜** 바꿨는지와 무엇이 달라지는지 적는다. 어떻게 고쳤는지는 코드에 있으니 짧게.
AI 가 같이 쓴 커밋은 맨 끝에 `Co-Authored-By:` 줄을 둔다.

## 예

```
fix(win): start.vbs 가 로그 파일이 붙잡혀 있어도 죽지 않게 한다

데몬을 끈 직후에는 자식 프로세스가 로그를 붙잡고 있어 .old 로 옮기기가 실패했다.
1초씩 10번 다시 해 보고, 그래도 안 되면 시각을 붙인 새 이름으로 받는다.
```

```
feat(assets): 수달짐 로고를 넣는다
docs: 커밋 규칙을 정한다
build(release): mac 묶음에 아이콘을 넣는다
```

## 기록은 한 줄로

- main 에 합칠 때 merge 커밋을 만들지 않는다. 브랜치를 main 위로 `git rebase` 한 뒤 `git merge --ff-only`.
- 받을 때는 `git pull --rebase`.
- 커밋 하나에는 한 가지 일만. 상관없는 수정은 따로 커밋한다.

## 검사 훅 켜기

```sh
cp tools/git-hooks/commit-msg .git/hooks/commit-msg
```

첫 줄이 규칙에 맞지 않으면 커밋을 막고 이유를 보여 준다. `Merge`·`Revert`·`fixup!` 으로 시작하는 git 자동 메시지는 통과시킨다.
