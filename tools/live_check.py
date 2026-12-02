"""데몬 통합 검증: 실제 claude 를 붙여 계약대로 동작하는지 끝에서 끝까지 확인한다.

임시 데이터 폴더와 시험용 포트로 데몬을 띄우고, WebSocket 으로 명령을 보내며 결과를 판정한다.
실제 호출이 일어나므로 구독 사용량을 조금 쓴다(모델은 haiku).

사용: python tools/live_check.py [단계 ...]
단계: basic queue permission model members assign interrupt restart origin rotate  (생략하면 전부)
"""
import asyncio
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

import websockets

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXE = os.path.join(ROOT, "target", "debug", "sudal-daemon.exe" if os.name == "nt" else "sudal-daemon")
NH = os.path.join(ROOT, "target", "debug", "sudal.exe" if os.name == "nt" else "sudal")


def free_port():
    """비어 있는 포트를 고른다. 다른 데몬이나 시험용 가짜 데몬과 겹치지 않게 한다."""
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


PORT = free_port()
URL = f"ws://127.0.0.1:{PORT}"
MEMBER = "lead"
ASKER = "asker"
WORKER = "worker"
DATA_DIR = ""

results = []
MODEL_STEP_RAN = False


def check(name, ok, detail=""):
    results.append((name, ok))
    print(("  통과  " if ok else "  실패  ") + name + (f"  ({detail})" if detail else ""))


class Daemon:
    def __init__(self, data_dir, port=None):
        self.data_dir = data_dir
        self.port = port or PORT
        self.log = open(os.path.join(data_dir, "daemon.log"), "ab")
        self.p = None

    def start(self):
        env = dict(os.environ, NH_LOG="debug")
        self.p = subprocess.Popen([EXE, "--data-dir", self.data_dir, "--port", str(self.port)],
                                  stdout=self.log, stderr=self.log, env=env)
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                import socket
                socket.create_connection(("127.0.0.1", self.port), timeout=0.3).close()
                return
            except OSError:
                if self.p.poll() is not None:
                    raise SystemExit("데몬이 바로 끝났어요. 로그: " + self.log.name)
                time.sleep(0.2)
        raise SystemExit("데몬 포트가 열리지 않았어요")

    def stop(self):
        if self.p and self.p.poll() is None:
            self.p.kill()
            self.p.wait()


class Client:
    def __init__(self, ws):
        self.ws = ws
        self.seen = []

    async def send(self, **msg):
        await self.ws.send(json.dumps(msg, ensure_ascii=False))

    async def recv(self, timeout=120):
        msg = json.loads(await asyncio.wait_for(self.ws.recv(), timeout))
        self.seen.append(msg)
        return msg

    async def until(self, pred, timeout=180, on_each=None):
        """pred 가 참인 메시지까지 읽고, 그동안 받은 메시지 전부를 돌려준다."""
        got = []
        end = time.time() + timeout
        while True:
            msg = await self.recv(max(1, end - time.time()))
            got.append(msg)
            if on_each:
                await on_each(msg)
            if pred(msg):
                return got

    async def turn(self, text, timeout=180, on_each=None, member=MEMBER):
        await self.send(type="send_message", member_id=member, text=text)
        return await self.until(lambda m: m["type"] == "turn_finished" and m["member_id"] == member, timeout, on_each)


def kinds(msgs, kind):
    return [m["item"]["kind"] for m in msgs
            if m["type"] in ("item_added", "item_updated") and m["item"]["kind"]["kind"] == kind]


def answers(msgs):
    return [k["text"] for m in msgs if m["type"] == "item_added"
            for k in [m["item"]["kind"]] if k["kind"] == "assistant_text"]


def outcome(msgs):
    return [m["outcome"] for m in msgs if m["type"] == "turn_finished"]


async def connect(url=None):
    ws = await websockets.connect(url or URL, max_size=None)
    client = Client(ws)
    hello = await client.recv(10)
    return client, hello


