"""Claude Code CLI 헤드리스 입출력 실측 도구.

claude 프로세스 하나를 stream-json 입출력으로 띄우고, 시나리오대로 stdin 에 쓰면서
stdout 의 모든 줄을 시각과 함께 기록한다.

사용: python capture.py <시나리오> [모델]
시나리오: turns | interrupt | permission
결과: out/<시나리오>.ndjson (원문 전체), 화면에는 요약만.
"""
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
WORK = os.path.join(HERE, "work")


def find_claude():
    path = shutil.which("claude.exe") or shutil.which("claude")
    if not path:
        raise SystemExit("claude 실행 파일을 찾지 못함")
    return path


class Proc:
    def __init__(self, scenario, extra_args, model, env=None):
        os.makedirs(OUT, exist_ok=True)
        os.makedirs(WORK, exist_ok=True)
        self.log = open(os.path.join(OUT, scenario + ".ndjson"), "w", encoding="utf-8")
        self.t0 = time.time()
        self.q = queue.Queue()
        args = [
            find_claude(), "-p",
            "--input-format", "stream-json",
            "--output-format", "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--replay-user-messages",
            "--model", model,
        ] + extra_args
        self.record("spawn", {"args": args[1:], "cwd": WORK})
        self.p = subprocess.Popen(
            args, cwd=WORK, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, encoding="utf-8", errors="replace", bufsize=1,
            env=dict(os.environ, **(env or {})),
        )
        threading.Thread(target=self._pump, args=(self.p.stdout, "out"), daemon=True).start()
        threading.Thread(target=self._pump, args=(self.p.stderr, "err"), daemon=True).start()

    def record(self, direction, payload):
        row = {"t": round(time.time() - self.t0, 3), "dir": direction, "data": payload}
        self.log.write(json.dumps(row, ensure_ascii=False) + "\n")
        self.log.flush()

    def _pump(self, stream, name):
        for line in stream:
            line = line.rstrip("\n")
            if not line:
                continue
            if name == "err":
                self.record("stderr", line)
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                self.record("stdout-raw", line)
                continue
            self.record("stdout", msg)
            self.q.put(msg)
        self.q.put({"type": "__eof__", "stream": name})

    def send(self, obj):
        self.record("stdin", obj)
        self.p.stdin.write(json.dumps(obj, ensure_ascii=False) + "\n")
        self.p.stdin.flush()

    def user(self, text):
        self.send({"type": "user", "message": {"role": "user", "content": text},
                   "parent_tool_use_id": None})

    def wait_for(self, pred, timeout=180, on_each=None):
        """pred 가 참인 메시지가 올 때까지 읽는다. 못 받으면 None."""
        end = time.time() + timeout
        while time.time() < end:
            try:
                msg = self.q.get(timeout=1)
            except queue.Empty:
                continue
            if on_each:
                on_each(msg)
            if msg.get("type") == "__eof__" and msg.get("stream") == "out":
                return None
            if pred(msg):
                return msg
        return None

    def close(self):
        try:
            self.p.stdin.close()
        except OSError:
            pass
        try:
            code = self.p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.p.kill()
            code = "killed-after-timeout"
        self.record("exit", {"code": code})
        self.log.close()
        return code


def is_result(m):
    return m.get("type") == "result"


def brief(m):
    """화면 요약 한 줄."""
    t = m.get("type")
    if t == "stream_event":
        return None
    sub = m.get("subtype") or (m.get("request") or {}).get("subtype") or ""
    extra = ""
    if t == "assistant":
        blocks = m["message"].get("content", [])
        extra = ",".join(b.get("type", "?") for b in blocks) + " usage=" + json.dumps(m["message"].get("usage", {}))[:200]
    elif t == "result":
        extra = "is_error=%s stop=%s usage=%s" % (m.get("is_error"), m.get("stop_reason"), json.dumps(m.get("usage", {}))[:200])
        extra += " modelUsage=" + json.dumps(m.get("modelUsage", {}))[:400]
    elif t in ("control_request", "control_response"):
        extra = json.dumps(m, ensure_ascii=False)[:500]
    elif t == "system":
        extra = json.dumps({k: v for k, v in m.items() if k not in ("tools", "slash_commands", "skills", "agents", "plugins", "mcp_servers")}, ensure_ascii=False)[:400]
    return "%s/%s %s" % (t, sub, extra)


def show(m):
    line = brief(m)
    if line:
        print("  <", line)


