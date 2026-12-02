"""화면 통합 확인: 실제 데몬 + 실제 claude + godambi-app 을 함께 띄우고 단계마다 창을 캡처한다.

메시지는 별도 WebSocket 접속으로 보낸다. 데몬은 모든 화면에 같은 사건을 보내므로 앱에도 그대로 보인다.
캡처는 <출력 폴더>/NN_*.png 로 남는다. 판정은 그림을 보고 한다.

사용: python tools/app_check.py <출력 폴더>
"""
import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import time

import websockets

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "target", "debug")
OUT = os.path.abspath(sys.argv[1])
MEMBERS = [("lead", "팀장", "무엇이든 맡아요"), ("dev1", "첫째", "회사 업무"),
           ("dev2", "둘째", "회사 업무"), ("home", "막내", "개인 대시보드")]


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


PORT = free_port()
URL = f"ws://127.0.0.1:{PORT}"
shots = 0


def shot(name):
    global shots
    shots += 1
    subprocess.run([sys.executable, os.path.join(ROOT, "tools", "shot.py"), "고담비",
                    os.path.join(OUT, f"{shots:02d}_{name}.png")], check=True)


async def main():
    os.makedirs(OUT, exist_ok=True)
    data_dir = tempfile.mkdtemp(prefix="nh-app-check-")
    workspace = os.path.join(data_dir, "workspace")
    os.makedirs(workspace)
    with open(os.path.join(workspace, "notes.md"), "w", encoding="utf-8") as f:
        f.write("# 메모\n\n- 우유 사기\n- 분리수거는 목요일\n")
    with open(os.path.join(data_dir, "config.toml"), "w", encoding="utf-8") as f:
        f.write(f"port = {PORT}\n")
        for mid, name, role in MEMBERS:
            f.write(f"\n[[member]]\nid = \"{mid}\"\nname = \"{name}\"\nrole = \"{role}\"\ncwd = '{workspace}'\nmodel = \"haiku\"\n")
    log = open(os.path.join(data_dir, "daemon.log"), "ab")
    daemon = subprocess.Popen([os.path.join(BIN, "godambi-daemon.exe"), "--data-dir", data_dir, "--port", str(PORT)],
                              stdout=log, stderr=log)
    time.sleep(1.5)
    app = subprocess.Popen([os.path.join(BIN, "godambi-app.exe")], env=dict(os.environ, NH_DAEMON_URL=URL),
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        time.sleep(5)
        shot("모두_꺼짐")

        ws = await websockets.connect(URL, max_size=None)

        async def send(**msg):
            await ws.send(json.dumps(msg, ensure_ascii=False))

        finished = set()
        timeline = []

        async def pump(seconds):
            """seconds 동안 사건을 읽으며 턴 종료를 기록한다."""
            end = time.time() + seconds
            while time.time() < end:
                try:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), max(0.05, end - time.time())))
                except asyncio.TimeoutError:
                    return
                if msg["type"] == "turn_finished":
                    finished.add(msg["member_id"])
                if msg["type"] == "member_updated":
                    timeline.append((round(time.time() - t0, 1), msg["member"]["id"], msg["member"]["status"]["state"],
                                     msg["member"]["status"].get("tool", "")))

        t0 = time.time()
        # 세 명에게 동시에 일을 준다. 넷째는 쉬게 둔다.
        await send(type="send_message", member_id="lead",
                   text="Rust 의 소유권을 설명해줘. 제목 하나, 불릿 세 개, 짧은 코드 블록 하나를 포함해서 한국어로 길게.")
        await send(type="send_message", member_id="dev1",
                   text="Read 도구로 notes.md 를 읽고, Grep 도구로 '목요일' 을 찾은 다음, 내용을 두 줄로 요약해줘.")
        await send(type="send_message", member_id="dev2",
                   text="Bash 도구로 `git init demo` 를 실행하고, Write 도구로 demo/README.md 에 한 줄을 쓴 뒤 결과를 알려줘.")
        for name, wait in (("일_시작_직후", 2.5), ("일하는_중_1", 2.5), ("일하는_중_2", 3.0), ("일하는_중_3", 4.0)):
            await pump(wait)
            shot(name)
        deadline = time.time() + 120
        while len(finished) < 3 and time.time() < deadline:
            await pump(1.0)
        await pump(3.0)
        shot("모두_끝남")
        await ws.close()
        print("끝난 구성원:", sorted(finished))
        for row in timeline:
            print("  %5.1fs %-5s %s %s" % row)
    finally:
        app.kill()
        daemon.kill()
        log.close()
    print("데이터 폴더:", data_dir)


asyncio.run(main())
