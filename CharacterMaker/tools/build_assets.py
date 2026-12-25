"""마네킹, 뼈대, 부품, 동작을 만들어 assets/character.glb 로 내보낸다.

실행 (둘 중 하나):
    blender -b --factory-startup -P tools/build_assets.py
    python tools/build_assets.py            # pip install bpy 한 환경

--blend <경로> 를 주면 편집용 .blend 도 저장한다 (blender 로 실행할 땐 `--` 뒤에).

좌표: Z가 위, 캐릭터는 -Y를 본다. 캐릭터의 왼쪽(_L)이 +X.
옷은 몸과 같은 단면 함수에 두께만 더해 만들고 웨이트 함수도 공유한다.
그래서 어떤 동작에서도 몸과 똑같이 휘어져 몸이 옷을 뚫지 않는다.
"""
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

ROOT = Path(__file__).resolve().parent.parent
CATALOG = json.loads((ROOT / "catalog.json").read_text(encoding="utf-8"))

HEAD = Vector((0, 0, 1.17))
HEAD_R = (0.40, 0.37, 0.37)
SHOULDER = Vector((0.13, 0, 0.73))
ARM_DOWN = math.radians(40)  # 기본 자세에서 팔이 수평보다 내려간 각도
UPPER, FORE = 0.15, 0.14
HIP = Vector((0.088, 0, 0.42))
ANKLE_Z = 0.08
IDLE_ARM = 22  # 동작에서 팔을 더 내리는 각도. 소품도 이 자세에 맞춰 세운다
FPS = 30

SIDES = (("L", 1), ("R", -1))


# ───────────────────────── 공통 계산 ─────────────────────────

def smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def curve(keys, x):
    """(x, 값...) 표를 부드럽게 보간한다 (Catmull-Rom)."""
    if x <= keys[0][0]:
        return keys[0][1:]
    if x >= keys[-1][0]:
        return keys[-1][1:]
    i = next(k for k in range(len(keys) - 1) if keys[k + 1][0] >= x)
    p1, p2 = keys[i], keys[i + 1]
    p0 = keys[i - 1] if i else p1
    p3 = keys[i + 2] if i + 2 < len(keys) else p2
    h = p2[0] - p1[0]
    t = (x - p1[0]) / h
    out = []
    for c in range(1, len(p1)):
        m1 = (p2[c] - p0[c]) / (p2[0] - p0[0]) * h
        m2 = (p3[c] - p1[c]) / (p3[0] - p1[0]) * h
        out.append((2 * t**3 - 3 * t**2 + 1) * p1[c] + (t**3 - 2 * t**2 + t) * m1
                   + (-2 * t**3 + 3 * t**2) * p2[c] + (t**3 - t**2) * m2)
    return tuple(out)


def steps(a, b, n):
    return [a + (b - a) * i / n for i in range(n + 1)]


# ───────────────────────── 메시 빌더 ─────────────────────────

class Builder:
    def __init__(self):
        self.verts, self.weights, self.faces, self.mats = [], [], [], []

    def vert(self, co, w):
        self.verts.append(Vector(co))
        self.weights.append(w)
        return len(self.verts) - 1

    def face(self, idx, mat):
        self.faces.append(tuple(idx))
        self.mats.append(mat)

    def loft(self, rings, mat="primary", start=None, end=None, flip=False, closed=True):
        """rings: [[(좌표, 웨이트), ...], ...]. mat 은 이름 또는 (줄 번호 -> 이름).
        start/end 에 (좌표, 웨이트)를 주면 그 점으로 막는다."""
        mat_at = mat if callable(mat) else (lambda _i: mat)
        ids = [[self.vert(*p) for p in ring] for ring in rings]
        n = len(ids[0])

        def add(idx, m):
            self.face(idx[::-1] if flip else idx, m)

        for i in range(len(ids) - 1):
            for j in range(n if closed else n - 1):
                k = (j + 1) % n
                add((ids[i][j], ids[i][k], ids[i + 1][k], ids[i + 1][j]), mat_at(i))
        if start:
            p = self.vert(*start)
            for j in range(n):
                add((p, ids[0][(j + 1) % n], ids[0][j]), mat_at(0))
        if end:
            p = self.vert(*end)
            for j in range(n):
                add((p, ids[-1][j], ids[-1][(j + 1) % n]), mat_at(len(ids) - 1))

    def tube(self, points, radii, w, mat="primary", seg=12, cap=True):
        """점들을 따라가는 관. w 는 웨이트 또는 (좌표 -> 웨이트)."""
        points = [Vector(p) for p in points]
        wf = w if callable(w) else (lambda _co: w)
        rings, side = [], None
        for i, p in enumerate(points):
            d = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
            if side is None:
                ref = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((0, 1, 0))
                side = ref.cross(d).normalized()
            side = (side - d * side.dot(d)).normalized()
            up = d.cross(side)
            r = radii[i] if isinstance(radii, (list, tuple)) else radii
            ring = []
            for j in range(seg):
                a = 2 * math.pi * j / seg
                co = p + (side * math.cos(a) + up * math.sin(a)) * r
                ring.append((co, wf(co)))
            rings.append(ring)
        self.loft(rings, mat, start=(points[0], wf(points[0])) if cap else None,
                  end=(points[-1], wf(points[-1])) if cap else None)

    def torus(self, center, major, minor, w, mat="primary", axis_tilt=None, seg=28, sides=10):
        """major: 각도 -> (좌표), minor: 각도 -> 굵기. 닫힌 고리."""
        rot = axis_tilt or Matrix.Identity(3)
        wf = w if callable(w) else (lambda _co: w)
        rings = []
        for i in range(seg + 1):
            a = 2 * math.pi * i / seg
            c, r = Vector(major(a)), minor(a)
            t = (Vector(major(a + 0.01)) - Vector(major(a - 0.01))).normalized()
            up = Vector((0, 0, 1))
            out = t.cross(up).normalized()
            ring = []
            for j in range(sides):
                b = 2 * math.pi * j / sides
                co = Vector(center) + rot @ (c + (up * math.cos(b) + out * math.sin(b)) * r)
                ring.append((co, wf(co)))
            rings.append(ring)
        self.loft(rings, mat, flip=True)

    def ball(self, center, r, w, mat="primary", seg=16, rows=10, rot=None, floor=None):
        """타원체. mat 은 이름 또는 (아래 0 ~ 위 1 -> 이름)."""
        center, rot = Vector(center), rot or Matrix.Identity(3)

        def at(th, a):
            co = center + rot @ Vector((r[0] * math.sin(th) * math.cos(a),
                                        r[1] * math.sin(th) * math.sin(a),
                                        -r[2] * math.cos(th)))
            if floor is not None:
                co.z = max(co.z, floor)
            return co

        rings = [[(at(math.pi * i / rows, 2 * math.pi * j / seg), w) for j in range(seg)]
                 for i in range(1, rows)]
        m = (lambda i: mat((1 - math.cos(math.pi * (i + 1.5) / rows)) / 2)) if callable(mat) else mat
        self.loft(rings, m, start=(at(0, 0), w), end=(at(math.pi, 0), w))

    def box(self, center, half, w, mat="primary", power=0.35, seg=24, rows=12):
        """모서리가 둥근 상자 (초타원체)."""
        def p(v):
            return math.copysign(abs(v) ** power, v)

        c = Vector(center)
        rings = []
        for i in range(1, rows):
            th = -math.pi / 2 + math.pi * i / rows
            rings.append([(c + Vector((half[0] * p(math.cos(th)) * p(math.cos(a)),
                                       half[1] * p(math.cos(th)) * p(math.sin(a)),
                                       half[2] * p(math.sin(th)))), w)
                          for a in (2 * math.pi * j / seg for j in range(seg))])
        self.loft(rings, mat, start=(c - Vector((0, 0, half[2])), w), end=(c + Vector((0, 0, half[2])), w))