async def step_basic():
    print("[basic] 접속, 기록, 첫 턴")
    c, hello = await connect()
    member = hello["members"][0]
    check("Hello 에 구성원이 온다", hello["type"] == "hello" and member["id"] == MEMBER, member["status"]["state"])
    await c.send(type="get_history", member_id=MEMBER, limit=100)
    history = (await c.until(lambda m: m["type"] == "history", 10))[-1]
    check("처음 기록은 비어 있다", history["items"] == [] and history["streaming_text"] == "")

    msgs = await c.turn("한 단어로만 답해: 사과는 영어로?")
    user = kinds(msgs, "user_text")
    ans = answers(msgs)
    deltas = "".join(m["text"] for m in msgs if m["type"] == "text_delta")
    check("보낸 메시지가 항목으로 남는다", len(user) == 1 and "사과" in user[0]["text"])
    check("답변이 온다", len(ans) == 1 and "apple" in ans[0].lower(), repr(ans))
    check("스트리밍 글자를 이으면 답변과 같다", deltas == "".join(ans), repr(deltas))
    check("턴이 성공으로 끝난다", outcome(msgs) == ["success"])
    updates = [m["member"] for m in msgs if m["type"] == "member_updated"]
    states = [u["status"]["state"] for u in updates]
    last = updates[-1]
    check("상태가 시작 -> 대기로 흐른다", states[0] == "starting" and states[-1] == "idle", " > ".join(states))
    ctx = last["context"] or {}
    check("컨텍스트 사용량과 창 크기를 안다", ctx.get("used_tokens", 0) > 1000 and ctx.get("window_tokens", 0) > 0, str(ctx))
    check("모델 이름을 안다", bool(last["model"]), str(last["model"]))
    check("사용량 한도 정보가 온다", any(m["type"] == "rate_limit" for m in c.seen))
    await c.ws.close()
    return ctx.get("used_tokens", 0)


async def step_queue():
    print("[queue] 턴 도중에 보낸 메시지는 줄을 선다")
    c, _ = await connect()
    await c.send(type="send_message", member_id=MEMBER, text="숫자 1 만 답해.")
    await c.send(type="send_message", member_id=MEMBER, text="숫자 2 만 답해.")
    first = await c.until(lambda m: m["type"] == "turn_finished")
    second = await c.until(lambda m: m["type"] == "turn_finished")
    a1, a2 = answers(first), answers(second)
    check("두 턴이 순서대로 끝난다", "1" in "".join(a1) and "2" in "".join(a2), f"{a1} / {a2}")
    await c.ws.close()


async def step_permission():
    print("[permission] 기본은 자동 승인, approval = ask 인 구성원만 묻는다")
    c, _ = await connect()
    asked = []

    def answer(decision):
        async def on_each(m):
            if m["type"] == "permission_requested":
                asked.append(m["request"])
                await c.send(type="resolve_permission", member_id=m["request"]["member_id"],
                             request_id=m["request"]["request_id"], **decision)
        return on_each

    def waited(msgs):
        return any(m["type"] == "member_updated" and m["member"]["status"]["state"] == "waiting_permission" for m in msgs)

    # 자동 승인 구성원
    msgs = await c.turn("Bash 도구로 `git init auto_repo` 를 한 번만 실행하고 결과를 한 줄로 알려줘.", on_each=answer({"decision": "allow"}))
    done = [k for k in kinds(msgs, "tool_call") if k["result"]]
    check("자동 승인: 묻지 않고 실행된다", asked == [] and any(k["name"] == "Bash" and not k["result"]["is_error"] for k in done),
          f"물은 횟수 {len(asked)}")
    check("자동 승인: 승인 대기 상태가 보이지 않는다", not waited(msgs))
    check("자동 승인: 실행 내역이 툴 항목으로 남는다", any("git init auto_repo" in k["summary"] for k in done))

    # 묻는 구성원
    msgs = await c.turn("Write 도구로 live_note.txt 에 'hello' 를 써줘. 다른 일은 하지 마.", on_each=answer({"decision": "allow"}), member=ASKER)
    done = [k for k in kinds(msgs, "tool_call") if k["result"]]
    check("묻기: 파일 쓰기는 묻지 않는다", asked == [] and any(k["name"] == "Write" and not k["result"]["is_error"] for k in done))

    msgs = await c.turn("Bash 도구로 `git init live_repo` 를 한 번만 실행하고 결과를 한 줄로 알려줘.", on_each=answer({"decision": "allow"}), member=ASKER)
    resolved = [m for m in msgs if m["type"] == "permission_resolved"]
    done = [k for k in kinds(msgs, "tool_call") if k["result"]]
    check("묻기: 명령 실행은 승인을 묻는다", len(asked) == 1 and asked[0]["tool_name"] == "Bash", str([a["summary"] for a in asked]))
    check("묻기: 허용하면 실행되고 결과가 채워진다", len(resolved) >= 1 and any(not k["result"]["is_error"] for k in done))
    check("묻기: 승인 대기 상태가 보인다", waited(msgs))

    asked.clear()
    msgs = await c.turn("Bash 도구로 `git init live_repo2` 를 한 번만 시도해줘. 거절되면 다시 시도하지 말고 한 줄로 알려줘.",
                        on_each=answer({"decision": "deny", "message": "검증 중이라 거절해요"}), member=ASKER)
    done = [k for k in kinds(msgs, "tool_call") if k["result"]]
    check("묻기: 거절하면 툴이 실패로 끝난다", len(asked) == 1 and any(k["result"]["is_error"] for k in done) and outcome(msgs) == ["success"])
    await c.ws.close()


