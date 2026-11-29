"""
Prepare web-ready assets from the raw X-Alps data.

Inputs  (data/):
  DEM.tif              16-bit normalised heightmap, 0.5 m pixels, no georef tags
  BasemapExtent.txt    lower-left corner + width/height of the DEM in metres
  X_AlpsPointsRaw.csv  GPS points with timestamps, names, nationalities, terrain height

Outputs (public/data/):
  terrain.bin          uint16 heightmap, downsampled (row 0 = north)
  terrain_normal.png   object-space normal map at higher resolution
  traces.bin           float32 [x, y, z, t] per point, grouped by athlete, sorted by t
  meta.json            everything the app needs to interpret the above

World space used by the app (metres, origin at the DEM centre):
  +x = east, +y = up (absolute altitude), -z = north
"""

import csv
import json
import re
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "public" / "data"

MESH_DOWNSAMPLE = 8     # 0.5 m -> ~4 m terrain mesh
NORMAL_DOWNSAMPLE = 4   # 0.5 m -> ~2 m normal map
NORMAL_WEBP_QUALITY = 90
ALT_SMOOTH_WINDOW = 5   # seconds, centred moving average on GPS altitude
MIN_AGL = 1.5           # keep traces at least this far above the ground (m)


def read_extent():
    text = (DATA / "BasemapExtent.txt").read_text()
    nums = {}
    for key in ("X", "Y", "Width", "Height"):
        m = re.search(rf"{key}:\s*([\d,\.]+)", text)
        nums[key] = float(m.group(1).replace(",", ""))
    return nums


SKY_DIRECTIONS = 16
SKY_MAX_DIST = 400.0    # m — how far to look for the horizon
SKY_STEPS = 24


