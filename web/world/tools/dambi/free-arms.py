# 담비의 팔을 몸에서 떼어 낸다.
# Tripo 원형은 만세 자세라 볼 아래쪽이 위팔과 한 그물로 붙어 있어, 팔을 내리면 볼 털이 따라 늘어났다.
# 여기서는 볼과 닿지 않는 손 쪽만 남기고 안쪽 팔을 지운 뒤, 곧은 원통과 어깨 공(관절)을 새로 만들어 붙인다.
# 팔은 몸과 이어지지 않은 닫힌 덩어리가 되고, 옆으로 곧게 뻗은 자세(T 자세)로 돌려 놓는다. 몸에 남은 구멍은 메운다.
#
# Blender -b -P tools/dambi/free-arms.py -- public/dambi-rig8.glb public/dambi-rig9.glb
import bpy, bmesh, sys, math
import numpy as np
from collections import deque
from mathutils import Vector, Matrix

src, out = sys.argv[sys.argv.index('--') + 1:][:2]

# 원형에서 잰 팔 축(어깨 쪽 S → 손끝 T). 좌표는 Blender(앞 +X, 왼쪽 +Y, 위 +Z).
# keep: 이 거리(S 에서 축을 따라)부터 손끝까지는 볼과 닿지 않아 그대로 남긴다.
ARMS = {
    'L': dict(S=(0.101, 0.243, 0.352), T=(0.296, 0.464, 0.502), keep=0.19, side=1),
    'R': dict(S=(0.15, -0.10, 0.41), T=(0.18, -0.335, 0.455), keep=0.155, side=-1),
}
REACH = 0.115      # 팔 축에서 이 거리 안이고 면이 바깥을 보면 팔
LENGTH = 0.27      # 어깨 관절에서 손끝까지(양쪽 같게)
RADIUS = 0.07      # 새로 만드는 위팔과 어깨 공의 반지름
SHOULDER_Z = 0.40  # 어깨 관절 높이
SHOULDER_IN = 0.01  # 몸통 옆면에서 관절을 안으로 넣는 깊이
RING_STEP = 0.03

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
body = next(o for o in bpy.data.objects if o.type == 'MESH' and o.parent == rig and o.name != 'SmileCover')
for o in list(bpy.data.objects):
    if o.type == 'MESH' and o.parent != rig:
        bpy.data.objects.remove(o)  # 불러올 때 생기는 뼈 모양 표시용 공
for b in rig.pose.bones:
    b.custom_shape = None
me = body.data
groups = [g.name for g in body.vertex_groups]
gi = {n: i for i, n in enumerate(groups)}
ARM_GROUPS = [gi[s + n] for s in 'LR' for n in ('_Upperarm', '_Forearm')]

bm = bmesh.new()
bm.from_mesh(me)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)  # UV 이음매에서 갈라진 꼭짓점을 붙여 실제 그물을 본다
bm.normal_update()
bm.verts.ensure_lookup_table()
uv = bm.loops.layers.uv.active
dl = bm.verts.layers.deform.verify()
shapes = [bm.verts.layers.shape[k] for k in bm.verts.layers.shape.keys()]


def classify(spec):
    S = Vector(spec['S']); D = (Vector(spec['T']) - S); L = D.length; D.normalize()
    arm = {}
    for v in bm.verts:
        rel = v.co - S; t = rel.dot(D); rad = rel - D * t; r = rad.length
        if r < REACH and 0 < t < L + 0.08 and v.normal.dot(rad) > 0:
            arm[v] = t
    # 팔에 둘러싸인 작은 섬(발바닥 돌기의 오목한 곳)도 팔이다
    seen = set(arm)
    for v in list(arm):
        for e in v.link_edges:
            w = e.other_vert(v)
            if w in seen:
                continue
            comp = [w]; seen.add(w); q = deque([w]); small = True
            while q:
                u = q.popleft()
                for e2 in u.link_edges:
                    x = e2.other_vert(u)
                    if x not in seen and x not in arm:
                        seen.add(x); comp.append(x); q.append(x)
                        if len(comp) > 20:
                            small = False; q.clear(); break
            if small:
                for u in comp:
                    arm[u] = (u.co - S).dot(D)
            # 큰 덩어리(몸)는 seen 에 일부만 들어가도 괜찮다: 다시 만나면 건너뛴다
    return arm, S, D