async def step_model():
    print("[model] 모델을 바꾸면 다음 턴부터 적용되고 대화가 이어진다")
    c, hello = await connect()
    ids = [m["id"] for m in hello["models"]]
    check("Hello 에 모델 목록이 온다", "claude-sonnet-5-5" in ids and "claude-haiku-5-5" in ids, str(ids))

    async def choose(model):
        await c.send(type="set_model", member_id=MEMBER, model=model)
        got = await c.until(lambda m: m["type"] == "member_updated" and m["member"]["id"] == MEMBER, 10)
        return got[-1]["member"]

    member = await choose("claude-sonnet-5-5")
    check("고른 모델이 구성원에 반영된다", member["model_choice"] == "claude-sonnet-5-5", str(member["model_choice"]))
    msgs = await c.turn("내가 이 대화에서 맨 처음 물어본 과일이 뭐였지? 한 단어로.")
    last = [m["member"] for m in msgs if m["type"] == "member_updated"][-1]
    ans = "".join(answers(msgs))
    check("다음 턴은 새 모델이 답한다", "sonnet" in (last["model"] or ""), str(last["model"]))
    check("모델을 바꿔도 대화를 기억한다", "사과" in ans or "apple" in ans.lower(), repr(ans))

    member = await choose(None)
    check("기본값을 고르면 선택이 비워진다", member["model_choice"] is None, str(member["model_choice"]))
    member = await choose("claude-haiku-5-5")
    check("다시 고를 수 있다", member["model_choice"] == "claude-haiku-5-5")
    await c.send(type="set_model", member_id=MEMBER, model="--dangerously-skip-permissions")
    err = await c.until(lambda m: m["type"] == "error", 10)
    check("옵션처럼 생긴 모델 이름은 거절한다", "모델 이름" in err[-1]["message"], err[-1]["message"])
    await c.ws.close()


