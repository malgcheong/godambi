"""제목으로 창을 찾아 그 창의 내용만 PNG 로 저장한다 (Windows).

화면을 찍는 게 아니라 창에 직접 그리게 해서 받는다(PrintWindow). 그래서
- 다른 창이 위를 덮고 있어도 그 창이 찍히지 않고,
- 창을 앞으로 끌어오지 않아 사용자가 하던 일을 방해하지 않는다.

사용: python tools/shot.py <창 제목> <저장 경로>
"""
import ctypes
import sys
from ctypes import wintypes

from PIL import Image

title, out = sys.argv[1], sys.argv[2]
user32, gdi32 = ctypes.windll.user32, ctypes.windll.gdi32
ctypes.windll.shcore.SetProcessDpiAwareness(2)

user32.FindWindowW.restype = wintypes.HWND
user32.GetDC.restype = wintypes.HDC
user32.GetDC.argtypes = [wintypes.HWND]
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
user32.IsIconic.argtypes = [wintypes.HWND]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.GetDIBits.argtypes = [wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT,
                            ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT]

PW_CLIENTONLY, PW_RENDERFULLCONTENT = 1, 2


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG), ("biHeight", wintypes.LONG),
                ("biPlanes", wintypes.WORD), ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
                ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG),
                ("biYPelsPerMeter", wintypes.LONG), ("biClrUsed", wintypes.DWORD), ("biClrImportant", wintypes.DWORD)]


hwnd = user32.FindWindowW(None, title)
if not hwnd:
    sys.exit("창을 찾지 못함: " + title)
if user32.IsIconic(hwnd):
    sys.exit("창이 최소화돼 있어 찍을 수 없음: " + title)

rect = wintypes.RECT()
user32.GetClientRect(hwnd, ctypes.byref(rect))
width, height = rect.right, rect.bottom
if width <= 0 or height <= 0:
    sys.exit("창 크기가 0 임: " + title)

window_dc = user32.GetDC(hwnd)
memory_dc = gdi32.CreateCompatibleDC(window_dc)
bitmap = gdi32.CreateCompatibleBitmap(window_dc, width, height)
previous = gdi32.SelectObject(memory_dc, bitmap)
ok = user32.PrintWindow(hwnd, memory_dc, PW_CLIENTONLY | PW_RENDERFULLCONTENT)

header = BITMAPINFOHEADER()
header.biSize = ctypes.sizeof(BITMAPINFOHEADER)
header.biWidth, header.biHeight = width, -height  # 음수 높이: 위에서 아래로
header.biPlanes, header.biBitCount = 1, 32
pixels = ctypes.create_string_buffer(width * height * 4)
gdi32.GetDIBits(memory_dc, bitmap, 0, height, pixels, ctypes.byref(header), 0)

gdi32.SelectObject(memory_dc, previous)
gdi32.DeleteObject(bitmap)
gdi32.DeleteDC(memory_dc)
user32.ReleaseDC(hwnd, window_dc)
if not ok:
    sys.exit("PrintWindow 실패: " + title)

Image.frombuffer("RGBA", (width, height), pixels, "raw", "BGRA", 0, 1).convert("RGB").save(out)
print("저장:", out, "%dx%d" % (width, height))