# ───────────────────────── 몸의 단면과 웨이트 ─────────────────────────

TORSO = [  # z, 가로 반지름, 앞뒤 반지름
    (0.35, 0.110, 0.095), (0.40, 0.160, 0.132), (0.48, 0.172, 0.142), (0.58, 0.162, 0.132),
    (0.68, 0.155, 0.120), (0.75, 0.135, 0.102), (0.80, 0.085, 0.078), (0.86, 0.068, 0.064),
]
ARM = [(0.0, 0.056), (0.5, 0.050), (1.0, 0.043)]   # t(어깨 0 ~ 손목 1), 반지름
LEG = [(0.0, 0.084), (0.5, 0.072), (1.0, 0.060)]   # t(골반 0 ~ 발목 1), 반지름


def torso_w(co):
    z = co[2]
    a, b = smooth(0.46, 0.56, z), smooth(0.60, 0.70, z)
    n = smooth(0.79, 0.85, z)
    w = {"hips": 1 - a, "spine": a * (1 - b), "chest": b * (1 - n), "head": b * n}
    return {k: v for k, v in w.items() if v > 1e-4}


def arm_w(side, t):
    k = smooth(0.40, 0.64, t)
    return {f"upperarm_{side}": 1 - k, f"forearm_{side}": k}


def leg_w(side, t):
    k = smooth(0.36, 0.64, t)
    return {f"thigh_{side}": 1 - k, f"shin_{side}": k}


def torso_point(z, a, off):
    """a: 정면(-Y)이 0, 캐릭터 왼쪽(+X)으로 증가."""
    rx, ry = curve(TORSO, z)
    return Vector(((rx + off) * math.sin(a), -(ry + off) * math.cos(a), z))


def torso(b, z0, z1, off, mat="primary", rows=16, seg=28, close_bottom=False, lip=True):
    """off: 두께 또는 (z -> 두께). lip 은 옷단을 안쪽으로 접는다."""
    of = off if callable(off) else (lambda _z: off)
    levels = [(z, of(z)) for z in steps(z0, z1, rows)]
    if lip:
        levels.append((z1, 0.001))
        if not close_bottom:
            levels.insert(0, (z0, 0.001))
    first = 1 if lip and not close_bottom else 0
    m = (lambda i: mat(levels[min(max(i, first), len(levels) - 1)][0])) if callable(mat) else mat
    rings = [[(torso_point(z, 2 * math.pi * j / seg, o), torso_w((0, 0, z))) for j in range(seg)]
             for z, o in levels]
    z_low = z0 - 0.022 - of(z0)
    b.loft(rings, m, start=((0, 0, z_low), torso_w((0, 0, z_low))) if close_bottom else None)


def arm_dir(sx):
    return Vector((sx * math.cos(ARM_DOWN), 0, -math.sin(ARM_DOWN)))


def shoulder(sx):
    return Vector((sx * SHOULDER.x, SHOULDER.y, SHOULDER.z))


def limb(b, origin, d, length, profile, wf, t0, t1, off, mat, rows, seg, lip):
    of = off if callable(off) else (lambda _t: off)
    side = Vector((0, 1, 0))
    up = d.cross(side)
    levels = [(t, of(t)) for t in steps(t0, t1, rows)]
    if lip:
        levels.append((t1, 0.001))
    m = (lambda i: mat(levels[min(i, len(levels) - 1)][0])) if callable(mat) else mat
    rings = []
    for t, o in levels:
        r = curve(profile, t)[0] + o
        c = origin + d * (length * t)
        rings.append([(c + (side * math.cos(a) + up * math.sin(a)) * r, wf(t))
                      for a in (2 * math.pi * j / seg for j in range(seg))])
    # 시작 쪽(어깨·골반)은 둥글게 막아 관절이 움직여도 틈이 보이지 않게 한다
    r0 = curve(profile, t0)[0] + of(t0)
    dome = []
    for k in (0.35, 0.7, 0.92):
        c = origin + d * (length * t0 - r0 * 0.6 * math.sqrt(1 - k * k))
        dome.append([(c + (side * math.cos(a) + up * math.sin(a)) * r0 * k, wf(t0))
                     for a in (2 * math.pi * j / seg for j in range(seg))])
    tip = (origin + d * (length * t0 - r0 * 0.6), wf(t0))
    b.loft(dome + rings, (lambda i: m(max(i - 3, 0))) if callable(m) else m, start=tip)


def arm(b, side, sx, t0, t1, off, mat="primary", rows=12, seg=16, lip=True):
    limb(b, shoulder(sx), arm_dir(sx), UPPER + FORE, ARM, lambda t: arm_w(side, t),
         t0, t1, off, mat, rows, seg, lip)