async def step_members():
    print("[members] 실행 중에 구성원을 고치고, 더하고, 순서를 바꾸고, 뺀다")
    c, hello = await connect()
    workspace = hello["members"][0]["cwd"]

    await c.send(type="get_member_profile", member_id=MEMBER)
    profile = (await c.until(lambda m: m["type"] == "member_profile", 10))[-1]
    check("성격 글을 받는다", profile["member_id"] == MEMBER and len(profile["persona"]) > 20, f"{len(profile['persona'])}자")

    look = {"skin": "#f2c9a4", "hair": "#222222", "hair_style": "bob", "top": "#aa66cc", "bottom": "#333333",
            "shoes": "#111111", "long_sleeves": True, "glasses": False, "height": 0.6}
    edit = {"id": MEMBER, "name": "큰누나", "role": "팀장", "cwd": workspace, "model": "claude-haiku-5-5", "approval": "auto",
            "look": look, "bubbles": {"thinking": "가만 있어 봐", "idle": "  "}, "persona": profile["persona"] + "\n- 답 끝에 꼭 '끝.' 이라고 붙인다.\n"}
    await c.send(type="save_member", member=edit)
    got = []

    async def keep(m):
        got.append(m)

    # 성격 글의 답과 구성원 갱신은 어느 쪽이 먼저 올지 정해져 있지 않다.
    await c.until(lambda m: any(x["type"] == "member_profile" for x in got)
                  and any(x["type"] == "member_updated" and x["member"]["name"] == "큰누나" for x in got), 10, keep)
    updated = [m["member"] for m in got if m["type"] == "member_updated" and m["member"]["id"] == MEMBER][-1]
    check("이름·생김새·말풍선이 바로 바뀐다",
          updated["name"] == "큰누나" and updated["look"]["hair_style"] == "bob" and updated["bubbles"] == {"thinking": "가만 있어 봐"},
          f"{updated['name']} {updated['bubbles']}")
    check("고친 성격 글이 돌아온다", "끝." in [m for m in got if m["type"] == "member_profile"][-1]["persona"])
    msgs = await c.turn("한 단어로만 답해: 물은 영어로?")
    check("성격 글은 다음 턴부터 반영된다", "끝." in "".join(answers(msgs)), repr(answers(msgs)))

    worker = {"id": WORKER, "name": "일꾼", "role": "받은 일을 한다", "cwd": workspace, "model": "claude-haiku-5-5",
              "approval": "auto", "look": None, "bubbles": {}, "persona": None}
    await c.send(type="save_member", member=worker)
    got = await c.until(lambda m: m["type"] == "hello", 10)
    ids = [m["id"] for m in got[-1]["members"]]
    check("새 구성원이 생기고 모든 화면에 다시 알린다", ids == [MEMBER, ASKER, WORKER], str(ids))
    await c.send(type="get_member_profile", member_id=WORKER)
    persona = (await c.until(lambda m: m["type"] == "member_profile" and m["member_id"] == WORKER, 10))[-1]["persona"]
    check("새 구성원에게 기본 성격 글을 써 준다", "일꾼" in persona and "모두가 지키는 것" in persona)

    await c.send(type="reorder_members", ids=[WORKER, MEMBER, ASKER])
    got = await c.until(lambda m: m["type"] == "hello", 10)
    check("순서를 바꾼다", [m["id"] for m in got[-1]["members"]] == [WORKER, MEMBER, ASKER])
    await c.send(type="reorder_members", ids=[MEMBER, ASKER, WORKER])
    await c.until(lambda m: m["type"] == "hello", 10)

    errors = []
    for bad in ({**worker, "id": "Bad Id"}, {**worker, "id": "ghost", "cwd": os.path.join(os.path.dirname(DATA_DIR), "nh-없는-폴더-" + str(os.getpid()))},
                {**worker, "id": "ghost", "look": {**look, "skin": "red"}}):
        await c.send(type="save_member", member=bad)
        errors.append((await c.until(lambda m: m["type"] == "error", 10))[-1]["message"])
    await c.send(type="reorder_members", ids=[MEMBER])
    errors.append((await c.until(lambda m: m["type"] == "error", 10))[-1]["message"])
    check("잘못된 요청은 이유를 말한다",
          "소문자" in errors[0] and "작업 폴더가 없어요" in errors[1] and "#rrggbb" in errors[2] and "빠짐없이" in errors[3],
          " / ".join(e[:24] for e in errors))

    temp = {**worker, "id": "temp", "name": "잠깐"}
    await c.send(type="save_member", member=temp)
    await c.until(lambda m: m["type"] == "hello", 10)
    await c.send(type="remove_member", member_id="temp")
    got = await c.until(lambda m: m["type"] == "hello", 10)
    trash = os.path.join(DATA_DIR, "members", ".trash")
    check("구성원을 빼면 명단에서 사라지고 폴더는 치워 둔다",
          "temp" not in [m["id"] for m in got[-1]["members"]] and os.path.isdir(trash) and len(os.listdir(trash)) == 1)
    await c.ws.close()