def boundary_loops(edges):
    """경계 변들을 이어 닫힌 고리(꼭짓점 차례)들로 돌려준다."""
    nb = {}
    for e in edges:
        a, b = e.verts
        nb.setdefault(a, []).append(b); nb.setdefault(b, []).append(a)
    bad = [v for v, n in nb.items() if len(n) != 2]
    if bad:
        raise RuntimeError(f'경계가 고리가 아니다: 갈림 꼭짓점 {len(bad)}개')
    loops = []; left = set(nb)
    while left:
        start = next(iter(left)); loop = [start]; left.discard(start); prev = None; cur = start
        while True:
            nxt = [w for w in nb[cur] if w is not prev]
            nxt = nxt[0] if nxt[0] in left or nxt[0] is start else nxt[-1]
            if nxt is start:
                break
            loop.append(nxt); left.discard(nxt); prev, cur = cur, nxt
        loops.append(loop)
    return loops


def a_uv(v, faces=None):
    for l in v.link_loops:
        if faces is None or l.face in faces:
            return l[uv].uv.copy()
    return None


def paint(face, co):
    for l in face.loops:
        l[uv].uv = co
    face.smooth = True
    face.material_index = 0


def texture_pixels():
    img = next(i for i in bpy.data.images if i.name.startswith('dambi-bake'))
    w, h = img.size
    return np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)[:, :, :3], w, h


PIX, PW, PH = texture_pixels()


def color_at(co):
    return PIX[min(PH - 1, max(0, int(co.y % 1 * PH))), min(PW - 1, max(0, int(co.x % 1 * PW)))]


def face_color(f):
    c = Vector((0, 0))
    for l in f.loops:
        c += l[uv].uv
    return color_at(c / len(f.loops))


def lum(c):
    return float(c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11)


def is_pad(c):  # 발바닥 노랑
    return c[0] > 0.55 and c[2] < 0.6 * c[0]


arm_info = {}
all_arm = set()
doomed = set()
for s, spec in ARMS.items():
    arm, S, D = classify(spec)
    keep = {v for v, t in arm.items() if t >= spec['keep']}
    for v in arm:
        for f in v.link_faces:
            if not all(w in keep for w in f.verts):
                doomed.add(f)
    arm_info[s] = dict(arm=arm, keep=keep, S=S, D=D)
    all_arm |= set(arm)
    print(s, '팔 꼭짓점', len(arm), '남기는 손', len(keep))

# 남는 손 조각에서 한 점으로만 이어진 곳(갈림)을 없앤다
for _ in range(10):
    again = False
    for s, info in arm_info.items():
        for v in list(info['keep']):
            alive = [f for f in v.link_faces if f not in doomed]
            if not alive:
                info['keep'].discard(v); continue
            edge_open = sum(1 for e in v.link_edges if sum(1 for f in e.link_faces if f not in doomed) == 1)
            if edge_open > 2:
                doomed.update(alive); info['keep'].discard(v); again = True
    if not again:
        break

body_edge_verts = set()
for f in doomed:
    for v in f.verts:
        if v not in all_arm:
            body_edge_verts.add(v)
bmesh.ops.delete(bm, geom=list(doomed), context='FACES')
gone = [v for v in bm.verts if not v.link_faces]
for info in arm_info.values():
    info['arm'] = {v: t for v, t in info['arm'].items() if v.is_valid and v.link_faces}
    info['keep'] = {v for v in info['keep'] if v.is_valid and v.link_faces}
bmesh.ops.delete(bm, geom=gone, context='VERTS')
all_arm = {v for info in arm_info.values() for v in info['keep']}

