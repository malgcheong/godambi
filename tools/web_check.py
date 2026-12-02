"""웹 화면 확인: 지금 쓰는 구성원 설정의 사본으로 데몬을 띄우고, 데몬이 내주는 화면을 브라우저로 열어 찍는다.

사본을 쓰므로 실제 데이터 폴더는 건드리지 않는다. 모델은 모두 haiku 로 바꿔 돌린다.
먼저 `web/world` 에서 `npm run build` 를 해 둬야 한다.

사용: python tools/web_check.py <출력 폴더> [단계 ...]
단계: first chat editor new night closed  (web/world/tools/webshot.mjs 참고)
"""
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.abspath(sys.argv[1])
STEPS = sys.argv[2:] or ["first"]
SOURCE = os.path.join(os.environ["LOCALAPPDATA"], "nam-holdings")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


data = tempfile.mkdtemp(prefix="nh-web-check-")
for name in ("config.toml", "members", "manuals"):
    src = os.path.join(SOURCE, name)
    if os.path.isdir(src):
        shutil.copytree(src, os.path.join(data, name), ignore=shutil.ignore_patterns(".trash", "handoffs", ".prompt.md"))
    elif os.path.isfile(src):
        shutil.copy(src, os.path.join(data, name))
# 리포트 폴더는 시험용 빈 폴더를 쓴다. NH_CHECK_REPORTS=<폴더> 를 주면 그 폴더의 리포트를 복사해 넣는다.
reports_copy = os.path.join(data, "reports")
if os.environ.get("NH_CHECK_REPORTS"):
    shutil.copytree(os.environ["NH_CHECK_REPORTS"], reports_copy)
# NH_CHECK_HISTORY=1 이면 대화 기록도 가져온다(긴 대화에서만 나는 문제를 볼 때). 데몬이 쓰는 중이어도 되게
# sqlite 의 백업으로 뜨고, 실제 Claude 세션을 이어 쓰지 않게 세션 기록은 지운다.
if os.environ.get("NH_CHECK_HISTORY") == "1":
    import sqlite3
    source_db = sqlite3.connect(f"file:{os.path.join(SOURCE, 'nam-holdings.db')}?mode=ro", uri=True)
    copy_db = sqlite3.connect(os.path.join(data, "sudal-gym.db"))
    source_db.backup(copy_db)
    source_db.close()
    copy_db.execute("DELETE FROM sessions")
    copy_db.commit()
    copy_db.close()
# NH_CHECK_FAKE_USAGE=1 이면 사용량 화면을 보려고 최근 20일 치 가짜 사용량을 넣는다(사본 DB 에만).
if os.environ.get("NH_CHECK_FAKE_USAGE") == "1":
    import random
    import sqlite3
    db = sqlite3.connect(os.path.join(data, "sudal-gym.db"))
    db.execute("""CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id TEXT NOT NULL,
        ts_ms INTEGER NOT NULL, task_id INTEGER, cost_usd REAL NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0, work_ms INTEGER NOT NULL DEFAULT 0)""")
    ids = sorted(d for d in os.listdir(os.path.join(data, "members")) if os.path.isdir(os.path.join(data, "members", d)))
    rng = random.Random(7)
    now = int(time.time() * 1000)
    for day in range(20):
        for member in ids:
            for _ in range(rng.randint(0, 4)):
                db.execute("INSERT INTO usage (member_id, ts_ms, cost_usd, tokens_in, tokens_out, work_ms) VALUES (?, ?, ?, ?, ?, ?)",
                           (member, now - day * 86_400_000 - rng.randint(0, 3_600_000),
                            rng.uniform(0.05, 1.8), rng.randint(20_000, 400_000), rng.randint(500, 9_000), rng.randint(20_000, 900_000)))
    db.commit()
    db.close()
for folder, _, files in os.walk(data):
    for file in files:
        if file.endswith(".toml"):
            path = os.path.join(folder, file)
            text = open(path, encoding="utf-8").read()
            text = re.sub(r'model = "claude-[a-z]+-[0-9-]+"', 'model = "claude-haiku-5-5"', text)
            text = re.sub(r"^port = \d+\s*$", "", text, flags=re.M)
            text = re.sub(r"^reports_dir = .*$", "", text, flags=re.M)
            open(path, "w", encoding="utf-8", newline="\n").write(text)

port = free_port()
log = open(os.path.join(data, "daemon.log"), "ab")
daemon = subprocess.Popen([os.path.join(ROOT, "target", "debug", "sudal-daemon.exe"), "--data-dir", data, "--port", str(port)],
                          stdout=log, stderr=log)
time.sleep(2)
try:
    if daemon.poll() is not None:
        log.close()
        raise SystemExit("데몬이 바로 끝났어요:\n" + open(os.path.join(data, "daemon.log"), encoding="utf-8", errors="replace").read()[-800:])
    done = subprocess.run(["node", "tools/webshot.mjs", f"http://127.0.0.1:{port}/", OUT, *STEPS],
                          cwd=os.path.join(ROOT, "web", "world"), capture_output=True, timeout=600)
    print((done.stdout + done.stderr).decode("utf-8", "replace").strip())
finally:
    daemon.kill()
    log.close()
print("데이터 사본:", data)