def nh(*args, member=None, stdin=None):
    env = dict(os.environ, NH_DAEMON_URL=URL)
    env.pop("NH_MEMBER_ID", None)
    if member:
        env["NH_MEMBER_ID"] = member
    done = subprocess.run([NH, *args], env=env, input=stdin.encode("utf-8") if stdin else None,
                          capture_output=True, timeout=60)
    return done.returncode, (done.stdout + done.stderr).decode("utf-8", "replace")


def handoffs(msgs, member):
    return [m["item"]["kind"] for m in msgs
            if m["type"] == "item_added" and m["item"]["member_id"] == member and m["item"]["kind"]["kind"] == "handoff"]


async def step_assign():
    print("[assign] 일을 넘기고 결과를 돌려받는다")
    code, out = nh("team")
    check("sudal team 이 명단을 보여 준다", code == 0 and WORKER in out and MEMBER in out, out.splitlines()[1][:60] if code == 0 else out[:80])
    code, out = nh("manuals")
    check("sudal manuals 가 매뉴얼을 보여 준다", code == 0 and "새 매뉴얼 만들기" in out, out[:50])
    code, out = nh("assign", "nobody", "아무 일", member=MEMBER)
    check("없는 사람에게는 넘기지 못한다", code != 0 and "찾을 수 없어요" in out, out[:60])
    code, out = nh("assign", MEMBER, "나한테", member=MEMBER)
    check("자기 자신에게는 넘기지 못한다", code != 0 and "자기 자신" in out, out[:60])

    # 1. 화면이 직접 넘긴다(맡긴 사람 = 팀장). 결과가 팀장에게 돌아와 팀장의 턴이 돈다.
    c, _ = await connect()
    await c.send(type="assign", **{"from": MEMBER}, to=WORKER, text="6 곱하기 7 의 답을 숫자로만 답해.", repo=None)
    seen = []
    done = set()

    async def collect(m):
        seen.append(m)
        if m["type"] == "turn_finished":
            done.add(m["member_id"])

    await c.until(lambda m: {WORKER, MEMBER} <= done, 240, collect)
    assigned = [m for m in seen if m["type"] == "assigned"]
    lead_notes, worker_notes = handoffs(seen, MEMBER), handoffs(seen, WORKER)
    check("넘겼다는 답이 온다", len(assigned) == 1 and assigned[0]["to"] == WORKER)
    check("맡은 사람의 대화에 넘겨받은 일이 남는다",
          len(worker_notes) == 1 and worker_notes[0]["from"] == MEMBER and not worker_notes[0]["result"])
    check("맡긴 사람의 대화에 넘긴 일과 돌아온 결과가 남는다",
          [n["result"] for n in lead_notes] == [False, True] and "42" in lead_notes[1]["text"], str([n["text"][:20] for n in lead_notes]))
    lead_answer = "".join(k["text"] for m in seen if m["type"] == "item_added" and m["item"]["member_id"] == MEMBER
                          for k in [m["item"]["kind"]] if k["kind"] == "assistant_text")
    check("결과를 받은 팀장이 이어서 답한다", "42" in lead_answer, repr(lead_answer[-60:]))

    # 2. 에이전트가 스스로 sudal 명령으로 넘긴다.
    seen.clear()
    done.clear()
    await c.send(type="send_message", member_id=MEMBER,
                 text=f"지금 바로 Bash 로 sudal 명령을 써서 `{WORKER}` 에게 '8 더하기 9 의 답을 숫자로만 답해' 라는 일을 넘겨. 직접 계산하지 말고, 넘긴 뒤에는 넘겼다고만 말하고 턴을 끝내.")
    # 팀장의 턴이 두 번 끝난다: 넘긴 턴, 결과를 받은 턴.
    finished = []

    async def collect2(m):
        seen.append(m)
        if m["type"] == "turn_finished":
            finished.append(m["member_id"])

    await c.until(lambda m: finished.count(MEMBER) >= 2 and WORKER in finished, 300, collect2)
    lead_notes = handoffs(seen, MEMBER)
    used_nh = any(m["type"] == "item_added" and m["item"]["member_id"] == MEMBER and m["item"]["kind"]["kind"] == "tool_call"
                  and "assign" in m["item"]["kind"]["summary"] for m in seen)
    check("에이전트가 sudal assign 을 직접 부른다", used_nh)
    check("그렇게 넘긴 일도 결과가 돌아온다",
          [n["result"] for n in lead_notes] == [False, True] and "17" in lead_notes[1]["text"], str([n["text"][:30] for n in lead_notes]))
    await c.ws.close()

    db = sqlite3.connect(os.path.join(DATA_DIR, "sudal-gym.db"))
    tasks = db.execute("SELECT from_member, to_member, status FROM tasks WHERE origin = 'handoff' ORDER BY id").fetchall()
    # 대화로 시킨 일도 업무로 남는다. 에이전트가 넘긴 일은 그때 하던 업무 아래에 달린다.
    missions = db.execute("SELECT id, status, result FROM tasks WHERE origin = 'user' AND to_member = ? ORDER BY id", (MEMBER,)).fetchall()
    linked = db.execute("SELECT t.parent, p.origin, p.to_member FROM tasks t JOIN tasks p ON p.id = t.parent "
                        "WHERE t.origin = 'handoff' AND t.from_member = ? ORDER BY t.id DESC LIMIT 1", (MEMBER,)).fetchall()
    db.close()
    check("넘긴 일이 모두 끝난 것으로 기록된다", tasks == [(MEMBER, WORKER, "done")] * 2, str(tasks))
    check("대화로 시킨 일도 업무로 남고 모두 끝난다", len(missions) >= 1 and all(m[1] == "done" and m[2] for m in missions),
          str([(m[0], m[1]) for m in missions]))
    check("에이전트가 넘긴 일은 시킨 업무 아래에 달린다", linked == [(missions[-1][0], "user", MEMBER)] if missions else False, str(linked))
    check("넘긴 일의 결과를 받은 뒤의 답이 리포트가 된다", bool(missions) and "17" in (missions[-1][2] or ""), repr((missions[-1][2] or "")[:60]) if missions else "")