# ---- 몸의 구멍 메우기 ----
hole_edges = [e for e in bm.edges if e.is_boundary and e.verts[0] not in all_arm and e.verts[1] not in all_arm]
# 갈림 꼭짓점이 있으면 그 둘레 면을 조금 더 지워 고리로 만든다
for _ in range(10):
    cnt = {}
    for e in hole_edges:
        for v in e.verts:
            cnt[v] = cnt.get(v, 0) + 1
    bad = [v for v, n in cnt.items() if n != 2]
    if not bad:
        break
    bmesh.ops.delete(bm, geom=list({f for v in bad for f in v.link_faces}), context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    hole_edges = [e for e in bm.edges if e.is_boundary and e.verts[0] not in all_arm and e.verts[1] not in all_arm]
holes = boundary_loops(hole_edges)
print('몸 구멍', [len(h) for h in holes])
# ---- 몸에서 팔뼈 묶임을 걷어 낸다(원형은 볼·꼬리 일부가 팔뼈에 묶여 있었다) ----
body_verts = [v for v in bm.verts if v not in all_arm]
weak = []
for v in body_verts:
    d = v[dl]
    for g in ARM_GROUPS:
        if g in d:
            del d[g]
    tot = sum(d.values())
    if tot < 0.5:
        weak.append(v)
    else:
        for g in list(d.keys()):
            d[g] = d[g] / tot
weak_set = set(weak)
relax = False
for _ in range(400):
    todo = []
    for v in weak:
        acc = {}; n = 0
        for e in v.link_edges:
            w = e.other_vert(v)
            if w in all_arm:
                continue
            tw = sum(w[dl].values())
            if tw < 0.5:
                continue
            # 같은 곡면으로 이어진 이웃에서만 받는다(볼과 목도리는 골로 꺾여 만나므로 서로 넘어가지 않게)
            k = max(0.0, v.normal.dot(w.normal)) ** 6
            if k < 0.3 and not relax:
                continue
            k = max(k, 0.01)
            n += k
            for g, x in w[dl].items():
                acc[g] = acc.get(g, 0) + k * x / tw
        if n:
            todo.append((v, {g: x / n for g, x in acc.items()}))
    if not todo:
        if not weak or relax:
            break
        relax = True  # 꺾인 이웃밖에 없는 꼭짓점은 마지막에 조건 없이 받는다
        continue
    for v, d in todo:
        v[dl].clear()
        for g, x in d.items():
            v[dl][g] = x
    done = {v for v, _ in todo}
    weak = [v for v in weak if v not in done]
print('팔뼈에 잘못 묶였던 몸 꼭짓점', len(weak_set), '남은 것', len(weak))
for _ in range(6):  # 옮긴 자리의 경계를 부드럽게
    nxt = []
    for v in weak_set:
        acc = dict(v[dl].items()); n = 1
        for e in v.link_edges:
            w = e.other_vert(v)
            if w in all_arm:
                continue
            n += 1
            for g, x in w[dl].items():
                acc[g] = acc.get(g, 0) + x
        nxt.append((v, {g: x / n for g, x in acc.items()}))
    for v, d in nxt:
        v[dl].clear()
        for g, x in d.items():
            v[dl][g] = x


# ---- 꼬리는 골반뼈만 따르게 한다 ----
# 원형의 자동 묶임은 큰 꼬리의 일부를 머리·등뼈·허벅지에 묶어 놓아, 몸을 틀거나 숙이면 꼬리가 찢기듯 접혔다.
far_back = [v.co for v in bm.verts if v.co.x < -0.1]
A_ = np.array([[2 * c.x, 2 * c.y, 2 * c.z, 1] for c in far_back]); b_ = np.array([c.length_squared for c in far_back])
sol = np.linalg.lstsq(A_, b_, rcond=None)[0]
tail_c = Vector(sol[:3]); tail_r = math.sqrt(sol[3] + tail_c.length_squared)
tail_n = 0
for v in bm.verts:
    if v in all_arm:
        continue
    rel = v.co - tail_c; d = rel.length
    if d < tail_r + 0.1 and v.normal.dot(rel) / max(d, 1e-6) > 0.35:
        if v[dl].get(gi['Pelvis'], 0) < 0.999:
            tail_n += 1
        v[dl].clear(); v[dl][gi['Pelvis']] = 1.0
print('꼬리 가운데', tuple(round(x, 3) for x in tail_c), '반지름', round(tail_r, 3), '골반뼈로 옮긴 꼭짓점', tail_n)

# 왼손이 닿아 있던 볼 아래쪽에 구워진 손 그늘(어두운 타원). 원형(rig8)에서 잰 자리다.
HAND_SHADOW = dict(x=0.216, z=0.504, rx=0.045, rz=0.035, y_min=0.25)


def clear_hand_shadow():
    """왼쪽 볼 아래의 손 그늘을 둘레의 흰 털 색으로 칠한다. 자리는 HAND_SHADOW 로 정해 두었다."""
    h = HAND_SHADOW
    cream = lambda c: lum(c) > 0.55 and c[2] > 0.7 * c[0]
    spot = []; light = []
    for f in bm.faces:
        c = f.calc_center_median()
        if c.y < h['y_min'] or f.normal.y < 0.1 or any(v in all_arm for v in f.verts):
            continue
        d = ((c.x - h['x']) / h['rx']) ** 2 + ((c.z - h['z']) / h['rz']) ** 2
        cols = [face_color(f)] + [color_at(l[uv].uv) for l in f.loops]
        if d < 1 and min(lum(k) for k in cols) < 0.45:
            spot.append(f)
        elif d < 6 and all(cream(k) for k in cols):
            light.append((c, f.loops[0][uv].uv.copy()))
    if light:
        for f in spot:
            c = f.calc_center_median()
            paint(f, min(light, key=lambda p: (p[0] - c).length_squared)[1])
    return len(spot) if light else 0


print('볼의 손 그늘 지운 면', clear_hand_shadow())

patch_new = []
PATCH_RINGS = 5
for loop in holes:
    # 테두리에서 한가운데로 줄어드는 고리들을 만들어 잇고, 매끈한 막이 되게 고른다.
    # (bmesh.ops 의 나누기·삼각화는 잡고 있던 꼭짓점 참조를 무효로 만들어 직접 만든다)
    n = len(loop)
    mid = sum((v.co for v in loop), Vector()) / n
    rim_uv = []
    for v in loop:
        far = v
        for _ in range(4):
            far = max((e.other_vert(far) for e in far.link_edges), key=lambda w: (w.co - mid).length_squared)
        rim_uv.append(a_uv(far))
    # 테두리를 따라 앞뒤 9칸의 밝기 가운데값을 가진 색을 쓴다(한 칸씩 튀는 색이 뾰족한 얼룩이 되지 않게)
    rim_l = [lum(color_at(c)) for c in rim_uv]
    picked = []
    for i in range(n):
        win = sorted(((rim_l[(i + d) % n], (i + d) % n) for d in range(-4, 5)))
        picked.append(rim_uv[win[4][1]])
    rim_uv = picked
    rows = [loop]
    inner_verts = []
    for k in range(1, PATCH_RINGS):
        row = [bm.verts.new(v.co.lerp(mid, k / PATCH_RINGS)) for v in loop]
        rows.append(row); inner_verts += row
    hub = bm.verts.new(mid); inner_verts.append(hub)
    faces = []
    for a_, b_ in zip(rows, rows[1:]):
        for i in range(n):
            j = (i + 1) % n
            f = bm.faces.new((a_[i], a_[j], b_[j], b_[i])); paint(f, rim_uv[i]); faces.append(f)
    for i in range(n):
        f = bm.faces.new((rows[-1][i], rows[-1][(i + 1) % n], hub)); paint(f, rim_uv[i]); faces.append(f)
    for _ in range(60):
        moved = [(v, sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges)) for v in inner_verts]
        for v, c in moved:
            v.co = v.co.lerp(c, 0.6)
    # 묶임 값: 테두리에서 번져 들어오게
    for _ in range(60):
        nxt = []
        for v in inner_verts:
            acc = {}; cnt = 0
            for e in v.link_edges:
                w = e.other_vert(v); cnt += 1
                for g, x in w[dl].items():
                    acc[g] = acc.get(g, 0) + x
            nxt.append((v, {g: x / cnt for g, x in acc.items()}))
        for v, d in nxt:
            v[dl].clear()
            for g, x in d.items():
                v[dl][g] = x
    patch_new += inner_verts
    print('  메운 면', len(faces), '새 꼭짓점', len(inner_verts))