def leg(b, side, sx, t0, t1, off, mat="primary", rows=12, seg=18, lip=True):
    limb(b, Vector((sx * HIP.x, 0, HIP.z)), Vector((0, 0, -1)), HIP.z - ANKLE_Z, LEG,
         lambda t: leg_w(side, t), t0, t1, off, mat, rows, seg, lip)


def hand_center(sx):
    return shoulder(sx) + arm_dir(sx) * (UPPER + FORE + 0.035)


# ───────────────────────── 머리 표면 ─────────────────────────

def cheek(zn):
    """zn: -1(턱) ~ 1(정수리). 볼 쪽을 살짝 부풀린다."""
    return 1 + 0.07 * math.exp(-((zn + 0.35) / 0.35) ** 2)


def head_dir_point(th, a, off=0.0):
    """th: 정수리 0 ~ 턱 pi, a: 정면 0, +X 로 증가."""
    n = Vector((math.sin(th) * math.sin(a), -math.sin(th) * math.cos(a), math.cos(th)))
    k = cheek(n.z)
    return HEAD + Vector((n.x * HEAD_R[0] * k, n.y * HEAD_R[1] * k, n.z * HEAD_R[2])) + n * off


def face_point(x, z, off):
    """정면에서 본 (x, z) 위치를 얼굴 표면에 투영한다."""
    zn = z / HEAD_R[2]
    k = math.sqrt(max(0.0, 1 - zn * zn)) * cheek(zn)
    rx, ry = HEAD_R[0] * k, HEAD_R[1] * k
    y = -ry * math.sqrt(max(0.0, 1 - (x / rx) ** 2))
    n = Vector((x / rx**2, y / ry**2, z / HEAD_R[2] ** 2)).normalized()
    return HEAD + Vector((x, y, z)) + n * off


HEAD_W = {"head": 1.0}


def decal(b, outline, center, off, mat, rings=4, seg=24):
    """얼굴에 붙는 면. outline: 각도 -> (dx, dz)."""
    cx, cz = center
    pts = [outline(2 * math.pi * j / seg) for j in range(seg)]
    mx, mz = sum(p[0] for p in pts) / seg, sum(p[1] for p in pts) / seg
    b.loft([[(face_point(cx + mx + (dx - mx) * k / rings, cz + mz + (dz - mz) * k / rings, off), HEAD_W)
             for dx, dz in pts] for k in range(1, rings + 1)], mat,
           start=(face_point(cx + mx, cz + mz, off), HEAD_W), flip=True)


def stroke(b, pts, r, mat, off=0.002):
    """얼굴 위에 그은 선. 양 끝이 가늘어진다."""
    n = len(pts) - 1
    b.tube([face_point(x, z, off) for x, z in pts],
           [r * (0.35 + 0.65 * math.sin(math.pi * (0.12 + 0.76 * i / n))) for i in range(n + 1)],
           HEAD_W, mat, seg=8)


# ───────────────────────── 몸과 얼굴 ─────────────────────────

def body(b):
    torso(b, 0.35, 0.86, 0.0, "skin", rows=22, close_bottom=True, lip=False)
    for side, sx in SIDES:
        arm(b, side, sx, 0, 1, 0, "skin", rows=14, lip=False)
        leg(b, side, sx, 0, 1, 0, "skin", rows=14, lip=False)
        hw = {f"hand_{side}": 1.0}
        rot = Matrix.Rotation(sx * ARM_DOWN, 3, "Y")
        b.ball(hand_center(sx), (0.062, 0.052, 0.055), hw, "skin", rot=rot)
        b.ball(hand_center(sx) + Vector((sx * 0.0, -0.045, 0.022)), (0.034, 0.022, 0.021), hw, "skin", 10, 8, rot)
        b.ball((sx * HIP.x, -0.025, 0.045), (0.062, 0.095, 0.055), {f"foot_{side}": 1.0}, "skin", floor=0.004)
        b.ball(HEAD + Vector((sx * 0.405, 0.015, -0.055)), (0.035, 0.05, 0.065), HEAD_W, "skin", 12, 8)
    rows, seg = 24, 36
    b.loft([[(head_dir_point(math.pi * i / rows, 2 * math.pi * j / seg), HEAD_W) for j in range(seg)]
            for i in range(1, rows)], "skin", start=(head_dir_point(0, 0), HEAD_W),
           end=(head_dir_point(math.pi, 0), HEAD_W), flip=True)
    b.ball(face_point(0, -0.095, 0.0), (0.017, 0.013, 0.012), HEAD_W, "skin", 10, 6)


EYE_X, EYE_Z = 0.155, -0.035


def eyes(style, size=1.0, blink=1.0):
    def build(b):
        w, h = 0.058 * size, 0.082 * size * blink
        top = 0.12 if style == "sleepy" else 1.0
        for _side, sx in SIDES:
            c = (sx * EYE_X, EYE_Z)
            if style == "smile":
                stroke(b, [(c[0] + w * 1.15 * u, c[1] + h * (0.45 - 0.85 * u * u)) for u in steps(-1, 1, 12)],
                       0.0095, "dark", 0.004)
                continue

            def oval(kx, kz, limit=top):
                return lambda a: (w * kx * math.cos(a), h * min(kz * math.sin(a), limit))

            decal(b, oval(1, 1), c, 0.004, "eye")
            decal(b, oval(0.62, 0.66, top - 0.01), c, 0.006, "dark")
            decal(b, lambda a: (w * 0.27 * math.cos(a), h * 0.21 * math.sin(a)),
                  (c[0] + 0.33 * w, c[1] + h * (-0.16 if style == "sleepy" else 0.42)), 0.008, "white", 2, 14)
            lid = [(c[0] + w * 1.12 * u,
                    c[1] + h * ((0.16 - 0.06 * u * u) if style == "sleepy" else 1.04 * math.sqrt(1 - 0.72 * u * u)))
                   for u in steps(-1, 1, 12)]
            stroke(b, lid, 0.0085, "dark", 0.005)
    return build