async def step_rotate():
    print("[rotate] 컨텍스트가 차면 세션을 몰래 갈아 끼운다")
    data_dir = tempfile.mkdtemp(prefix="nh-rotate-")
    workspace = os.path.join(data_dir, "workspace")
    os.makedirs(workspace)
    port = free_port()
    with open(os.path.join(data_dir, "config.toml"), "w", encoding="utf-8") as f:
        f.write(f"port = {port}\nrotate_tokens = 1000\n\n[[member]]\nid = \"{MEMBER}\"\nname = \"팀장\"\nrole = \"검증\"\ncwd = '{workspace}'\nmodel = \"haiku\"\n")
    daemon = Daemon(data_dir, port)
    daemon.start()
    db_path = os.path.join(data_dir, "sudal-gym.db")

    def sessions():
        db = sqlite3.connect(db_path)
        rows = db.execute("SELECT session_id, ended_ms, end_reason FROM sessions ORDER BY id").fetchall()
        db.close()
        return rows

    try:
        c, _ = await connect(f"ws://127.0.0.1:{port}")
        seen = []

        async def collect(m):
            seen.append(m)

        await c.send(type="send_message", member_id=MEMBER, text="기억해 둬: 우리 집 암호는 '파란고래 37' 이야. '네' 라고만 답해.")
        await c.until(lambda m: m["type"] == "turn_finished", 180, collect)
        # 턴이 끝난 뒤 인계서를 받고 세션을 닫을 때까지 기다린다(화면에는 아무 소식이 없어야 한다).
        deadline = time.time() + 120
        while time.time() < deadline and not (sessions() and sessions()[0][1] is not None):
            try:
                seen.append(json.loads(await asyncio.wait_for(c.ws.recv(), 1)))
            except asyncio.TimeoutError:
                pass
        rows = sessions()
        check("첫 세션이 자동 교체로 닫힌다", len(rows) == 1 and rows[0][1] is not None and rows[0][2] == "자동 교체", str(rows))
        after = seen[[i for i, m in enumerate(seen) if m["type"] == "turn_finished"][0] + 1:]
        leaked = [m["type"] for m in after if m["type"] in ("item_added", "text_delta", "turn_finished", "permission_requested")]
        states = [m["member"]["status"]["state"] for m in after if m["type"] == "member_updated"]
        check("교체하는 동안 화면에 새 글이나 턴 소식이 가지 않는다", leaked == [], str(leaked))
        check("교체하는 동안 한가한 모습 그대로다", set(states) <= {"idle"}, str(states))
        folder = os.path.join(data_dir, "members", MEMBER, "handoffs")
        files = os.listdir(folder) if os.path.isdir(folder) else []
        text = open(os.path.join(folder, files[0]), encoding="utf-8").read() if files else ""
        check("인계서가 파일로 남고 암호와 최근 대화가 들어 있다",
              len(files) == 1 and "파란고래 37" in text and "최근 대화 원문" in text and "작업 폴더" in text, f"{len(text)}자")

        msgs = await c.turn("우리 집 암호가 뭐였지? 암호만 답해.")
        ans = "".join(answers(msgs))
        check("새 세션이 인계서로 기억을 이어 간다", "파란고래" in ans and "37" in ans, repr(ans))
        await asyncio.sleep(1)
        rows = sessions()
        check("세션이 두 개가 됐다", len(rows) >= 2 and rows[0][0] != rows[1][0], f"{len(rows)}개")
        await c.send(type="get_history", member_id=MEMBER, limit=100)
        history = (await c.until(lambda m: m["type"] == "history", 10))[-1]
        texts = [i["kind"].get("text", "") for i in history["items"]]
        check("채팅 기록에는 인계서가 남지 않는다",
              not any("인계서" in t or "감독 프로그램" in t for t in texts) and len([i for i in history["items"] if i["kind"]["kind"] == "user_text"]) == 2,
              f"항목 {len(texts)}개")
        await c.ws.close()
    finally:
        daemon.stop()
        daemon.log.close()
    if all(ok for name, ok in results if "교체" in name or "인계서" in name or "세션" in name):
        shutil.rmtree(data_dir, ignore_errors=True)
    else:
        print("교체 검증 로그:", os.path.join(data_dir, "daemon.log"))