def sky_view_factor(h, dx, dz):
    max_off = int(np.ceil(SKY_MAX_DIST / min(dx, dz)))
    hp = np.pad(h, max_off, mode="edge")
    rows, cols = h.shape
    total = np.zeros_like(h)
    dists = np.geomspace(min(dx, dz), SKY_MAX_DIST, SKY_STEPS)
    for k in range(SKY_DIRECTIONS):
        a = 2 * np.pi * k / SKY_DIRECTIONS
        tan_max = np.zeros_like(h)
        seen = set()
        for r in dists:
            dc = int(round(r * np.cos(a) / dx))
            dr = int(round(r * np.sin(a) / dz))
            if (dc, dr) in seen or (dc, dr) == (0, 0):
                continue
            seen.add((dc, dr))
            dist = np.hypot(dc * dx, dr * dz)
            shifted = hp[max_off + dr:max_off + dr + rows, max_off + dc:max_off + dc + cols]
            np.maximum(tan_max, (shifted - h) / dist, out=tan_max)
        # visible sky in this direction: 1 - sin(horizon elevation)
        total += 1 - tan_max / np.sqrt(1 + tan_max * tan_max)
    return total / SKY_DIRECTIONS


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    ext = read_extent()
    x0, y0, W, H = ext["X"], ext["Y"], ext["Width"], ext["Height"]
    cx, cy = x0 + W / 2, y0 + H / 2

    # ---------------- DEM ----------------
    dem_img = Image.open(DATA / "DEM.tif")
    dem = np.array(dem_img).astype(np.float64)
    rows, cols = dem.shape
    px_x, px_y = W / cols, H / rows
    print(f"DEM {cols}x{rows}, pixel {px_x:.3f} x {px_y:.3f} m")

    # Patch nodata (0) pixels with the median so they don't spike the mesh
    dem[dem == 0] = np.median(dem)

    # ---------------- Points ----------------
    with open(DATA / "X_AlpsPointsRaw.csv", encoding="utf-8-sig") as f:
        rows_csv = list(csv.DictReader(f))

    X = np.array([float(r["X"]) for r in rows_csv])
    Y = np.array([float(r["Y"]) for r in rows_csv])
    col_i = np.clip(((X - x0) / px_x).astype(int), 0, cols - 1)
    row_i = np.clip(((y0 + H - Y) / px_y).astype(int), 0, rows - 1)

    # The DEM has no real heights, so fit raw values -> metres using the
    # terrain height column that came with the GPS points.
    terr = np.array([float(r["TerrainMosaic_Clip_Band_1"] or "nan") for r in rows_csv])
    raw_at = dem[row_i, col_i]
    ok = np.isfinite(terr)
    scale, offset = np.polyfit(raw_at[ok], terr[ok], 1)
    resid = terr[ok] - (scale * raw_at[ok] + offset)
    print(f"elevation fit: m = {scale:.6f} * raw + {offset:.3f}  (resid std {resid.std():.2f} m)")
    ground_at = scale * raw_at + offset

    # ---------------- Terrain mesh heightmap ----------------
    demF = Image.fromarray(dem.astype(np.float32), mode="F")
    mw, mh = round(cols / MESH_DOWNSAMPLE), round(rows / MESH_DOWNSAMPLE)
    mesh = np.array(demF.resize((mw, mh), Image.BOX))
    np.clip(np.round(mesh), 0, 65535).astype("<u2").tofile(OUT / "terrain.bin")
    print(f"terrain.bin {mw}x{mh}")

    # ---------------- Object-space normal map ----------------
    nw, nh = round(cols / NORMAL_DOWNSAMPLE), round(rows / NORMAL_DOWNSAMPLE)
    hn = np.array(demF.resize((nw, nh), Image.BOX)).astype(np.float64) * scale + offset
    dx, dz = W / nw, H / nh
    dhdx = np.gradient(hn, dx, axis=1)          # +x = east = +col
    dhdz = np.gradient(hn, dz, axis=0)          # +z = south = +row
    n = np.stack([-dhdx, np.ones_like(hn), -dhdz], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    rgb = np.clip((n * 0.5 + 0.5) * 255 + 0.5, 0, 255).astype(np.uint8)
    # Lossy WebP at high quality: ~6x smaller than PNG, no visible difference in shading
    Image.fromarray(rgb, mode="RGB").save(OUT / "terrain_normal.webp", quality=NORMAL_WEBP_QUALITY, method=6)
    (OUT / "terrain_normal.png").unlink(missing_ok=True)
    print(f"terrain_normal.webp {nw}x{nh}")

    # ---------------- Sky-view factor (ambient occlusion) ----------------
    # Fraction of the sky visible from each cell, from horizon angles in SKY_DIRECTIONS
    # azimuths. Used as the terrain's aoMap so sky light pools in open areas and
    # falls off in valleys, gullies and between trees.
    ao = sky_view_factor(hn.astype(np.float32), dx, dz)
    Image.fromarray(np.clip(ao * 255 + 0.5, 0, 255).astype(np.uint8), mode="L").save(
        OUT / "terrain_ao.png", optimize=True)
    print(f"terrain_ao.png {nw}x{nh} (mean sky view {ao.mean():.2f})")

    # ---------------- Traces ----------------
    times = [datetime.fromisoformat(r["datetime"]) for r in rows_csv]
    t0 = min(times)
    t_sec = np.array([(t - t0).total_seconds() for t in times])
    alt = np.array([float(r["altitude"]) for r in rows_csv])
    ath = np.array([int(r["athelteID"]) for r in rows_csv])

    athletes, chunks, cursor = [], [], 0
    for a in sorted(set(ath)):
        idx = np.where(ath == a)[0]
        idx = idx[np.argsort(t_sec[idx])]
        k = ALT_SMOOTH_WINDOW
        pad = np.pad(alt[idx], (k // 2, k // 2), mode="edge")
        alt_s = np.convolve(pad, np.ones(k) / k, mode="valid")
        y = np.maximum(alt_s, ground_at[idx] + MIN_AGL)
        pts = np.stack([X[idx] - cx, y, -(Y[idx] - cy), t_sec[idx]], axis=1).astype(np.float32)
        chunks.append(pts)
        label = rows_csv[idx[0]]["FPLTPILOT"]           # e.g. "P11 - CHN Bei Yu"
        name = label.split(" - ", 1)[-1]
        name = re.sub(r"^[A-Z]{3}\d?\s+", "", name)
        athletes.append({
            "id": int(a),
            "name": name,
            "bib": label.split(" - ", 1)[0],
            "nationality": rows_csv[idx[0]]["Nationality"],
            "start": cursor,
            "count": len(idx),
            "tStart": float(t_sec[idx[0]]),
            "tEnd": float(t_sec[idx[-1]]),
        })
        cursor += len(idx)

    traces = np.concatenate(chunks)
    traces.astype("<f4").tofile(OUT / "traces.bin")
    print(f"traces.bin {len(traces)} points, {len(athletes)} athletes")

    meta = {
        "extent": {"x": x0, "y": y0, "width": W, "height": H},
        "terrain": {
            "file": "terrain.bin", "cols": mw, "rows": mh,
            "scale": scale, "offset": offset,
            "minElevation": float(mesh.min() * scale + offset),
            "maxElevation": float(mesh.max() * scale + offset),
            "normalMap": "terrain_normal.webp",
            "aoMap": "terrain_ao.png",
        },
        "traces": {"file": "traces.bin", "stride": 4, "count": int(len(traces))},
        "startTime": t0.isoformat(),
        "duration": float(t_sec.max()),
        "athletes": athletes,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    print("meta.json written")


if __name__ == "__main__":
    main()
