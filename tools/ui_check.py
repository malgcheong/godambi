"""화면 확인: 지금 쓰는 구성원 설정의 사본으로 데몬과 앱을 띄워 편집 판과 넘긴 일 카드를 캡처한다.

사본을 쓰므로 실제 데이터 폴더는 건드리지 않는다. 모델은 모두 haiku 로 바꿔 돌린다(구독 사용량을 조금 쓴다).

사용: python tools/ui_check.py <출력 폴더> [단계 ...]
단계: editor new handoff  (생략하면 전부)
"""
import asyncio
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

import websockets

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "target", "debug")
OUT = os.path.abspath(sys.argv[1])
STEPS = sys.argv[2:] or ["editor", "new", "handoff"]
SOURCE = os.path.join(os.environ["LOCALAPPDATA"], "nam-holdings")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def shot(name):
    subprocess.run([sys.executable, os.path.join(ROOT, "tools", "shot.py"), "고담비",
                    os.path.join(OUT, name + ".png")], check=True)


def copy_data():
    data = tempfile.mkdtemp(prefix="nh-ui-check-")
    for name in ("config.toml", "members", "manuals"):
        src = os.path.join(SOURCE, name)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(data, name), ignore=shutil.ignore_patterns(".trash", "handoffs", ".prompt.md"))
        elif os.path.isfile(src):
            shutil.copy(src, os.path.join(data, name))
    # 캡처용이라 가장 싼 모델로 돌린다.
    for folder, _, files in os.walk(data):
        for file in files:
            if file.endswith(".toml"):
                path = os.path.join(folder, file)
                text = open(path, encoding="utf-8").read()
                open(path, "w", encoding="utf-8", newline="\n").write(re.sub(r'model = "claude-[a-z]+-[0-9-]+"', 'model = "claude-haiku-5-5"', text))
    return data


async def run(step, data, port):
    url = f"ws://127.0.0.1:{port}"
    env = dict(os.environ, NH_DAEMON_URL=url)
    if step == "editor":
        env["NH_OPEN_EDITOR"] = "alice"
    elif step == "new":
        env["NH_OPEN_EDITOR"] = "new"
    app = subprocess.Popen([os.path.join(BIN, "godambi-app.exe")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        if step == "handoff":
            ws = await websockets.connect(url, max_size=None)
            hello = json.loads(await ws.recv())
            ids = [m["id"] for m in hello["members"]]
            lead, worker = ids[0], ids[-1]
            await ws.send(json.dumps({"type": "assign", "from": lead, "to": worker, "repo": None,
                                      "text": "목표: 12 곱하기 12 의 답을 구한다.\n검증 방법: 계산 결과를 숫자로 적는다.\n멈출 지점: 답을 말하면 끝."}, ensure_ascii=False))
            done = set()
            end = time.time() + 240
            while time.time() < end and not {lead, worker} <= done:
                msg = json.loads(await asyncio.wait_for(ws.recv(), 240))
                if msg["type"] == "turn_finished":
                    done.add(msg["member_id"])
            await ws.close()
            print("턴이 끝난 구성원:", sorted(done))
            await asyncio.sleep(2)
        else:
            await asyncio.sleep(9)
        shot(step)
    finally:
        app.kill()


async def main():
    os.makedirs(OUT, exist_ok=True)
    data = copy_data()
    port = free_port()
    log = open(os.path.join(data, "daemon.log"), "ab")
    daemon = subprocess.Popen([os.path.join(BIN, "godambi-daemon.exe"), "--data-dir", data, "--port", str(port)], stdout=log, stderr=log)
    time.sleep(2)
    try:
        if daemon.poll() is not None:
            log.close()
            raise SystemExit("데몬이 바로 끝났어요:\n" + open(os.path.join(data, "daemon.log"), encoding="utf-8", errors="replace").read()[-800:])
        for step in STEPS:
            await run(step, data, port)
    finally:
        daemon.kill()
        log.close()
    print("데이터 사본:", data)


asyncio.run(main())