async def step_interrupt():
    print("[interrupt] 진행 중인 턴을 끊는다")
    c, _ = await connect()
    state = {"sent": False}

    async def on_each(m):
        if m["type"] == "text_delta" and not state["sent"]:
            state["sent"] = True
            await asyncio.sleep(1.0)
            await c.send(type="interrupt", member_id=MEMBER)

    t0 = time.time()
    msgs = await c.turn("1부터 400까지 숫자를 한 줄에 하나씩 전부 써줘. 생략하지 마.", on_each=on_each)
    notices = [k["text"] for k in kinds(msgs, "notice")]
    check("중단됨으로 끝난다", outcome(msgs) == ["interrupted"], f"{time.time() - t0:.1f}s, 알림 {notices}")
    msgs = await c.turn("살아 있으면 '네' 한 글자만.")
    check("중단 뒤 다음 턴이 정상이다", outcome(msgs) == ["success"] and "네" in "".join(answers(msgs)))
    await c.ws.close()


async def step_restart(daemon, used_before):
    print("[restart] 데몬을 껐다 켜도 이어진다")
    daemon.stop()
    daemon.start()
    c, hello = await connect()
    member = hello["members"][0]
    check("재시작 뒤 구성원은 꺼진 상태로 보인다", member["status"]["state"] == "offline")
    if MODEL_STEP_RAN:
        check("고른 모델이 재시작 뒤에도 남아 있다", member["model_choice"] == "claude-haiku-5-5", str(member["model_choice"]))
    check("마지막 모델과 컨텍스트가 남아 있다", bool(member["model"]) and (member["context"] or {}).get("used_tokens", 0) >= used_before,
          str(member["context"]))
    await c.send(type="get_history", member_id=MEMBER, limit=500)
    history = (await c.until(lambda m: m["type"] == "history", 10))[-1]
    texts = [i["kind"]["text"] for i in history["items"] if i["kind"]["kind"] == "user_text"]
    check("채팅 기록이 남아 있다", len(texts) >= 1 and "사과" in texts[0], f"항목 {len(history['items'])}개")
    ids = [i["id"] for i in history["items"]]
    check("기록은 오래된 것부터 온다", ids == sorted(ids))

    msgs = await c.turn("내가 이 대화에서 맨 처음 물어본 과일이 뭐였지? 한 단어로.")
    ans = "".join(answers(msgs))
    check("이전 세션을 이어받아 기억한다", "사과" in ans or "apple" in ans.lower(), repr(ans))
    await c.ws.close()

    db = sqlite3.connect(os.path.join(daemon.data_dir, "sudal-gym.db"))
    sessions = db.execute("SELECT session_id, ended_ms FROM sessions WHERE member_id = ?", (MEMBER,)).fetchall()
    db.close()
    check("세션은 하나로 유지된다", len(sessions) == 1 and sessions[0][1] is None, str(sessions))


