"""임시 맵과 임시 아바타를 그려 assets/ 에 쓴다.

사용자가 자기 집 맵과 가족 아바타로 바꾸기 전까지 쓰는 자리 채움이다. 형식은 정식 그대로다.

- assets/world/home.tmx, tiles.tsx, tiles.png : Tiled 로 열어 고칠 수 있는 맵
- assets/avatars/default-N/sheet.png, sheet.json : 구성원 아바타 스프라이트 시트
- assets/preview.png : 한눈에 보는 미리보기(앱은 쓰지 않는다)

맵은 층별로 그림을 그린 뒤 16px 타일로 잘라 겹치는 타일을 합쳐 타일셋을 만든다.

사용: python tools/gen_assets.py
"""
import json
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")
T = 16
MAP_W, MAP_H = 20, 14
W, H = MAP_W * T, MAP_H * T


def rgb(h, a=255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


# ---------------------------------------------------------------- 맵

OUTLINE = rgb("#2b2233")


def new_layer():
    return Image.new("RGBA", (W, H), (0, 0, 0, 0))


def draw_floor(img):
    d = ImageDraw.Draw(img)
    planks = [rgb("#c9995f"), rgb("#c18f56"), rgb("#d0a169"), rgb("#c69558")]
    seam = rgb("#a67843")
    for row in range(H // 8 + 1):
        y = row * 8
        offset = (row * 11) % 32
        x = -offset
        i = row * 3
        while x < W:
            d.rectangle([x, y, x + 31, y + 7], fill=planks[i % len(planks)])
            d.line([x, y, x, y + 7], fill=seam)
            # 나뭇결 한 줄
            d.line([x + 6, y + 3 + (i % 2), x + 20, y + 3 + (i % 2)], fill=planks[(i + 1) % len(planks)])
            x += 32
            i += 1
        d.line([0, y + 7, W, y + 7], fill=seam)

    # 거실 러그
    x0, y0, x1, y1 = 12 * T, 6 * T, 18 * T - 1, 11 * T - 1
    d.rectangle([x0, y0, x1, y1], fill=rgb("#e7d6a8"))
    d.rectangle([x0 + 2, y0 + 2, x1 - 2, y1 - 2], fill=rgb("#3f8f86"))
    d.rectangle([x0 + 5, y0 + 5, x1 - 5, y1 - 5], outline=rgb("#6fb9ad"))
    for x in range(x0 + 10, x1 - 8, 8):
        for y in range(y0 + 10, y1 - 8, 8):
            if ((x - x0) // 8 + (y - y0) // 8) % 2 == 0:
                d.point([x, y], fill=rgb("#6fb9ad"))
    # 러그 술
    for x in range(x0 + 1, x1, 3):
        d.point([x, y0 - 1], fill=rgb("#e7d6a8"))
        d.point([x, y1 + 1], fill=rgb("#e7d6a8"))

    # 현관 매트
    d.rectangle([9 * T, 12 * T + 3, 11 * T - 1, 13 * T - 3], fill=rgb("#8c5a3a"))
    d.rectangle([9 * T + 2, 12 * T + 5, 11 * T - 3, 13 * T - 5], outline=rgb("#b98558"))


def shadow(d, box):
    d.rectangle(box, fill=(40, 25, 15, 70))


def draw_walls(img):
    d = ImageDraw.Draw(img)
    cap, cap_hi = rgb("#4a3a2e"), rgb("#6b5646")
    # 위쪽 벽면
    d.rectangle([0, 0, W - 1, 3], fill=cap)
    d.rectangle([0, 4, W - 1, 28], fill=rgb("#f1e3c8"))
    for x in range(8, W, 16):
        d.line([x, 4, x, 28], fill=rgb("#eadabb"))
    d.rectangle([0, 29, W - 1, 31], fill=rgb("#8a6a4f"))
    d.line([0, 29, W - 1, 29], fill=rgb("#a7876a"))
    shadow(d, [6, 32, W - 7, 34])
    # 옆벽과 아래벽
    d.rectangle([0, 0, 5, H - 1], fill=cap)
    d.rectangle([W - 6, 0, W - 1, H - 1], fill=cap)
    d.rectangle([0, H - 6, W - 1, H - 1], fill=cap)
    d.line([5, 4, 5, H - 6], fill=cap_hi)
    d.line([W - 6, 4, W - 6, H - 6], fill=cap_hi)
    d.line([5, H - 6, W - 6, H - 6], fill=cap_hi)
    # 현관문 자리
    d.rectangle([9 * T + 2, H - 6, 11 * T - 3, H - 1], fill=rgb("#7a4e33"))
    d.rectangle([9 * T + 4, H - 5, 11 * T - 5, H - 2], fill=rgb("#946242"))

    # 창문 두 개
    for cx in (56, 136):
        d.rectangle([cx - 17, 7, cx + 17, 25], fill=rgb("#7a5a40"))
        d.rectangle([cx - 15, 9, cx + 15, 23], fill=rgb("#a9dcf2"))
        d.rectangle([cx - 15, 9, cx + 15, 13], fill=rgb("#c9ecfb"))
        d.line([cx, 9, cx, 23], fill=rgb("#7a5a40"))
        d.line([cx - 15, 16, cx + 15, 16], fill=rgb("#7a5a40"))
        d.rectangle([cx - 19, 25, cx + 19, 26], fill=rgb("#8a6a4f"))
    # 액자
    d.rectangle([88, 9, 104, 23], fill=rgb("#5a4636"))
    d.rectangle([90, 11, 102, 21], fill=rgb("#f6efe0"))
    d.rectangle([92, 16, 100, 20], fill=rgb("#7fb37a"))
    d.ellipse([96, 12, 100, 16], fill=rgb("#f2b84b"))


def draw_shelf(d, x, y):
    """책장 32x40."""
    wood, wood_dk = rgb("#7a4e33"), rgb("#5c3923")
    d.rectangle([x, y, x + 31, y + 39], fill=wood_dk)
    d.rectangle([x + 1, y + 1, x + 30, y + 38], fill=wood)
    books = ["#c8553d", "#3f6fb5", "#e0b040", "#4f9d69", "#8a5aa8", "#d97a3a", "#2f8f9d", "#b5485f"]
    for shelf in range(3):
        top = y + 3 + shelf * 12
        d.rectangle([x + 3, top, x + 28, top + 9], fill=rgb("#3d2616"))
        bx = x + 4
        i = shelf * 3 + (x // 16)
        while bx < x + 27:
            width = 2 + (i % 2)
            height = 7 + (i % 3)
            d.rectangle([bx, top + 10 - height, bx + width - 1, top + 9], fill=rgb(books[i % len(books)]))
            d.point([bx, top + 10 - height], fill=rgb("#ffffff", 90))
            bx += width + (1 if i % 4 == 0 else 0)
            i += 1
        d.line([x + 2, top + 10, x + 29, top + 10], fill=wood_dk)
    shadow(d, [x + 1, y + 40, x + 30, y + 41])


def draw_plant(d, cx, base_y):
    """화분. base_y 는 바닥에 닿는 y."""
    shadow(d, [cx - 6, base_y - 1, cx + 6, base_y + 1])
    d.rectangle([cx - 5, base_y - 8, cx + 5, base_y - 1], fill=rgb("#c56b4a"))
    d.rectangle([cx - 6, base_y - 9, cx + 6, base_y - 7], fill=rgb("#d98360"))
    d.rectangle([cx - 5, base_y - 2, cx + 5, base_y - 1], fill=rgb("#a85639"))
    leaf, leaf_hi, leaf_dk = rgb("#3f8a4b"), rgb("#62b56a"), rgb("#2f6d3a")
    for dx, dy, r, c in [(-5, -16, 5, leaf_dk), (5, -15, 5, leaf_dk), (0, -20, 6, leaf), (-3, -13, 4, leaf),
                         (4, -19, 3, leaf_hi), (-2, -22, 3, leaf_hi)]:
        d.ellipse([cx + dx - r, base_y + dy - r, cx + dx + r, base_y + dy + r], fill=c)


def draw_sofa(d):
    x0, x1 = 12 * T, 18 * T - 1
    back_top, seat_top, seat_bottom = 4 * T - 4, 5 * T, 6 * T - 2
    body, body_dk, cushion, cushion_hi = rgb("#5a7ba0"), rgb("#47668a"), rgb("#7fa3c7"), rgb("#9bbbd9")
    shadow(d, [x0 + 2, seat_bottom + 1, x1 - 2, seat_bottom + 4])
    d.rounded_rectangle([x0, back_top, x1, seat_bottom], radius=4, fill=body_dk)
    d.rounded_rectangle([x0 + 1, back_top + 1, x1 - 1, seat_top + 2], radius=3, fill=body)
    for i in range(4):
        cx0 = x0 + 8 + i * 20
        d.rounded_rectangle([cx0 + 1, back_top + 3, cx0 + 18, seat_top + 1], radius=2, fill=cushion)
        d.line([cx0 + 3, back_top + 4, cx0 + 16, back_top + 4], fill=cushion_hi)
        d.rounded_rectangle([cx0 + 1, seat_top + 2, cx0 + 18, seat_bottom - 2], radius=2, fill=cushion)
        d.line([cx0 + 3, seat_top + 3, cx0 + 16, seat_top + 3], fill=cushion_hi)
    # 팔걸이
    for ax in (x0, x1 - 7):
        d.rounded_rectangle([ax, seat_top - 6, ax + 7, seat_bottom], radius=3, fill=body)
        d.line([ax + 2, seat_top - 5, ax + 5, seat_top - 5], fill=cushion)
    d.rectangle([x0 + 3, seat_bottom - 1, x1 - 3, seat_bottom], fill=body_dk)


def draw_coffee_table(d):
    x0, y0, x1, y1 = 228, 123, 251, 138
    shadow(d, [x0 + 1, y1 + 1, x1 - 1, y1 + 3])
    d.rounded_rectangle([x0, y0, x1, y1], radius=3, fill=rgb("#6b4429"))
    d.rounded_rectangle([x0 + 1, y0, x1 - 1, y1 - 4], radius=3, fill=rgb("#a8714d"))
    d.line([x0 + 4, y0 + 2, x1 - 4, y0 + 2], fill=rgb("#c08a62"))
    # 머그와 책
    d.rectangle([x0 + 4, y0 + 4, x0 + 7, y0 + 8], fill=rgb("#f6efe0"))
    d.point([x0 + 8, y0 + 6], fill=rgb("#f6efe0"))
    d.rectangle([x0 + 13, y0 + 5, x0 + 20, y0 + 9], fill=rgb("#c8553d"))
    d.line([x0 + 13, y0 + 9, x0 + 20, y0 + 9], fill=rgb("#f6efe0"))


def draw_cat(d, x, y):
    fur, fur_dk = rgb("#e39a4a"), rgb("#c07a30")
    d.ellipse([x, y + 2, x + 11, y + 8], fill=fur)
    d.ellipse([x + 8, y, x + 14, y + 6], fill=fur)
    d.point([x + 9, y], fill=fur)
    d.point([x + 13, y], fill=fur)
    d.line([x + 2, y + 4, x + 6, y + 4], fill=fur_dk)
    d.line([x - 1, y + 7, x + 2, y + 8], fill=fur_dk)
    d.line([x + 10, y + 3, x + 12, y + 3], fill=OUTLINE)


def draw_chair(d, cx, feet_y):
    d.rounded_rectangle([cx - 7, feet_y - 19, cx + 7, feet_y - 3], radius=3, fill=rgb("#3d4250"))
    d.rounded_rectangle([cx - 6, feet_y - 18, cx + 6, feet_y - 6], radius=2, fill=rgb("#565c6e"))
    d.rectangle([cx - 1, feet_y - 3, cx + 1, feet_y + 1], fill=rgb("#2f3340"))


def draw_desk(d, cx, feet_y, variant):
    """앉은 사람 앞의 책상. 아바타의 다리를 가리도록 위쪽 층에 그린다."""
    top = feet_y - 4
    x0, x1 = cx - 23, cx + 23
    wood, wood_hi, wood_dk = rgb("#a8714d"), rgb("#c08a62"), rgb("#7c4f33")
    d.rectangle([x0, top, x1, top + 10], fill=wood)
    d.line([x0, top, x1, top], fill=wood_hi)
    d.line([x0 + 2, top + 1, x1 - 2, top + 1], fill=wood_hi)
    d.rectangle([x0, top + 11, x1, top + 19], fill=wood_dk)
    d.rectangle([x0 + 2, top + 13, x0 + 14, top + 18], fill=rgb("#6b4229"))
    d.point([x0 + 8, top + 15], fill=rgb("#d9b98a"))
    d.rectangle([x1 - 3, top + 11, x1, top + 21], fill=rgb("#5c3923"))
    d.rectangle([x0, top + 11, x0 + 3, top + 21], fill=rgb("#5c3923"))
    # 키보드
    d.rectangle([cx - 6, top + 3, cx + 6, top + 6], fill=rgb("#d9dde6"))
    for kx in range(cx - 5, cx + 6, 2):
        d.point([kx, top + 4], fill=rgb("#8e94a3"))
    # 머그
    mug = ["#e06a5a", "#4f9d69", "#e0b040", "#6c8fd6"][variant % 4]
    d.rectangle([cx + 12, top + 2, cx + 15, top + 6], fill=rgb(mug))
    d.point([cx + 16, top + 4], fill=rgb(mug))
    d.line([cx + 12, top + 2, cx + 15, top + 2], fill=rgb("#3b2a20"))
    # 메모지
    d.rectangle([cx - 19, top + 3, cx - 13, top + 8], fill=rgb("#fbf3d0"))
    d.line([cx - 18, top + 5, cx - 15, top + 5], fill=rgb("#b9ad7e"))
    d.line([cx - 18, top + 7, cx - 16, top + 7], fill=rgb("#b9ad7e"))


def feet(tx, ty):
    """타일 칸에 선 아바타의 발 위치."""
    return tx * T + 8, ty * T + 13


SEATS = [(3, 4), (8, 4), (3, 8), (8, 8)]
SOFA_SEATS = [(210, 5 * T + 13), (230, 5 * T + 13), (250, 5 * T + 13), (270, 5 * T + 13)]
LOUNGE = [((13, 9), "right"), ((16, 9), "left"), ((13, 7), "down"), ((16, 7), "down")]
SHELVES = [(13, 2), (16, 2)]
PLANTS = [(1, 2), (18, 2), (1, 12), (18, 12)]


def build_map():
    floor, furniture, above = new_layer(), new_layer(), new_layer()
    draw_floor(floor)
    draw_walls(furniture)
    d = ImageDraw.Draw(furniture)
    draw_shelf(d, 192, 4)
    draw_shelf(d, 240, 4)
    for tx, ty in PLANTS:
        draw_plant(d, tx * T + 8, ty * T + 14)
    draw_sofa(d)
    draw_coffee_table(d)
    draw_cat(d, 17 * T - 2, 10 * T + 2)
    da = ImageDraw.Draw(above)
    for i, (tx, ty) in enumerate(SEATS):
        cx, fy = feet(tx, ty)
        draw_chair(d, cx, fy)
        shadow(d, [cx - 22, fy + 16, cx + 22, fy + 19])
        draw_desk(da, cx, fy, i)

    blocked = [[False] * MAP_W for _ in range(MAP_H)]
    for x in range(MAP_W):
        blocked[0][x] = blocked[1][x] = blocked[MAP_H - 1][x] = True
    for y in range(MAP_H):
        blocked[y][0] = blocked[y][MAP_W - 1] = True
    for tx, ty in SEATS:
        for x in (tx - 1, tx, tx + 1):
            blocked[ty + 1][x] = True
    for x in range(12, 18):
        blocked[4][x] = True
    blocked[5][12] = blocked[5][17] = True
    blocked[8][14] = blocked[8][15] = True
    for tx, ty in PLANTS:
        blocked[ty][tx] = True
    return floor, furniture, above, blocked


def slice_tiles(layers):
    """층 그림들을 타일로 잘라 겹치는 것을 합친다. (타일 목록, 층별 gid 격자)를 돌려준다."""
    tiles, index, grids = [], {}, []
    for img in layers:
        grid = []
        for ty in range(MAP_H):
            row = []
            for tx in range(MAP_W):
                tile = img.crop((tx * T, ty * T, (tx + 1) * T, (ty + 1) * T))
                if tile.getbbox() is None:
                    row.append(0)
                    continue
                key = tile.tobytes()
                if key not in index:
                    index[key] = len(tiles) + 1
                    tiles.append(tile)
                row.append(index[key])
            grid.append(row)
        grids.append(grid)
    return tiles, grids


def csv(grid):
    return ",\n".join(",".join(str(v) for v in row) for row in grid)


def write_map():
    floor, furniture, above, blocked = build_map()
    tiles, (g_floor, g_furniture, g_above) = slice_tiles([floor, furniture, above])
    # 충돌 표시용 타일 하나(맨 끝).
    marker = Image.new("RGBA", (T, T), (220, 40, 40, 140))
    tiles.append(marker)
    marker_gid = len(tiles)
    g_collision = [[marker_gid if blocked[y][x] else 0 for x in range(MAP_W)] for y in range(MAP_H)]

    columns = 16
    rows = (len(tiles) + columns - 1) // columns
    sheet = Image.new("RGBA", (columns * T, rows * T), (0, 0, 0, 0))
    for i, tile in enumerate(tiles):
        sheet.paste(tile, ((i % columns) * T, (i // columns) * T))
    world = os.path.join(ASSETS, "world")
    os.makedirs(world, exist_ok=True)
    sheet.save(os.path.join(world, "tiles.png"))

    with open(os.path.join(world, "tiles.tsx"), "w", encoding="utf-8", newline="\n") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n'
                f'<tileset version="1.10" tiledversion="1.11.0" name="tiles" tilewidth="{T}" tileheight="{T}" '
                f'tilecount="{len(tiles)}" columns="{columns}">\n'
                f' <image source="tiles.png" width="{sheet.width}" height="{sheet.height}"/>\n'
                '</tileset>\n')

    spots = []
    for i, (tx, ty) in enumerate(SEATS):
        spots.append((f"desk.{i}", *feet(tx, ty), "down"))
    for i, ((tx, ty), facing) in enumerate(LOUNGE):
        spots.append((f"lounge.{i}", *feet(tx, ty), facing))
    for i, (x, y) in enumerate(SOFA_SEATS):
        spots.append((f"rest.{i}", x, y, "down"))
    for i, (tx, ty) in enumerate(SHELVES):
        spots.append((f"shelf.{i}", *feet(tx, ty), "down"))

    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           f'<map version="1.10" tiledversion="1.11.0" orientation="orthogonal" renderorder="right-down" '
           f'width="{MAP_W}" height="{MAP_H}" tilewidth="{T}" tileheight="{T}" infinite="0" '
           f'nextlayerid="6" nextobjectid="{len(spots) + 1}">',
           ' <tileset firstgid="1" source="tiles.tsx"/>']
    layers = [("floor", g_floor, 1), ("furniture", g_furniture, 1), ("above", g_above, 1), ("collision", g_collision, 0)]
    for i, (name, grid, visible) in enumerate(layers, start=1):
        vis = "" if visible else ' visible="0"'
        out.append(f' <layer id="{i}" name="{name}" width="{MAP_W}" height="{MAP_H}"{vis}>')
        out.append('  <data encoding="csv">')
        out.append(csv(grid))
        out.append('</data>')
        out.append(' </layer>')
    out.append(' <objectgroup id="5" name="spots">')
    for i, (name, x, y, facing) in enumerate(spots, start=1):
        out.append(f'  <object id="{i}" name="{name}" x="{x}" y="{y}">')
        out.append(f'   <properties><property name="facing" value="{facing}"/></properties>')
        out.append('   <point/>')
        out.append('  </object>')
    out.append(' </objectgroup>')
    out.append('</map>')
    with open(os.path.join(world, "home.tmx"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out) + "\n")
    return floor, furniture, above, spots, len(tiles)


# ---------------------------------------------------------------- 아바타

FW, FH = 16, 24
ANCHOR = (8, 22)
ANIMS = [  # (이름, 프레임 수, fps)
    ("idle_down", 2, 2), ("idle_up", 2, 2), ("idle_left", 2, 2), ("idle_right", 2, 2),
    ("walk_down", 4, 8), ("walk_up", 4, 8), ("walk_left", 4, 8), ("walk_right", 4, 8),
    ("sit_type", 2, 6), ("think", 2, 1), ("read", 2, 1), ("sleep", 2, 1), ("alert", 2, 4), ("down", 2, 2),
]

LOOKS = [
    dict(skin="#f2c9a0", hair="#4a2f1e", style="short", shirt="#2f4f86", pants="#3a3f52", shoes="#2a2424"),
    dict(skin="#f6d2b0", hair="#2c2230", style="long", shirt="#e0705f", pants="#5a4a66", shoes="#3a2a2a"),
    dict(skin="#eebf94", hair="#1f1b24", style="short", shirt="#e7b33d", pants="#3f6f8f", shoes="#2a2424"),
    dict(skin="#f4cfab", hair="#7a4a2a", style="bun", shirt="#4f9d69", pants="#4a4458", shoes="#3a2a2a"),
]


def shade(color, factor):
    r, g, b, a = color
    return (max(0, min(255, int(r * factor))), max(0, min(255, int(g * factor))), max(0, min(255, int(b * factor))), a)


class Frame:
    def __init__(self):
        self.img = Image.new("RGBA", (FW, FH), (0, 0, 0, 0))

    def px(self, x, y, c):
        if 0 <= x < FW and 0 <= y < FH:
            self.img.putpixel((x, y), c)

    def rect(self, x0, y0, x1, y1, c):
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.px(x, y, c)

    def outlined(self):
        """실루엣 둘레에 어두운 테두리를 두른다."""
        src = self.img
        out = src.copy()
        for y in range(FH):
            for x in range(FW):
                if src.getpixel((x, y))[3] != 0:
                    continue
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < FW and 0 <= ny < FH and src.getpixel((nx, ny))[3] != 0:
                        out.putpixel((x, y), OUTLINE)
                        break
        return out


def colors(look):
    c = {k: rgb(v) for k, v in look.items() if k != "style"}
    c["skin_dk"] = shade(c["skin"], 0.86)
    c["hair_hi"] = shade(c["hair"], 1.35)
    c["shirt_dk"] = shade(c["shirt"], 0.8)
    c["pants_dk"] = shade(c["pants"], 0.8)
    return c


def legs_front(f, c, legs):
    if legs == "none":
        return
    left, right = (19, 21, 22), (19, 21, 22)  # (바지 시작, 바지 끝, 신발)
    if legs == "walk0":
        right = (19, 20, 21)
    elif legs == "walk2":
        left = (19, 20, 21)
    for (x0, x1), (p0, p1, shoe) in (((5, 7), left), ((8, 10), right)):
        f.rect(x0, p0, x1, p1, c["pants"])
        f.rect(x0, shoe, x1, shoe, c["shoes"])
    f.rect(8, 19, 8, 20, c["pants_dk"])


def torso_front(f, c):
    f.rect(4, 12, 11, 18, c["shirt"])
    f.rect(4, 18, 11, 18, c["shirt_dk"])
    f.rect(7, 12, 8, 12, c["skin_dk"])


def arms_front(f, c, arms):
    s, sk = c["shirt"], c["skin"]
    if arms in ("down", "swing0", "swing1"):
        left_len, right_len = 5, 5
        if arms == "swing0":
            left_len, right_len = 6, 4
        elif arms == "swing1":
            left_len, right_len = 4, 6
        f.rect(3, 12, 3, 11 + left_len, s)
        f.px(3, 12 + left_len, sk)
        f.rect(12, 12, 12, 11 + right_len, s)
        f.px(12, 12 + right_len, sk)
    elif arms in ("type0", "type1"):
        f.rect(3, 12, 3, 15, s)
        f.rect(12, 12, 12, 15, s)
        ly, ry = (16, 17) if arms == "type0" else (17, 16)
        f.px(4, 16, s)
        f.px(11, 16, s)
        f.rect(5, ly, 6, ly, sk)
        f.rect(9, ry, 10, ry, sk)
    elif arms == "chin":
        f.rect(3, 12, 3, 16, s)
        f.px(3, 17, sk)
        f.rect(12, 13, 12, 15, s)
        f.rect(11, 12, 11, 13, s)
        f.rect(9, 12, 10, 12, sk)
    elif arms == "up":
        f.rect(2, 8, 2, 12, s)
        f.px(2, 7, sk)
        f.rect(13, 8, 13, 12, s)
        f.px(13, 7, sk)
        f.px(3, 12, s)
        f.px(12, 12, s)
    elif arms in ("book0", "book1"):
        f.rect(3, 12, 3, 15, s)
        f.rect(12, 12, 12, 15, s)
        f.rect(5, 14, 10, 17, rgb("#a04a3a"))
        f.rect(6, 14, 9, 15, rgb("#fbf3d0"))
        f.px(7 if arms == "book0" else 8, 14, rgb("#cfc59c"))
        f.rect(7, 16, 8, 17, rgb("#7c382c"))
        f.px(4, 15, sk)
        f.px(11, 15, sk)
    elif arms == "limp":
        f.rect(3, 13, 3, 18, s)
        f.px(3, 19, sk)
        f.rect(12, 13, 12, 18, s)
        f.px(12, 19, sk)


def head_front(f, c, style, hy, eyes, mouth):
    h, hh, sk = c["hair"], c["hair_hi"], c["skin"]
    f.rect(4, 2 + hy, 11, 2 + hy, h)
    f.rect(3, 3 + hy, 12, 5 + hy, h)
    f.rect(5, 3 + hy, 8, 3 + hy, hh)
    f.rect(3, 6 + hy, 12, 10 + hy, sk)
    f.rect(4, 11 + hy, 11, 11 + hy, c["skin_dk"])
    # 앞머리와 옆머리
    f.px(3, 6 + hy, h)
    f.px(4, 6 + hy, h)
    f.px(12, 6 + hy, h)
    f.px(11, 6 + hy, h)
    side_end = {"short": 7, "bun": 7, "long": 14}[style]
    f.rect(3, 7 + hy, 3, side_end + hy, h)
    f.rect(12, 7 + hy, 12, side_end + hy, h)
    if style == "bun":
        f.rect(6, 0 + hy, 9, 1 + hy, h)
        f.px(7, 0 + hy, hh)
    eye = OUTLINE
    if eyes == "open":
        f.rect(5, 8 + hy, 5, 9 + hy, eye)
        f.rect(10, 8 + hy, 10, 9 + hy, eye)
    elif eyes == "closed":
        f.rect(5, 9 + hy, 6, 9 + hy, eye)
        f.rect(9, 9 + hy, 10, 9 + hy, eye)
    elif eyes in ("up_l", "up_r"):
        dx = -1 if eyes == "up_l" else 1
        f.px(5 + dx, 7 + hy, eye)
        f.px(5 + dx, 8 + hy, eye)
        f.px(10 + dx, 7 + hy, eye)
        f.px(10 + dx, 8 + hy, eye)
    elif eyes == "down":
        f.rect(5, 9 + hy, 5, 9 + hy, eye)
        f.rect(10, 9 + hy, 10, 9 + hy, eye)
        f.rect(4, 8 + hy, 6, 8 + hy, c["skin_dk"])
        f.rect(9, 8 + hy, 11, 8 + hy, c["skin_dk"])
    elif eyes == "wide":
        f.rect(5, 7 + hy, 6, 9 + hy, rgb("#ffffff"))
        f.rect(9, 7 + hy, 10, 9 + hy, rgb("#ffffff"))
        f.px(5, 8 + hy, eye)
        f.px(10, 8 + hy, eye)
    elif eyes == "x":
        for ex in (5, 9):
            f.px(ex, 7 + hy, eye)
            f.px(ex + 1, 8 + hy, eye)
            f.px(ex + 1, 7 + hy, eye)
            f.px(ex, 8 + hy, eye)
    if eyes not in ("wide", "x"):
        f.px(4, 10 + hy, rgb("#f0a898"))
        f.px(11, 10 + hy, rgb("#f0a898"))
    if mouth == "smile":
        f.rect(7, 10 + hy, 8, 10 + hy, rgb("#b5564f"))
    elif mouth == "open":
        f.rect(7, 10 + hy, 8, 11 + hy, rgb("#7a2f2f"))
    elif mouth == "flat":
        f.rect(7, 10 + hy, 9, 10 + hy, rgb("#8a4a44"))


def front(look, hy=0, eyes="open", mouth="smile", arms="down", legs="stand"):
    f, c = Frame(), colors(look)
    legs_front(f, c, legs)
    torso_front(f, c)
    arms_front(f, c, arms)
    head_front(f, c, look["style"], hy, eyes, mouth)
    return f


def back(look, hy=0, arms="down", legs="stand"):
    f, c = Frame(), colors(look)
    legs_front(f, c, legs)
    f.rect(4, 12, 11, 18, c["shirt"])
    f.rect(4, 18, 11, 18, c["shirt_dk"])
    arms_front(f, c, arms)
    h, hh = c["hair"], c["hair_hi"]
    f.rect(4, 2 + hy, 11, 2 + hy, h)
    f.rect(3, 3 + hy, 12, 9 + hy, h)
    f.rect(5, 4 + hy, 9, 4 + hy, hh)
    f.rect(4, 10 + hy, 11, 10 + hy, h)
    f.rect(5, 11 + hy, 10, 11 + hy, c["skin_dk"])
    if look["style"] == "long":
        f.rect(3, 10 + hy, 12, 15 + hy, h)
        f.rect(4, 16 + hy, 11, 16 + hy, h)
    if look["style"] == "bun":
        f.rect(6, 0 + hy, 9, 1 + hy, h)
        f.px(7, 0 + hy, hh)
    return f


def side_left(look, hy=0, step="stand"):
    f, c = Frame(), colors(look)
    p, pd, sh = c["pants"], c["pants_dk"], c["shoes"]
    if step == "stand":
        f.rect(6, 19, 9, 21, p)
        f.rect(5, 22, 9, 22, sh)
    else:
        front_c, back_c = (p, pd) if step == "stride0" else (pd, p)
        f.rect(9, 19, 11, 20, back_c)
        f.rect(9, 21, 11, 21, sh)
        f.rect(4, 19, 6, 21, front_c)
        f.rect(3, 22, 6, 22, sh)
        f.rect(7, 19, 8, 19, p)
    f.rect(5, 12, 10, 18, c["shirt"])
    f.rect(5, 18, 10, 18, c["shirt_dk"])
    ax = {"stand": 7, "stride0": 6, "stride1": 8}[step]
    f.rect(ax, 13, ax + 1, 16, c["shirt_dk"])
    f.rect(ax, 17, ax + 1, 17, c["skin"])
    h, hh, sk = c["hair"], c["hair_hi"], c["skin"]
    f.rect(4, 2 + hy, 11, 2 + hy, h)
    f.rect(3, 3 + hy, 12, 5 + hy, h)
    f.rect(5, 3 + hy, 8, 3 + hy, hh)
    f.rect(3, 6 + hy, 12, 10 + hy, sk)
    f.rect(4, 11 + hy, 10, 11 + hy, c["skin_dk"])
    back_end = {"short": 9, "bun": 9, "long": 15}[look["style"]]
    f.rect(8, 6 + hy, 12, back_end + hy, h)
    f.rect(3, 6 + hy, 5, 6 + hy, h)
    if look["style"] == "bun":
        f.rect(9, 1 + hy, 12, 3 + hy, h)
    f.rect(4, 8 + hy, 4, 9 + hy, OUTLINE)
    f.px(3, 10 + hy, rgb("#f0a898"))
    return f


def mirrored(frame):
    frame.img = frame.img.transpose(Image.FLIP_LEFT_RIGHT)
    return frame


def frames_for(look, name):
    if name == "idle_down":
        return [front(look), front(look, hy=1)]
    if name == "idle_up":
        return [back(look), back(look, hy=1)]
    if name == "idle_left":
        return [side_left(look), side_left(look, hy=1)]
    if name == "idle_right":
        return [mirrored(f) for f in frames_for(look, "idle_left")]
    if name == "walk_down":
        return [front(look, hy=1, arms="swing0", legs="walk0"), front(look), front(look, hy=1, arms="swing1", legs="walk2"), front(look)]
    if name == "walk_up":
        return [back(look, hy=1, arms="swing0", legs="walk0"), back(look), back(look, hy=1, arms="swing1", legs="walk2"), back(look)]
    if name == "walk_left":
        return [side_left(look, hy=1, step="stride0"), side_left(look), side_left(look, hy=1, step="stride1"), side_left(look)]
    if name == "walk_right":
        return [mirrored(f) for f in frames_for(look, "walk_left")]
    if name == "sit_type":
        return [front(look, eyes="down", mouth="flat", arms="type0"), front(look, eyes="down", mouth="flat", arms="type1")]
    if name == "think":
        return [front(look, eyes="up_l", mouth="flat", arms="chin"), front(look, eyes="up_r", mouth="flat", arms="chin")]
    if name == "read":
        return [front(look, eyes="down", arms="book0"), front(look, eyes="down", arms="book1")]
    if name == "sleep":
        return [front(look, hy=1, eyes="closed", mouth="flat"), front(look, hy=2, eyes="closed", mouth="open")]
    if name == "alert":
        a = front(look, eyes="wide", mouth="open", arms="up")
        b = front(look, eyes="wide", mouth="open", arms="up")
        b.img = Image.new("RGBA", (FW, FH), (0, 0, 0, 0))
        b.img.paste(a.img.crop((0, 1, FW, FH)), (0, 0))
        return [a, b]
    if name == "down":
        return [front(look, hy=2, eyes="x", mouth="flat", arms="limp"), front(look, hy=3, eyes="x", mouth="open", arms="limp")]
    raise ValueError(name)


def write_avatars():
    sheets = []
    for i, look in enumerate(LOOKS):
        sheet = Image.new("RGBA", (FW * 4, FH * len(ANIMS)), (0, 0, 0, 0))
        meta = {"frame_w": FW, "frame_h": FH, "anchor": list(ANCHOR), "animations": {}}
        for row, (name, count, fps) in enumerate(ANIMS):
            frames = frames_for(look, name)
            assert len(frames) == count, name
            for j, frame in enumerate(frames):
                sheet.paste(frame.outlined(), (j * FW, row * FH))
            meta["animations"][name] = {"row": row, "frames": count, "fps": fps}
        folder = os.path.join(ASSETS, "avatars", f"default-{i}")
        os.makedirs(folder, exist_ok=True)
        sheet.save(os.path.join(folder, "sheet.png"))
        with open(os.path.join(folder, "sheet.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(meta, f, ensure_ascii=False, indent=1)
            f.write("\n")
        sheets.append(sheet)
    return sheets


def frame_of(sheet, name, j=0):
    row = [a[0] for a in ANIMS].index(name)
    return sheet.crop((j * FW, row * FH, (j + 1) * FW, (row + 1) * FH))


def write_preview(floor, furniture, above, spots, sheets):
    """앱이 그릴 순서 그대로 합성한 미리보기."""
    scene = Image.alpha_composite(floor, furniture)
    by_name = {name: (x, y) for name, x, y, _ in spots}
    cast = [("desk.0", 0, "sit_type"), ("desk.1", 1, "think"), ("shelf.0", 2, "read"), ("rest.3", 3, "sleep"),
            ("lounge.0", 1, "idle_right"), ("lounge.1", 2, "idle_left"), ("lounge.3", 3, "alert"), ("desk.3", 0, "down")]
    placed = sorted(cast, key=lambda item: by_name[item[0]][1])
    for spot, who, anim in placed:
        x, y = by_name[spot]
        frame = frame_of(sheets[who], anim)
        scene.alpha_composite(frame, (x - ANCHOR[0], y - ANCHOR[1]))
    scene = Image.alpha_composite(scene, above)
    scene = scene.resize((W * 3, H * 3), Image.NEAREST)

    strip = Image.new("RGBA", (FW * 4 * len(sheets) + 8 * (len(sheets) - 1), FH * len(ANIMS)), rgb("#2b3140"))
    for i, sheet in enumerate(sheets):
        strip.alpha_composite(sheet, (i * (FW * 4 + 8), 0))
    strip = strip.resize((strip.width * 3, strip.height * 3), Image.NEAREST)

    out = Image.new("RGBA", (scene.width + strip.width + 24, max(scene.height, strip.height)), rgb("#1e2230"))
    out.alpha_composite(scene, (0, 0))
    out.alpha_composite(strip, (scene.width + 24, 0))
    out.save(os.path.join(ASSETS, "preview.png"))


if __name__ == "__main__":
    floor, furniture, above, spots, tile_count = write_map()
    sheets = write_avatars()
    write_preview(floor, furniture, above, spots, sheets)
    print(f"맵 {MAP_W}x{MAP_H} 타일, 타일셋 {tile_count}장, 지점 {len(spots)}개, 아바타 {len(sheets)}명")
