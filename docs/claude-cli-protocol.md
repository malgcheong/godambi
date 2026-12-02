# Claude Code CLI 헤드리스 프로토콜 — 실측 기록

- 실측일: 2026-11-17, Claude Code 2.1.326, Windows 11
- 도구: `spikes/claude-capture/capture.py` (원문 로그는 `spikes/claude-capture/out/*.ndjson`, git 제외), `tools/live_check.py`
- 공식 문서에 없는 부분이 섞여 있다. CLI 버전을 올리면 이 실험을 다시 돌려 확인한다.

## 실행 인자

```
claude -p --input-format stream-json --output-format stream-json --verbose
       --include-partial-messages --replay-user-messages
       --permission-mode default --permission-prompt-tool stdio
       [--session-id <uuid> | --resume <id>] [--model ..] [--append-system-prompt ..]
```

- 작업 폴더는 프로세스의 cwd 로 정해진다.
- stdin 을 닫으면 종료 코드 0 으로 끝난다.
- `--bare` 는 구독 로그인을 읽지 않으므로 쓰지 않는다.

## 입력 (stdin, 한 줄에 JSON 하나)

| 용도 | 형식 |
|---|---|
| 사용자 메시지 | `{"type":"user","message":{"role":"user","content":"..."},"parent_tool_use_id":null}` |
| 턴 중단 | `{"type":"control_request","request_id":"<임의>","request":{"subtype":"interrupt"}}` |
| 권한 허용 | `{"type":"control_response","response":{"subtype":"success","request_id":"<요청의 id>","response":{"behavior":"allow","updatedInput":{...요청의 input...}}}}` |
| 권한 거절 | 위와 같고 `"response":{"behavior":"deny","message":"<사유>"}` |

- 한 프로세스에 메시지를 여러 번 보내 여러 턴을 이어갈 수 있다. 앞 턴의 `result` 를 받은 뒤 다음 메시지를 보낸다.
- 중단하면 `control_response`(`still_queued` 포함)가 먼저 오고, 그 턴은 `result` / `error_during_execution` 으로 끝난다. 프로세스와 세션은 살아 있고 다음 턴이 정상 동작한다.

## 출력 (stdout, 한 줄에 JSON 하나)

| type / subtype | 내용 | 쓰임 |
|---|---|---|
| `system` / `init` | `session_id`, `model`, `cwd`, `permissionMode`, `capabilities`, `tools` | **턴마다 다시 나온다.** 세션 시작 신호로 한 번만 처리할 것 |
| `system` / `status` | `status: "requesting"` | API 호출 시작 |
| `system` / `thinking_tokens` | `estimated_tokens` | 생각 중 표시 |
| `system` / `hook_started` · `hook_progress` · `hook_response` | 사용자 설정의 훅 실행 내역 | 무시하거나 디버그 로그 |
| `system` / `informational` | 경고 문구 | 로그 |
| `system` / `compact_boundary` | `compact_metadata.trigger`, `pre_tokens` | 자동 압축 발생 (문서 기준, 미실측) |
| `user` | 보낸 메시지의 되울림, 또는 툴 결과(`tool_result`) | 채팅 기록, 툴 완료 |
| `assistant` | 블록 하나씩(`thinking` / `text` / `tool_use`), `message.usage` | 채팅 기록, 툴 시작, 컨텍스트 사용량 |
| `stream_event` | API 원본 스트림(`content_block_delta` 등) | 글자 단위 스트리밍 |
| `control_request` / `can_use_tool` | `request_id`, `tool_name`, `input`, `description`, `permission_suggestions`, `tool_use_id` | 권한 승인 창 |
| `control_response` | 내가 보낸 `control_request` 의 답 | 중단 확인 |
| `rate_limit_event` | `rate_limit_info.status`, `rateLimitType`, `resetsAt`, `unifiedWindows.five_hour.utilization`, `seven_day.utilization` | 사용량 한도 게이지, 한도 도달 판정 |
| `result` | `subtype`, `is_error`, `result`, `usage`, `modelUsage`, `permission_denials`, `total_cost_usd` | 턴 종료 |

## 컨텍스트 사용률

- 분자: 가장 최근 `assistant.message.usage` 의 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`
- 분모: `result.modelUsage.<모델>.contextWindow` (실측에서 1,000,000 으로 왔다)
- `result.modelUsage` 의 토큰 수는 프로세스 누적값이라 분자로 쓰면 안 된다.
- 빈 세션의 시작 사용량이 약 37,500 토큰이었다(시스템 프롬프트, 툴 정의, CLAUDE.md).

## 권한

- `--permission-prompt-tool stdio` 를 주면 승인 요청이 `control_request` / `can_use_tool` 로 온다. 훅을 따로 만들 필요가 없다.
- 읽기 전용 명령(`echo`)은 묻지 않고 실행됐다. `Write` 는 물었다.
- 거절하면 그 툴 호출은 실패 결과로 모델에 전달되고, `result.permission_denials` 에 목록이 남는다.
- `permission_suggestions` 에 "이번 세션은 편집 자동 허용" 같은 제안이 실려 온다. "항상 허용" 버튼에 쓸 수 있다(응답 형식은 미실측).

## 에이전트용 실행 설정 (데몬이 쓰는 값)

`--setting-sources project --permission-mode acceptEdits --permission-prompt-tool stdio --strict-mcp-config`

| 확인한 것 | 결과 |
|---|---|
| `--setting-sources project` | 사용자 전역 훅이 실행되지 않는다. 구독 로그인은 그대로 동작한다 |
| `acceptEdits` | `Write` 는 묻지 않는다. 작업 폴더 안의 `mkdir` 같은 파일 정리 명령도 묻지 않는다. `git init` 은 묻는다 |
| `--strict-mcp-config` | 계정에 연결된 MCP 서버를 빼서 빈 세션의 시작 사용량이 약 37,500 → 25,800 토큰으로 준다 |
| `CLAUDE_CODE_GIT_BASH_PATH` | 넘겨주면 셸 툴이 Bash 로 돈다. 이 PC 의 Git 은 `C:\Git` 에 있다(`Program Files` 아님) |
| `--resume <세션>` | 데몬을 껐다 켠 뒤 이어받아 앞선 대화를 기억한다. 세션 ID 는 그대로다 |
| `--append-system-prompt-file` | 구성원의 `PERSONA.md` 를 붙이는 데 쓴다 |

## 데몬이 죽었을 때

데몬이 강제 종료되면 stdin 파이프가 닫히고, claude 프로세스는 스스로 끝난다. 고아 프로세스가 남지 않는 것을 확인했다.
다만 claude 가 띄운 손자 프로세스(오래 도는 셸 명령)까지 정리되는지는 확인하지 않았다.

## 아직 실측하지 않은 것

- 사용량 한도에 실제로 닿았을 때의 `rate_limit_event.status` 값과 `result` 모양
- `compact_boundary` 실물
- 권한 응답에 `updatedPermissions` 를 실어 "항상 허용" 하기
- 이어받을 세션이 사라졌을 때의 종료 모양(데몬은 "첫 신호 전에 종료" 로 판단해 새 세션으로 넘어간다)