# ---- 어깨 자리: 몸통 옆면에서 조금 안쪽, 좌우 같은 높이 ----
# 꼬리가 오른쪽 뒤로 붙어 있어 몸통 앞쪽 절반(x > 0.12)에서만 폭을 재고, 몸통을 둥글다고 보고 앞뒤 가운데를 잡는다.
torso = [v.co for v in body_verts if abs(v.co.z - SHOULDER_Z) < 0.03 and v.co.x > 0.12
         and v[dl].get(gi['Head'], 0) + v[dl].get(gi['Neck'], 0) < 0.5]
ys = sorted(c.y for c in torso); xs = sorted(c.x for c in torso)
y_lo, y_hi = ys[int(len(ys) * 0.02)], ys[int(len(ys) * 0.98)]
x_mid = xs[int(len(xs) * 0.98)] - (y_hi - y_lo) / 2
print('몸통 폭(어깨 높이)', round(y_lo, 3), round(y_hi, 3), '앞뒤 가운데', round(x_mid, 3))

# ---- 팔: 원통과 어깨 공을 만들고 T 자세로 돌린다 ----
bones = {}
for s, spec in ARMS.items():
    info = arm_info[s]; S, D, keep = info['S'], info['D'], info['keep']
    ring_edges = [e for e in bm.edges if e.is_boundary and e.verts[0] in keep and e.verts[1] in keep]
    loops = boundary_loops(ring_edges)
    if len(loops) != 1:
        raise RuntimeError(f'{s} 손 조각의 열린 고리가 {len(loops)}개')
    ring = loops[0]
    tip_t = max((v.co - S).dot(D) for v in keep)
    piv_t = tip_t - LENGTH
    pivot = S + D * piv_t
    ts = [(v.co - S).dot(D) for v in ring]
    rad = [(v.co - S) - D * t for v, t in zip(ring, ts)]
    rr = [r.length for r in rad]
    ee = [r.normalized() for r in rad]
    n = len(ring)
    # 고리는 삼각형 변을 따라 들쭉날쭉해서, 꼭짓점의 실제 각도를 그대로 쓰면 원통 면이 접힌다.
    # 고리를 따라 간 길이에 비례해 고르게 편 각도로 새 고리들을 만든다.
    u_ax = D.orthogonal().normalized(); v_ax = D.cross(u_ax)
    ang = [math.atan2(e.dot(v_ax), e.dot(u_ax)) for e in ee]
    turn = sum((ang[(i + 1) % n] - ang[i] + math.pi) % (2 * math.pi) - math.pi for i in range(n))
    sign = 1 if turn > 0 else -1
    seg = [(ring[(i + 1) % n].co - ring[i].co).length for i in range(n)]
    total = sum(seg); acc = 0; even = []
    for i in range(n):
        even.append(sign * 2 * math.pi * acc / total); acc += seg[i]
    off = math.atan2(sum(math.sin(a - b) for a, b in zip(ang, even)), sum(math.cos(a - b) for a, b in zip(ang, even)))
    ee = [u_ax * math.cos(a + off) + v_ax * math.sin(a + off) for a in even]
    r_ring = sorted(rr)[n // 2]
    t_top = min(ts) - 0.012
    K = max(2, math.ceil((t_top - piv_t) / RING_STEP))
    levels = [ring]
    made = []
    for k in range(K + 1):
        a = k / K
        t = t_top + (piv_t - t_top) * a
        r = r_ring + (RADIUS - r_ring) * min(1, a * 2)
        row = [bm.verts.new(S + D * t + ee[i] * r) for i in range(n)]
        levels.append(row); made += row
    for deg in (30, 60):
        c, si = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        row = [bm.verts.new(pivot + (ee[i] * c - D * si) * RADIUS) for i in range(n)]
        levels.append(row); made += row
    apex = bm.verts.new(pivot - D * RADIUS); made.append(apex)
    # 새 면은 팔 털의 가운데 색 한 점으로 칠한다(고리 꼭짓점 색을 그대로 쓰면 발바닥 노랑이 줄무늬로 번진다)
    cand = [l[uv].uv.copy() for v in keep for l in v.link_loops]
    cols = np.array([color_at(c) for c in cand])
    fur = cand[int(np.argmin(np.linalg.norm(cols - np.median(cols, axis=0), axis=1)))]
    # 남긴 손에서 고리 가까운 띠는 볼·몸과 맞닿았던 자리라 그늘과 볼 색이 구워져 있다. 털 색으로 덮는다.
    # 남긴 손도 발바닥(노랑)과 그 둘레만 원래 그림을 두고 털 색 하나로 칠한다.
    # 원래 그림에는 볼·몸과 맞닿았던 자리의 그늘과 볼 색이 구워져 있어 새 위팔과 색이 어긋난다.
    hand = {f for v in keep for f in v.link_faces}
    pads = {f for f in hand if is_pad(face_color(f)) or any(is_pad(color_at(l[uv].uv)) for l in f.loops)}
    pads |= {g for f in pads for v in f.verts for g in v.link_faces}
    for f in hand - pads:
        paint(f, fur)
    for a_, b_ in zip(levels, levels[1:]):
        for i in range(n):
            j = (i + 1) % n
            paint(bm.faces.new((a_[i], a_[j], b_[j], b_[i])), fur)
    last = levels[-1]
    for i in range(n):
        paint(bm.faces.new((last[i], last[(i + 1) % n], apex)), fur)
    arm_verts = list(keep) + made
    # 옆으로 곧게: 축 D 를 좌우 방향으로 돌리고 어깨 자리에 놓는다
    target = Vector((0, spec['side'], 0))
    rot = D.rotation_difference(target).to_matrix()
    edge = y_hi if spec['side'] > 0 else y_lo
    home = Vector((x_mid, edge - spec['side'] * SHOULDER_IN, SHOULDER_Z))
    half = LENGTH / 2
    for v in arm_verts:
        v.co = home + rot @ (v.co - pivot)
        for sh in shapes:
            v[sh] = v.co
        u = (v.co - home).dot(target)
        w = min(1, max(0, (u - half) / 0.05 + 0.5))  # 팔꿈치 둘레 5cm 에서 섞는다
        v[dl].clear()
        if w < 1:
            v[dl][gi[s + '_Upperarm']] = 1 - w
        if w > 0:
            v[dl][gi[s + '_Forearm']] = w
    bones[s] = (home, home + target * half, home + target * LENGTH)
    print(s, '고리', n, '새 꼭짓점', len(made), '어깨', tuple(round(x, 3) for x in home))

for v in patch_new:
    for sh in shapes:
        v[sh] = v.co
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
print('열린 변', sum(1 for e in bm.edges if e.is_boundary), '겹친 변', sum(1 for e in bm.edges if not e.is_manifold and not e.is_boundary))
bm.to_mesh(me)
bm.free()
for name in ('custom_normal',):
    if name in me.attributes:
        me.attributes.remove(me.attributes[name])
for p in me.polygons:
    p.use_smooth = True
me.update()

# ---- 팔뼈를 새 팔에 맞춘다 ----
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
inv = rig.matrix_world.inverted()
for s, (a, b, c) in bones.items():
    up = rig.data.edit_bones[s + '_Upperarm']; lo = rig.data.edit_bones[s + '_Forearm']
    lo.use_connect = False
    up.head = inv @ a; up.tail = inv @ b
    lo.head = inv @ b; lo.tail = inv @ c
    up.roll = 0; lo.roll = 0
bpy.ops.object.mode_set(mode='OBJECT')

bpy.ops.export_scene.gltf(filepath=out, export_image_format='WEBP', export_image_quality=95,
                          export_animations=False, export_skins=True, export_morph=True)
print('FREE ARMS', len(me.vertices), 'vertices', len(me.polygons), 'faces', list(me.shape_keys.key_blocks.keys()))