def mouth(style):
    def build(b):
        z = -0.165
        if style == "smile":
            stroke(b, [(0.05 * u, z + 0.022 * u * u) for u in steps(-1, 1, 12)], 0.0065, "dark")
        elif style == "neutral":
            stroke(b, [(0.032 * u, z + 0.006) for u in steps(-1, 1, 8)], 0.006, "dark")
        elif style == "cat":
            stroke(b, [(0.055 * u, z + 0.018 * (1 - abs(math.sin(math.pi * u)))) for u in steps(-1, 1, 24)],
                   0.006, "dark")
        else:
            def d_shape(k):
                return lambda a: (0.05 * k * math.cos(a), (0.055 if math.sin(a) < 0 else 0.008) * k * math.sin(a))
            decal(b, d_shape(1), (0, z + 0.018), 0.003, "mouth")
            decal(b, lambda a: (0.026 * math.cos(a), 0.014 * math.sin(a)), (0, z - 0.018), 0.005, "tongue", 2, 16)
    return build


def brows(b):
    for _side, sx in SIDES:
        stroke(b, [(sx * EYE_X + 0.05 * u, 0.088 + 0.012 * (1 - u * u)) for u in steps(-1, 1, 8)], 0.008, "primary")


def blush(b):
    for _side, sx in SIDES:
        decal(b, lambda a: (0.042 * math.cos(a), 0.024 * math.sin(a)), (sx * 0.235, -0.135), 0.0025, "blush", 3, 18)


# ───────────────────────── 헤어 ─────────────────────────

DEG = math.radians
HANG_FROM = 92          # 이 각도까지는 두상을 따라가고, 그 뒤로는 아래로 늘어진다
HANG_UNIT = 0.0065      # 늘어지는 부분의 1도당 길이


def hair_w(co):
    k = 0.55 * smooth(0.85, 0.65, co[2]) if co[2] < 0.85 else 0.0
    return {"head": 1 - k, "chest": k} if k > 0 else HEAD_W


def hair_shell(b, reach, thick=0.034, strands=18, rows=20, seg=108):
    """reach: 정면 기준 각도(0~180) -> 정수리에서 머리카락 끝까지의 각도."""
    def at(a, t, off):
        th = min(t, HANG_FROM)
        p = head_dir_point(DEG(th), a, off)
        if t > HANG_FROM:
            drop = (t - HANG_FROM) * HANG_UNIT
            k = 1 - 0.32 * smooth(0, 0.75, drop)
            p = Vector((p.x * k, p.y * k, p.z - drop))
        return p

    rings = [[] for _ in range(rows + 1)]
    for j in range(seg):
        a = 2 * math.pi * j / seg
        deg = math.degrees(a)
        end = reach(deg if deg <= 180 else 360 - deg)
        lock = abs(math.cos(a * strands / 2))     # 머리카락 다발의 결
        end += 7 * (lock - 0.5)
        for i in range(1, rows + 1):
            f = i / rows
            off = thick + 0.012 * (lock - 0.6) * smooth(0.15, 0.7, f) - thick * 0.45 * smooth(0.8, 1, f)
            co = at(a, end * f, off)
            rings[i - 1].append((co, hair_w(co)))
        co = at(a, end * 0.97, 0.002)
        rings[rows].append((co, hair_w(co)))
    b.loft(rings, start=(head_dir_point(0, 0, thick), HEAD_W), flip=True)


def reach_curve(*keys):
    return lambda d: curve(keys, d)[0]


SHORT = reach_curve((0, 66), (42, 70), (62, 84), (78, 84), (100, 100), (130, 122), (180, 126))
TIED = reach_curve((0, 66), (42, 70), (60, 92), (74, 104), (100, 104), (130, 116), (180, 120))


def tie(b, center, r, axis):
    rot = Vector((0, 0, 1)).rotation_difference(Vector(axis)).to_matrix()
    b.torus(center, lambda a: (r * math.cos(a), r * math.sin(a), 0), lambda _a: 0.02, HEAD_W, "accent", rot, 18, 8)


def tail(b, keys, radii, n=16):
    pts, rs = [], []
    ks = [(i, *k) for i, k in enumerate(keys)]
    rk = [(i, r) for i, r in enumerate(radii)]
    for t in steps(0, len(keys) - 1, n):
        pts.append(HEAD + Vector(curve(ks, t)))
        rs.append(curve(rk, t)[0])
    b.tube(pts, rs, HEAD_W, seg=16)


def hair_short_bob(b):
    hair_shell(b, reach_curve((0, 67), (40, 71), (56, 104), (70, 128), (110, 134), (180, 134)))


def hair_long_straight(b):
    hair_shell(b, reach_curve((0, 67), (40, 71), (56, 104), (72, 128), (100, 140), (118, 184), (180, 192)), rows=28)


def hair_twin_tails(b):
    hair_shell(b, TIED)
    for _side, sx in SIDES:
        tie(b, HEAD + Vector((sx * 0.41, 0.08, 0.13)), 0.035, (sx, 0.1, 0.25))
        tail(b, [(sx * 0.38, 0.08, 0.12), (sx * 0.52, 0.09, 0.12), (sx * 0.60, 0.10, -0.08),
                 (sx * 0.58, 0.10, -0.30), (sx * 0.52, 0.08, -0.46)], [0.035, 0.07, 0.10, 0.075, 0.008])


def hair_ponytail(b):
    hair_shell(b, TIED)
    tie(b, HEAD + Vector((0, 0.385, 0.16)), 0.04, (0, 1, 0.35))
    tail(b, [(0, 0.35, 0.15), (0, 0.50, 0.17), (0, 0.61, 0.0), (0, 0.60, -0.25), (0, 0.50, -0.48)],
         [0.04, 0.08, 0.11, 0.085, 0.008])


def spike(b, th, a, length, r):
    base = head_dir_point(DEG(th), DEG(a), 0.0)
    n = (base - HEAD).normalized()
    lean = (n + Vector((0, 0.25, 0.30))).normalized()
    b.tube([base, base + n * length * 0.45, base + n * length * 0.6 + lean * length * 0.4], [r, r * 0.72, 0.004],
           HEAD_W, seg=10)


def hair_spiky_short(b):
    hair_shell(b, SHORT)
    for a in (110, 145, 180, 215, 250):
        spike(b, 88, a, 0.15, 0.085)


