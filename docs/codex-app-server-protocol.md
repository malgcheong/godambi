# Codex CLI app-server 프로토콜 — 실측 기록

- 실측일: 2026-11-21, codex-cli 0.162.1, macOS(arm64), ChatGPT 로그인(Plus)
- 원문 기록 중 대화 부분만 추려 `crates/nh-daemon/tests/fixtures/codex_*.ndjson` 에 두었다(번역기 테스트가 흘려 넣는다).
- 스키마는 `codex app-server generate-json-schema --out <폴더>` 로 뽑을 수 있다. CLI 버전을 올리면 이 기록과 다시 견준다.
- 코드: 프로세스 `crates/nh-daemon/src/codex_process.rs`, 번역 `crates/nh-daemon/src/codex_translate.rs`.

## 왜 app-server 인가

`codex exec --json` 은 턴 중간에 승인을 받을 수 없다. app-server 는 승인을 서버 → 클라이언트 요청으로 보내 주고,
한 프로세스에서 여러 턴을 이어 가며, 프로세스를 새로 띄워도 스레드 id 로 대화를 이어받는다(실측).

## 실행

```
codex app-server --disable hooks -c 'project_doc_fallback_filenames=["CLAUDE.md"]' [-c 'mcp_servers={}']
```

- 전송은 stdio, 한 줄에 JSON 하나(JSON-RPC 2.0 모양이지만 `"jsonrpc"` 칸은 없다).
- `--disable hooks`: 사용자 전역 훅을 돌리지 않는다(Claude 쪽 `--setting-sources project` 와 같은 뜻). 빼면 턴마다 `hook/started`·`hook/completed` 가 온다.
- `project_doc_fallback_filenames`: 작업 폴더에 `AGENTS.md` 가 없으면 `CLAUDE.md` 를 읽는다. 시험 폴더의 CLAUDE.md 규칙(답 끝에 표시 붙이기)을 따르는 것을 확인했다.
- `mcp_servers={}`: 구성원 설정 `inherit_mcp = false` 일 때 사용자 MCP 서버를 물려주지 않는다. 오류 없이 받아들여지는 것까지만 확인했다.
- 작업 폴더는 `thread/start` 의 `cwd` 로 정한다. 데몬이 준 환경변수(`NH_MEMBER_ID` 등)는 셸 명령까지 물려진다(실측).

## 순서

| 방향 | 메시지 | 비고 |
|---|---|---|
| → | `{"id":1,"method":"initialize","params":{"clientInfo":{"name":..,"title":..,"version":..},"capabilities":{"experimentalApi":false}}}` | 답: `userAgent`, `codexHome`, `platformOs` |
| → | `{"method":"initialized"}` | 알림(id 없음) |
| → | `thread/start` `{cwd, approvalPolicy, sandbox, model?, developerInstructions?}` | 답 `result.thread.id` 가 세션 id, `result.model` 이 실제 모델 |
| → | `thread/resume` `{threadId, excludeTurns:true, ...위와 같음}` | 다른 프로세스에서 만든 스레드도 이어받는다. 이전 대화를 기억한다(실측) |
| → | `thread/fork` `{threadId, excludeTurns:true, ...}` | 새 id 로 갈라진다 |
| → | `turn/start` `{threadId, input:[{"type":"text","text":..,"text_elements":[]}]}` | 답 `result.turn.id` |
| → | `turn/interrupt` `{threadId, turnId}` | 답 `{}`. 곧 `turn/completed` 가 `status:"interrupted"` 로 온다 |

- 성격 글(PERSONA.md + 리포트 규칙)은 `developerInstructions` 로 넣는다. 이어받을 때도 다시 넣는다.
- 승인 방식은 `approvalPolicy:"on-request"` + `sandbox:"workspace-write"`. 작업 폴더 안의 명령과 편집은 묻지 않고,
  네트워크나 폴더 밖이 필요하면 모델이 권한을 올려 달라고 하고 그때 승인 요청이 온다(실측: `curl` 이 샌드박스에서 막힘 → 다시 시도하며 승인 요청).

## 서버 → 클라이언트 알림 (자주 오는 것)