def scenario_turns(model):
    pr = Proc("turns", ["--session-id", str(uuid.uuid4())], model)
    pr.user("한 단어로만 답해: 사과는 영어로?")
    r1 = pr.wait_for(is_result, on_each=show)
    print("첫 턴 결과 받음:", bool(r1))
    pr.user("방금 내가 물어본 과일이 뭐였지? 한 단어로.")
    r2 = pr.wait_for(is_result, on_each=show)
    print("둘째 턴 결과 받음:", bool(r2), "| 답:", (r2 or {}).get("result"))
    print("종료 코드:", pr.close())


def scenario_interrupt(model):
    pr = Proc("interrupt", [], model)
    pr.user("1부터 400까지 숫자를 한 줄에 하나씩 전부 써줘. 생략하지 마.")
    first = pr.wait_for(lambda m: m.get("type") == "stream_event"
                        and m.get("event", {}).get("type") == "content_block_delta", on_each=show)
    print("스트리밍 시작 확인:", bool(first))
    time.sleep(1.5)
    pr.send({"type": "control_request", "request_id": "req_int_1", "request": {"subtype": "interrupt"}})
    t_sent = time.time()
    r = pr.wait_for(is_result, timeout=60, on_each=show)
    print("인터럽트 뒤 결과:", (r or {}).get("subtype"), "| 걸린 시간 %.1fs" % (time.time() - t_sent))
    pr.user("살아 있으면 '네' 한 글자만.")
    r2 = pr.wait_for(is_result, timeout=90, on_each=show)
    print("인터럽트 뒤 다음 턴:", (r2 or {}).get("result"))
    print("종료 코드:", pr.close())


def scenario_permission(model):
    pr = Proc("permission", ["--permission-mode", "default", "--permission-prompt-tool", "stdio"], model)
    seen = []

    def on_each(m):
        show(m)
        if m.get("type") == "control_request":
            req = m.get("request", {})
            seen.append(req)
            if req.get("subtype") == "can_use_tool":
                # 첫 요청은 허용, 둘째 요청은 거절해서 두 응답 형식을 다 본다.
                allow = len([s for s in seen if s.get("subtype") == "can_use_tool"]) == 1
                body = ({"behavior": "allow", "updatedInput": req.get("input", {})} if allow
                        else {"behavior": "deny", "message": "사용자가 거절함"})
                pr.send({"type": "control_response",
                         "response": {"subtype": "success", "request_id": m.get("request_id"), "response": body}})

    pr.user("Write 도구로 note1.txt 에 'one' 을 쓰고, 그다음 Write 도구로 note2.txt 에 'two' 를 써줘. 순서대로 각각 한 번씩만 시도하고, 거절되면 다시 시도하지 말고 결과만 한 줄로 알려줘.")
    r = pr.wait_for(is_result, timeout=180, on_each=on_each)
    print("결과:", (r or {}).get("subtype"), "| 권한 거절 목록:", json.dumps((r or {}).get("permission_denials"), ensure_ascii=False)[:400])
    print("받은 control_request 종류:", [s.get("subtype") for s in seen])
    print("종료 코드:", pr.close())


def scenario_scoped(model):
    """에이전트용 설정 범위: 전역 설정 제외, 편집 자동 허용, 명령만 묻기, Git Bash 경로 전달."""
    pr = Proc("scoped", ["--setting-sources", "project", "--permission-mode", "acceptEdits",
                         "--permission-prompt-tool", "stdio"], model,
              env={"CLAUDE_CODE_GIT_BASH_PATH": "C:/Git/bin/bash.exe"})
    asked = []

    def on_each(m):
        show(m)
        if m.get("type") == "control_request" and m.get("request", {}).get("subtype") == "can_use_tool":
            req = m["request"]
            asked.append(req.get("tool_name"))
            pr.send({"type": "control_response", "response": {
                "subtype": "success", "request_id": m.get("request_id"),
                "response": {"behavior": "allow", "updatedInput": req.get("input", {})}}})

    pr.user("Write 도구로 scoped.txt 에 'ok' 를 쓰고, 그다음 Bash 도구로 `mkdir scoped_dir` 를 실행해줘. 각각 한 번씩만.")
    r = pr.wait_for(is_result, timeout=180, on_each=on_each)
    print("결과:", (r or {}).get("subtype"), "| 승인을 물은 툴:", asked)
    print("종료 코드:", pr.close())


if __name__ == "__main__":
    name = sys.argv[1]
    model = sys.argv[2] if len(sys.argv) > 2 else "haiku"
    {"turns": scenario_turns, "interrupt": scenario_interrupt, "permission": scenario_permission, "scoped": scenario_scoped}[name](model)