def hair_spiky_short_top(b):
    for th, ring in ((12, (0, 180)), (36, (20, 80, 140, 200, 260, 320)), (62, (90, 125, 160, 200, 235, 270))):
        for a in ring:
            spike(b, th, a, 0.19, 0.095)


def hair_bun(b):
    hair_shell(b, TIED)


def hair_bun_top(b):
    b.ball(HEAD + Vector((0, 0.09, 0.47)), (0.145, 0.145, 0.125), HEAD_W, seg=20, rows=12)
    tie(b, HEAD + Vector((0, 0.075, 0.385)), 0.085, (0, 0.2, 1))


# ───────────────────────── 의상 ─────────────────────────

def top_tshirt(b):
    torso(b, 0.45, 0.80, lambda z: 0.020 + 0.012 * smooth(0.55, 0.45, z),
          lambda z: "accent" if 0.60 <= z < 0.655 else "primary", rows=24)
    for side, sx in SIDES:
        arm(b, side, sx, 0.0, 0.46, lambda t: 0.018 + 0.012 * t)


def top_hoodie(b):
    torso(b, 0.43, 0.80, lambda z: 0.036 - 0.010 * smooth(0.47, 0.44, z), rows=24)
    for side, sx in SIDES:
        arm(b, side, sx, 0.0, 0.97, lambda t: 0.026 + 0.008 * math.sin(math.pi * t) - 0.006 * smooth(0.86, 0.9, t))
        b.tube([torso_point(z, sx * 0.30, 0.042) for z in (0.75, 0.71, 0.66)], [0.007, 0.007, 0.010],
               torso_w, "accent", 8)
    # 목 뒤로 넘긴 모자
    b.torus((0, 0.012, 0.785), lambda a: (0.135 * math.cos(a), 0.118 * math.sin(a), 0.015 * math.sin(a)),
            lambda a: 0.036 + 0.026 * max(0.0, math.sin(a)), {"chest": 1.0})
    # 앞주머니
    zs, cols = steps(0.48, 0.585, 6), steps(-1, 1, 12)
    b.loft([[(torso_point(z, u * (0.62 - 0.22 * i / 6), 0.036 + 0.012 * (1 - u**8) * math.sin(math.pi * (0.1 + 0.8 * i / 6)) ** 0.3),
              torso_w((0, 0, z))) for u in cols] for i, z in enumerate(zs)], "accent", closed=False)


def top_jacket(b):
    torso(b, 0.44, 0.80, lambda z: 0.030 + 0.010 * smooth(0.52, 0.44, z), rows=24)
    for side, sx in SIDES:
        arm(b, side, sx, 0.0, 0.97, lambda t: 0.024 + 0.010 * smooth(0.6, 1, t))
        # 옷깃
        b.tube([torso_point(z, sx * a, o) for z, a, o in
                ((0.70, 0.36, 0.036), (0.745, 0.55, 0.040), (0.785, 0.95, 0.044), (0.80, 1.9, 0.046), (0.80, 3.14, 0.046))],
               [0.010, 0.022, 0.024, 0.024, 0.024], {"chest": 1.0}, seg=10)
        for z in (0.50, 0.56, 0.62):
            p = torso_point(z, sx * 0.40, 0.034)
            b.ball(p, (0.011, 0.011, 0.011), torso_w(p), "dark", 10, 6)
    # 앞이 열려 보이는 안쪽 셔츠
    zs = steps(0.445, 0.795, 20)
    b.loft([[(torso_point(z, u * (0.10 + 0.26 * smooth(0.5, 0.78, z)), 0.034 + 0.010 * smooth(0.52, 0.44, z)),
              torso_w((0, 0, z))) for u in steps(-1, 1, 8)] for z in zs], "accent", closed=False)


def pants(end, flare):
    def build(b):
        torso(b, 0.35, 0.50, 0.012, rows=10, close_bottom=True)
        for side, sx in SIDES:
            leg(b, side, sx, 0.0, end, lambda t: 0.013 + flare * smooth(0.1, end, t))
    return build


def shoe(b, sx, side, height):
    w = {f"foot_{side}": 1.0}
    b.ball((sx * HIP.x, -0.028, 0.052), (0.078, 0.118, height), w, "primary", 20, 12, floor=0.012)
    b.box((sx * HIP.x, -0.028, 0.017), (0.082, 0.123, 0.017), w, "accent", 0.7)


def shoes_sneakers(b):
    for side, sx in SIDES:
        shoe(b, sx, side, 0.068)
        for y in (-0.075, -0.055):
            b.tube([(sx * HIP.x + u * 0.034, y - 0.004, 0.052 + 0.068 * math.sqrt(1 - ((y + 0.028) / 0.118) ** 2 - (u * 0.034 / 0.078) ** 2) + 0.002)
                    for u in steps(-1, 1, 6)], 0.006, {f"foot_{side}": 1.0}, "accent", 8)


def shoes_boots(b):
    for side, sx in SIDES:
        shoe(b, sx, side, 0.075)
        leg(b, side, sx, 0.55, 1.05, 0.032, rows=8)
        leg(b, side, sx, 0.53, 0.62, 0.038, "accent", rows=3)


# ───────────────────────── 모자, 액세서리, 소품 ─────────────────────────

def lathe(b, base, profile, mat, w=HEAD_W, seg=36, tilt=0.0, end=None, squash=0.94, flip=False):
    """profile: [(반지름, 높이, 뒤로 밀림)]."""
    rot = Matrix.Rotation(tilt, 3, "X")
    rings = [[(base + rot @ Vector((r * math.cos(a), r * squash * math.sin(a) + back, z)), w)
              for a in (2 * math.pi * j / seg for j in range(seg))] for r, z, back in profile]
    b.loft(rings, mat, end=(base + rot @ Vector(end), w) if end else None, flip=flip)


def headwear_wizard_hat(b):
    base = HEAD + Vector((0, 0.03, 0.155))
    tilt = DEG(-9)
    cone = [(0.415, 0.0, 0), (0.408, 0.045, 0), (0.395, 0.09, 0), (0.34, 0.18, 0.005), (0.26, 0.30, 0.02),
            (0.175, 0.42, 0.05), (0.10, 0.52, 0.10), (0.045, 0.58, 0.16)]
    lathe(b, base, cone, lambda i: "accent" if i < 2 else "primary", tilt=tilt, end=(0, 0.21, 0.585))
    brim = [(0.40, 0.012, 0), (0.50, 0.004, 0), (0.60, -0.022, 0), (0.625, -0.032, 0), (0.60, -0.040, 0),
            (0.50, -0.016, 0), (0.40, -0.008, 0)]
    lathe(b, base, brim, "primary", tilt=tilt, flip=True)