| 메서드 | 쓰는 칸 | 구성원 사건 |
|---|---|---|
| `turn/started` | `turn.id` | 생각 중 |
| `item/started` | `item.type`: `agentMessage` · `reasoning` · `commandExecution` · `fileChange` · `mcpToolCall` · `webSearch` · `contextCompaction` … | 답하는 중 / 툴 호출 카드 |
| `item/agentMessage/delta` | `delta` | 글자 조각 |
| `item/completed` | `agentMessage.text`, `commandExecution.{aggregatedOutput, exitCode, status}`, `fileChange.{changes, status}` | 답변 항목 / 툴 결과 |
| `thread/tokenUsage/updated` | `tokenUsage.last.{inputTokens, outputTokens}`, `modelContextWindow` | 컨텍스트(입력 토큰이 곧 사용량. `cachedInputTokens` 는 그 안에 든다) |
| `turn/completed` | `turn.{status, error.message, durationMs}` | 턴 끝(`completed` · `interrupted` · `failed`) |
| `error` | `error.message`, `willRetry` | 다시 시도하지 않는 것만 알림 |
| `serverRequest/resolved` | `requestId` | 승인 요청이 정리됨 |

- 모든 스레드 알림에 `threadId` 가 붙는다. 하위 에이전트 스레드의 알림은 본 대화에 섞지 않는다.
- `commandExecution.command` 는 `/bin/zsh -lc '...'` 처럼 셸로 감싸져 온다. 모델이 쓴 명령은 `commandActions[0].command`.
- 하나의 `turn/start` 응답이 `turn/started` 알림보다 먼저 오기도 한다. 중단에 쓸 턴 id 는 둘 중 먼저 온 것.
- 그 밖에 `thread/status/changed`(`waitingOnApproval` 표시), `account/rateLimits/updated`(5시간·주간 사용률), `mcpServer/startupStatus/updated` 가 온다. 사용량 한도는 `account/rateLimits/read`로 시작할 때 조회하고 알림으로 갱신한다. 화면에서는 Claude와 별도로 ChatGPT 집계 기간·사용률을 표시한다.
- 구독 로그인으로 돌면 비용(달러)은 오지 않는다.

## 승인 (서버 → 클라이언트 요청)

요청: `{"id":0,"method":"item/commandExecution/requestApproval","params":{threadId, turnId, itemId, command, cwd, commandActions, availableDecisions, ...}}`
(id 는 프로세스마다 0 부터. 같은 `itemId` 의 `item/started` 가 먼저 온다.)

| 메서드 | 허용 | 거절 |
|---|---|---|
| `item/commandExecution/requestApproval` | `{"decision":"accept"}` | `{"decision":"decline"}` |
| `item/fileChange/requestApproval` | `{"decision":"accept"}` | `{"decision":"decline"}` |
| `item/permissions/requestApproval` | `{"permissions":<요청의 permissions>,"scope":"turn"}` | `{"permissions":{}}` |

- 답은 `{"id":<요청 id 그대로(숫자)>,"result":{...}}`.
- 거절하면 그 항목은 `status:"declined"` 로 끝나고 턴은 이어진다. 모델은 거절됐다고 보고한다(실측).
- `cancel` 은 턴 자체를 끝낸다. 쓰지 않는다.
- 다루지 않는 요청(`item/tool/requestUserInput`, `mcpServer/elicitation/request`, `item/tool/call` 등)은 기다리게 두지 않고 바로 `{"error":{"code":-32601,...}}` 로 답한다.

## 고담비 데몬에서 확인한 것 (시험용 데몬, 2026-11-21)

1. 새 대화: 성격 글과 작업 폴더 CLAUDE.md 를 따랐다. 모델은 `~/.codex/config.toml` 의 기본 모델.
2. 작업 폴더 안 명령은 묻지 않고 실행, 결과가 툴 카드에 붙음. 네트워크 명령은 샌드박스에서 막힘 → 승인 요청 → 거절 → 「거절돼서 실행하지 않았어요」.
3. `sleep 20` 중 중단 → 바로 「중단했어요」, 상태 한가함.
4. 데몬을 껐다 켠 뒤 같은 구성원에게 물으니 이전 대화를 기억했다(`thread/resume`).
5. 설정 창에서 AI 도구를 바꿔 저장하면 `member.toml` 의 `engine` 이 바뀌고 새 대화로 넘어간다.

## 아직 못 본 것

- 파일 편집 승인(`item/fileChange/requestApproval`), 권한 요청(`item/permissions/requestApproval`)의 실물. 스키마대로만 만들었다.
- 컨텍스트 자동 압축(`contextCompaction`)과 실패한 턴(`status:"failed"`)의 실물.
- Windows 에서 `codex.cmd` 를 띄우는 것.
