#!/usr/bin/env python3
"""Tripo AI 로 만든 .glb 에 「AI 로 만들었음」 표시를 다시 넣는다.

Tripo 약관 3.2 조는 결과물이 AI 로 만들어졌다는 표시·메타데이터를 지우거나 바꾸지 말라고 한다.
Tripo 가 준 원본에는 asset.generator = "https://tripo3d.ai" 가 있지만, Blender 로 다시 저장하면
"Khronos glTF Blender I/O …" 로 덮인다. 그래서 다듬은 뒤 이 스크립트로 표시를 되살린다.

- asset.generator 앞에 "Tripo AI (https://tripo3d.ai)" 를 붙인다(Blender 표시는 뒤에 남긴다).
- asset.copyright 와 asset.extras.aiGenerated 를 적는다.
- JSON 덩어리만 바꾸고 BIN 덩어리(모양·뼈대·그림)는 바이트 그대로 둔다. 여러 번 돌려도 같다.

쓰는 법: python3 tools/mark_tripo_glb.py <파일.glb> [...]
"""
import json
import struct
import sys

TRIPO = "Tripo AI (https://tripo3d.ai)"
COPYRIGHT = "Generated with Tripo AI (https://tripo3d.ai), then rigged and edited by the Go Dambi author. See ASSETS-LICENSE.md."
EXTRAS = {"aiGenerated": True, "aiTool": "Tripo AI", "aiToolUrl": "https://tripo3d.ai"}


def mark(path):
    data = open(path, "rb").read()
    magic, version, _length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise SystemExit(f"{path}: glTF 2.0 바이너리가 아니에요")
    json_len, json_type = struct.unpack_from("<I4s", data, 12)
    if json_type != b"JSON":
        raise SystemExit(f"{path}: 첫 덩어리가 JSON 이 아니에요")
    doc = json.loads(data[20 : 20 + json_len])
    rest = data[20 + json_len :]  # BIN 덩어리(머리 포함) 그대로

    asset = doc.setdefault("asset", {"version": "2.0"})
    gen = asset.get("generator", "")
    if not gen.startswith(TRIPO):
        asset["generator"] = f"{TRIPO}; {gen}" if gen else TRIPO
    asset["copyright"] = COPYRIGHT
    asset["extras"] = {**asset.get("extras", {}), **EXTRAS}

    body = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    body += b" " * ((4 - len(body) % 4) % 4)
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body) + len(rest))
    out += struct.pack("<I4s", len(body), b"JSON") + body + rest
    open(path, "wb").write(out)
    print(f"{path}: {asset['generator']}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    for p in sys.argv[1:]:
        mark(p)