def headwear_cap(b):
    rows, seg, off = 12, 36, 0.058
    rings = [[(head_dir_point(DEG(72) * i / rows, 2 * math.pi * j / seg, off), HEAD_W) for j in range(seg)]
             for i in range(1, rows + 1)]
    rings.append([(head_dir_point(DEG(72), 2 * math.pi * j / seg, 0.02), HEAD_W) for j in range(seg)])
    b.loft(rings, start=(head_dir_point(0, 0, off), HEAD_W), flip=True)
    b.ball(head_dir_point(0, 0, off), (0.024, 0.024, 0.014), HEAD_W, "accent", 12, 6)
    # 챙
    top, bottom = [], []
    for u in steps(-1, 1, 20):
        a = u * DEG(62)
        inner = head_dir_point(DEG(71), a, off - 0.012)
        reach = 0.23 * (1 - abs(u) ** 2.6)
        row = [inner + Vector((0.35 * reach * math.sin(a), -reach, -0.22 * reach)) * k
               for k in steps(0, 1, 6)]
        top.append([(p + Vector((0, 0, 0.008)), HEAD_W) for p in row])
        bottom.append([(p - Vector((0, 0, 0.008)), HEAD_W) for p in row])
    b.loft([t + s[::-1] for t, s in zip(top, bottom)], "accent")


def headwear_cat_ears(b):
    b.tube([head_dir_point(DEG(abs(d)), DEG(90 if d > 0 else -90), 0.044) for d in steps(-84, 84, 28)], 0.014, HEAD_W)
    for _side, sx in SIDES:
        c = head_dir_point(DEG(34), DEG(90 * sx), 0.02)
        rot = Matrix.Rotation(sx * DEG(24), 3, "Y")
        for mat, k, y in (("primary", 1.0, 0.0), ("accent", 0.66, -0.028)):
            rings = [[(c + rot @ Vector((0.105 * k * (1 - f) ** 0.8 * math.cos(a), y + 0.05 * k * (1 - f) ** 0.8 * math.sin(a),
                                         0.012 + 0.21 * k * f)), HEAD_W)
                      for a in (2 * math.pi * j / 20 for j in range(20))] for f in steps(0, 0.94, 8)]
            b.loft(rings, mat, end=(c + rot @ Vector((0, y, 0.012 + 0.21 * k)), HEAD_W))


def accessory_glasses(b):
    r = 0.098
    for _side, sx in SIDES:
        b.tube([face_point(sx * EYE_X + r * math.cos(a), EYE_Z + r * math.sin(a), 0.026) for a in steps(0, 2 * math.pi, 32)],
               0.0085, HEAD_W, seg=8, cap=False)
        b.tube([face_point(sx * (EYE_X + r), EYE_Z + 0.02, 0.026), HEAD + Vector((sx * 0.415, -0.13, 0.0)),
                HEAD + Vector((sx * 0.43, 0.0, 0.0))], 0.008, HEAD_W, seg=8)
    b.tube([face_point(x, EYE_Z + 0.015, 0.03) for x in steps(-(EYE_X - r), EYE_X - r, 6)], 0.008, HEAD_W, seg=8)


def accessory_scarf(b):
    w = {"chest": 1.0}
    b.torus((0, 0, 0.785), lambda a: (0.150 * math.cos(a), 0.132 * math.sin(a), 0.008 * math.sin(2 * a)),
            lambda a: 0.047 + 0.005 * math.sin(3 * a), w)
    # 앞으로 늘어진 끝자락
    rings = []
    for i, z in enumerate(steps(0.785, 0.555, 12)):
        c = torso_point(max(z, 0.5), 0.42, 0.066 if z > 0.6 else 0.060)
        rings.append([(c + Vector((0.044 * math.cos(a), 0.017 * math.sin(a), 0)), torso_w(c))
                      for a in (2 * math.pi * j / 14 for j in range(14))])
    c = torso_point(0.55, 0.42, 0.060)
    b.loft(rings, lambda i: "accent" if i >= 9 else "primary", end=(c, torso_w(c)), flip=True)


def accessory_backpack(b):
    w = {"chest": 0.7, "spine": 0.3}
    b.box((0, 0.225, 0.62), (0.135, 0.075, 0.150), w)
    b.box((0, 0.300, 0.565), (0.095, 0.030, 0.070), w, "accent")
    for _side, sx in SIDES:
        pts = [torso_point(z, sx * a, o) for z, a, o in
               ((0.70, 2.5, 0.055), (0.775, 2.0, 0.060), (0.79, 1.1, 0.062), (0.74, 0.72, 0.052), (0.66, 0.72, 0.050),
                (0.58, 0.95, 0.050), (0.53, 1.5, 0.050), (0.52, 2.3, 0.050))]
        ks = [(i, *p) for i, p in enumerate(pts)]
        b.tube([curve(ks, t) for t in steps(0, len(pts) - 1, 28)], 0.015, torso_w, "accent", 8)


def held(build):
    """오른손 소품. 동작에서 팔이 IDLE_ARM 만큼 내려갔을 때 똑바로 서도록 미리 돌려 둔다."""
    def wrapped(b):
        tmp = Builder()
        build(tmp)
        rot, c = Matrix.Rotation(DEG(IDLE_ARM), 3, "Y"), hand_center(-1)
        tmp.verts = [c + rot @ v for v in tmp.verts]
        base = len(b.verts)
        b.verts += tmp.verts
        b.weights += tmp.weights
        b.faces += [tuple(i + base for i in f) for f in tmp.faces]
        b.mats += tmp.mats
    return wrapped


HAND = {"hand_R": 1.0}