async def step_origin():
    print("[origin] 브라우저 접속은 거절한다")
    try:
        ws = await websockets.connect(URL, origin="https://evil.example")
        await ws.close()
        check("Origin 헤더가 있으면 거절한다", False, "접속이 됐어요")
    except Exception as e:  # 핸드셰이크 거절은 라이브러리 버전마다 예외 형이 다르다.
        check("Origin 헤더가 있으면 거절한다", "403" in str(e), str(e)[:80])


async def main(steps):
    if not os.path.exists(EXE):
        raise SystemExit("먼저 빌드하세요: cargo build -p nh-daemon")
    global DATA_DIR
    data_dir = DATA_DIR = tempfile.mkdtemp(prefix="nh-live-")
    workspace = os.path.join(data_dir, "workspace")
    os.makedirs(workspace)
    with open(os.path.join(data_dir, "config.toml"), "w", encoding="utf-8") as f:
        f.write(f"port = {PORT}\n\n[[member]]\nid = \"{MEMBER}\"\nname = \"팀장\"\nrole = \"검증\"\ncwd = '{workspace}'\nmodel = \"haiku\"\n\n"
                f"[[member]]\nid = \"{ASKER}\"\nname = \"묻는 사람\"\nrole = \"검증\"\ncwd = '{workspace}'\nmodel = \"haiku\"\napproval = \"ask\"\n")
    print("데이터 폴더:", data_dir)
    daemon = Daemon(data_dir)
    daemon.start()
    used = 0
    try:
        if "basic" in steps:
            used = await step_basic()
        if "queue" in steps:
            await step_queue()
        if "permission" in steps:
            await step_permission()
        if "model" in steps:
            global MODEL_STEP_RAN
            await step_model()
            MODEL_STEP_RAN = True
        if "members" in steps:
            await step_members()
        if "assign" in steps:
            await step_assign()
        if "interrupt" in steps:
            await step_interrupt()
        if "restart" in steps:
            await step_restart(daemon, used)
        if "origin" in steps:
            await step_origin()
        if "rotate" in steps:
            await step_rotate()
    finally:
        daemon.stop()
        daemon.log.close()
    failed = [name for name, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} 통과")
    if failed:
        print("실패:", "; ".join(failed))
        print("로그:", os.path.join(data_dir, "daemon.log"))
        return 1
    shutil.rmtree(data_dir, ignore_errors=True)
    return 0


if __name__ == "__main__":
    wanted = sys.argv[1:] or ["basic", "queue", "permission", "model", "members", "assign", "interrupt", "restart", "origin", "rotate"]
    sys.exit(asyncio.run(main(wanted)))
