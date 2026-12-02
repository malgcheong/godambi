"""sprite-crisp 창을 캡처해 스프라이트가 또렷한지 숫자로 판정한다.

판정 기준: 스프라이트 영역 안의 서로 다른 색 수.
원본은 8색 + 배경 1색이므로, 또렷하면 9색 이하이고 보간되면 중간색이 수십 개 생긴다.

사용: python verify.py   (sprite-crisp 가 떠 있고 out/stats.json 이 생긴 뒤)
"""
import ctypes
import json
import os
import sys
from ctypes import wintypes

from PIL import Image, ImageGrab

HERE = os.path.dirname(os.path.abspath(__file__))
TITLE = "famtown-sprite-crisp"

user32 = ctypes.windll.user32
ctypes.windll.shcore.SetProcessDpiAwareness(2)

hwnd = user32.FindWindowW(None, TITLE)
if not hwnd:
    sys.exit("창을 찾지 못함: " + TITLE)
user32.SetForegroundWindow(hwnd)

rect = wintypes.RECT()
user32.GetClientRect(hwnd, ctypes.byref(rect))
origin = wintypes.POINT(0, 0)
user32.ClientToScreen(hwnd, ctypes.byref(origin))
box = (origin.x, origin.y, origin.x + rect.right, origin.y + rect.bottom)

import time
time.sleep(0.5)
shot = ImageGrab.grab(bbox=box, all_screens=True).convert("RGB")
out = os.path.join(HERE, "out")
shot.save(os.path.join(out, "window.png"))

stats = json.load(open(os.path.join(out, "stats.json"), encoding="utf-8"))
print("배율 %s | 실제 픽셀 배수 k=%s | 평균 %s fps | 클라이언트 영역 %dx%d" % (
    stats["scale"], stats["k"], stats["fps"], rect.right, rect.bottom))

for name, label in (("a", "A GPUI 확대"), ("b", "B 미리 확대")):
    x, y, w, h = [int(v) for v in stats[name]]
    crop = shot.crop((x, y, x + w, y + h))
    colors = len(crop.getcolors(maxcolors=1 << 24))
    crop.save(os.path.join(out, name + ".png"))
    # 눈으로 볼 확대본: 머리 왼쪽 위 1/4 을 최근접으로 4배.
    crop.crop((0, 0, w // 2, h // 2)).resize((w * 2, h * 2), Image.NEAREST).save(
        os.path.join(out, name + "_zoom.png"))
    print("%s: %dx%d 실제 픽셀, 서로 다른 색 %d개 -> %s" % (
        label, w, h, colors, "또렷함" if colors <= 9 else "보간됨(흐림)"))