@held
def prop_staff(b):
    rot = Matrix.Rotation(DEG(-20), 3, "Y")   # 큰 머리와 모자챙을 피해 바깥으로 기울인다

    def r(x, z):
        return rot @ Vector((x, 0, z))

    b.tube([r(0, z) for z in steps(-0.27, 0.46, 10)], [0.017 + 0.004 * math.sin(i * 2.1) for i in range(11)], HAND, seg=10)
    b.tube([r(-0.075 * math.sin(a), 0.54 - 0.085 * math.cos(a)) for a in steps(0, DEG(285), 18)],
           [0.021 - 0.012 * i / 18 for i in range(19)], HAND, seg=10)
    b.ball(r(0, 0.545), (0.043, 0.043, 0.043), HAND, "accent", 16, 10)


@held
def prop_sword(b):
    rot = Matrix.Rotation(DEG(62), 3, "X")   # 칼끝이 앞쪽 위를 향한다

    def r(x, y, z):
        return rot @ Vector((x, y, z))

    b.tube([r(0, 0, z) for z in (-0.085, 0.0, 0.075)], 0.017, HAND, "accent", 10)
    b.ball(r(0, 0, -0.095), (0.026, 0.026, 0.026), HAND, "accent", 12, 8)
    b.tube([r(0, y, 0.08) for y in steps(-0.075, 0.075, 6)], 0.017, HAND, "accent", 10)
    rings = [[(r(0.010 * math.cos(a), 0.036 * k * math.sin(a), z), HAND) for a in (2 * math.pi * j / 12 for j in range(12))]
             for z, k in ((0.08, 1), (0.25, 1), (0.42, 1), (0.47, 0.75), (0.50, 0.4))]
    b.loft(rings, end=(r(0, 0, 0.52), HAND))


# ───────────────────────── 부품 등록 ─────────────────────────
# 이름 규칙: <슬롯>__<부품>. 뒤에 __top 이 붙은 메시는 정수리를 덮는 모자를 쓰면 숨긴다.

PARTS = {
    "body": body,
    "face__brows": brows,
    "face__blush": blush,
    "hair__short_bob": hair_short_bob,
    "hair__long_straight": hair_long_straight,
    "hair__twin_tails": hair_twin_tails,
    "hair__ponytail": hair_ponytail,
    "hair__spiky_short": hair_spiky_short,
    "hair__spiky_short__top": hair_spiky_short_top,
    "hair__bun": hair_bun,
    "hair__bun__top": hair_bun_top,
    "top__tshirt": top_tshirt,
    "top__hoodie": top_hoodie,
    "top__jacket": top_jacket,
    "bottom__pants": pants(0.93, 0.010),
    "bottom__shorts": pants(0.42, 0.022),
    "shoes__sneakers": shoes_sneakers,
    "shoes__boots": shoes_boots,
    "headwear__wizard_hat": headwear_wizard_hat,
    "headwear__cap": headwear_cap,
    "headwear__cat_ears": headwear_cat_ears,
    "accessory__glasses": accessory_glasses,
    "accessory__scarf": accessory_scarf,
    "accessory__backpack": accessory_backpack,
    "prop__staff": prop_staff,
    "prop__sword": prop_sword,
}
for _style in CATALOG["face"]["eyes"]["items"]:
    PARTS[f"eyes__{_style}"] = eyes(_style)
for _style in CATALOG["face"]["mouth"]["items"]:
    PARTS[f"mouth__{_style}"] = mouth(_style)

EYE_KEYS = {"big": {"size": 1.35}, "small": {"size": 0.65}, "blink": {"blink": 0.06}}

COLORS = {
    "skin": "#F6CFB2", "primary": "#8A8F9C", "accent": "#E8E4DA", "eye": "#3B6FB5", "dark": "#2B2326",
    "white": "#FFFFFF", "mouth": "#8C2F39", "tongue": "#E8808A", "blush": "#F2A79B",
}


def check_catalog(anims):
    want = {f"{slot}__{item}" for slot, s in CATALOG["slots"].items() for item in s["items"]}
    have = {n for n in PARTS if n.split("__")[0] in CATALOG["slots"] and not n.endswith("__top")}
    if want != have:
        sys.exit(f"catalog.json 과 부품이 다릅니다. 메시 없음: {sorted(want - have)}, 카탈로그 없음: {sorted(have - want)}")
    if set(CATALOG["animations"]["items"]) != set(anims):
        sys.exit("catalog.json 의 animations 와 ANIMS 가 다릅니다.")


# ───────────────────────── Blender 오브젝트 ─────────────────────────

def make_materials():
    mats = {}
    for name, hexa in COLORS.items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        rgb = [int(hexa[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
        bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Base Color"].default_value = (*lin, 1)
        bsdf.inputs["Roughness"].default_value = 0.35 if name in ("eye", "dark", "white") else 0.75
        m.use_backface_culling = False
        mats[name] = m
    return mats


def make_mesh(name, fn, mats, rig):
    b = Builder()
    fn(b)
    me = bpy.data.meshes.new(name)
    me.from_pydata(b.verts, [], b.faces)
    used = list(dict.fromkeys(b.mats))
    for m in used:
        me.materials.append(mats[m])
    me.polygons.foreach_set("material_index", [used.index(m) for m in b.mats])
    me.polygons.foreach_set("use_smooth", [True] * len(b.faces))
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    groups = {}
    for i, w in enumerate(b.weights):
        for bone, v in w.items():
            if v > 1e-4:
                groups.setdefault(bone, ob.vertex_groups.get(bone) or ob.vertex_groups.new(name=bone)).add([i], v, "REPLACE")
    ob.parent = rig
    ob.modifiers.new("Armature", "ARMATURE").object = rig
    return ob


def make_rig():
    data = bpy.data.armatures.new("rig")
    rig = bpy.data.objects.new("rig", data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    def bone(name, head, tail_, parent=None):
        e = data.edit_bones.new(name)
        e.head, e.tail = head, tail_
        e.parent = data.edit_bones[parent] if parent else None

    bone("root", (0, 0, 0), (0, 0.2, 0))
    bone("hips", (0, 0, 0.42), (0, 0, 0.51), "root")
    bone("spine", (0, 0, 0.51), (0, 0, 0.65), "hips")
    bone("chest", (0, 0, 0.65), (0, 0, 0.80), "spine")
    bone("head", (0, 0, 0.82), (0, 0, 1.54), "chest")
    for side, sx in SIDES:
        s, d = shoulder(sx), arm_dir(sx)
        elbow, wrist = s + d * UPPER, s + d * (UPPER + FORE)
        bone(f"upperarm_{side}", s, elbow, "chest")
        bone(f"forearm_{side}", elbow, wrist, f"upperarm_{side}")
        bone(f"hand_{side}", wrist, wrist + d * 0.08, f"forearm_{side}")
        x, knee = sx * HIP.x, (HIP.z + ANKLE_Z) / 2
        bone(f"thigh_{side}", (x, 0, HIP.z), (x, 0, knee), "hips")
        bone(f"shin_{side}", (x, 0, knee), (x, 0, ANKLE_Z), f"thigh_{side}")
        bone(f"foot_{side}", (x, 0, ANKLE_Z), (x, -0.10, 0.02), f"shin_{side}")
    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


# ───────────────────────── 동작 ─────────────────────────
# 각 함수는 진행률 p(0~1)에서의 자세를 돌려준다. {뼈: (x도, y도, z도)} + "_move": 골반 이동.
# 회전은 뼈의 자체 축이 아니라 캐릭터 기준 축이다. X+ 는 팔다리를 뒤로 보낸다.

def wave_of(p, k=1, phase=0.0):
    return math.sin(2 * math.pi * (p * k + phase))


def arms_down(pose, extra_l=0.0, extra_r=0.0, swing=0.0):
    pose["upperarm_L"] = (swing, IDLE_ARM + extra_l, 0)
    pose["upperarm_R"] = (-swing, -IDLE_ARM - extra_r, 0)


def anim_idle(p):
    s = wave_of(p)
    pose = {"spine": (0.8 * s, 0, 0), "chest": (1.0 * s, 0, 0), "head": (-1.2 * s, 1.6 * wave_of(p, 1, 0.2), 0),
            "_move": (0, 0, 0)}
    arms_down(pose, -1.8 * s, -1.8 * s)
    return pose


def anim_walk(p):
    s = wave_of(p)
    pose = {"hips": (0, 2.5 * s, 5 * s), "chest": (0, -2 * s, -9 * s), "head": (0, 0, 4 * s),
            "_move": (0, 0, -0.008 + 0.012 * abs(wave_of(p, 1, 0.25)))}
    arms_down(pose, swing=30 * s)
    pose["forearm_L"] = (-14 + 8 * s, 0, 0)
    pose["forearm_R"] = (-14 - 8 * s, 0, 0)
    for side, ph in (("L", 0.0), ("R", 0.5)):
        swing = -30 * wave_of(p, 1, ph)
        knee = 8 + 40 * max(0.0, wave_of(p, 1, ph + 0.25)) ** 1.5   # 뒤에서 앞으로 나올 때 접는다
        pose[f"thigh_{side}"] = (swing - knee * 0.25, 0, 0)
        pose[f"shin_{side}"] = (knee, 0, 0)
        pose[f"foot_{side}"] = (-(swing + knee * 0.75) * 0.6, 0, 0)
    return pose


def anim_wave(p):
    s = wave_of(p, 3)
    pose = {"spine": (0, 2, 0), "chest": (0, 3, 0), "head": (0, 6 + 1.5 * wave_of(p), 0),
            "_move": (0, 0, 0.004 * wave_of(p, 3, 0.25))}
    arms_down(pose)
    # 머리가 커서 팔을 위로 들면 겹친다. 옆으로 벌리고 팔꿈치 아래만 흔든다
    pose["upperarm_L"] = (0, -44, -22)
    pose["forearm_L"] = (0, -30 + 20 * s, 0)
    pose["hand_L"] = (0, 8 * wave_of(p, 3, -0.1), 0)
    return pose


ANIMS = {"idle": (anim_idle, 75), "walk": (anim_walk, 28), "wave": (anim_wave, 66)}


def make_animations(rig):
    bones = rig.pose.bones
    for pb in bones:
        pb.rotation_mode = "QUATERNION"
    rig.animation_data_create()
    for name, (fn, frames) in ANIMS.items():
        act = bpy.data.actions.new(name)
        rig.animation_data.action = act
        for f in range(0, frames + 1, 1 if frames < 40 else 3):
            pose = fn(f / frames)
            for pb in bones:
                rest = pb.bone.matrix_local.to_quaternion()
                x, y, z = (math.radians(v) for v in pose.get(pb.name, (0, 0, 0)))
                q = (Quaternion((0, 0, 1), z) @ Quaternion((1, 0, 0), x) @ Quaternion((0, 1, 0), y))
                pb.rotation_quaternion = rest.inverted() @ q @ rest
                pb.keyframe_insert("rotation_quaternion", frame=f)
                if pb.name == "hips":
                    pb.location = rest.inverted() @ Vector(pose["_move"])
                    pb.keyframe_insert("location", frame=f)
        slot = rig.animation_data.action_slot
        rig.animation_data.action = None
        track = rig.animation_data.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, 0, act)
        if strip.action_slot is None:
            strip.action_slot = slot
        track.mute = True
    for pb in bones:
        pb.matrix_basis.identity()


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    check_catalog(ANIMS)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = FPS
    mats, rig = make_materials(), make_rig()
    tris = 0
    for name, fn in PARTS.items():
        ob = make_mesh(name, fn, mats, rig)
        tris += sum(len(p.vertices) - 2 for p in ob.data.polygons)
        if name.startswith("eyes__"):
            ob.shape_key_add(name="Basis")
            for key, kw in EYE_KEYS.items():
                alt = Builder()
                eyes(name.split("__")[1], **kw)(alt)
                kb = ob.shape_key_add(name=key)
                kb.value = 0
                for i, v in enumerate(alt.verts):
                    kb.data[i].co = v
    make_animations(rig)

    if "--blend" in argv:
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(argv[argv.index("--blend") + 1]).resolve()))
    out = ROOT / "assets" / "character.glb"
    out.parent.mkdir(exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(out), export_format="GLB", export_animation_mode="NLA_TRACKS",
        export_morph_normal=False, export_texcoords=False, export_optimize_animation_size=True,
    )
    print(f"완료: {out} ({out.stat().st_size / 1024:.0f} KB, 메시 {len(PARTS)}개, 삼각형 {tris}개)")


main()
