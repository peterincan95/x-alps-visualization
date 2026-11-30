# Build guide: 3D GPS-trace playback over terrain

Instructions for Claude on building an app like this one (glowing GPS trails
over a DEM, with a timeline you can scrub) in a new project. The reference
implementation is this repo; file paths below point into it. Copy its
patterns; don't re-derive them.

## 0. How to work with this user

- **Outline first.** For a new project, inspect the data, then send options,
  a plan and questions. Write no code until the user replies.
- **No copywriting.** All UI text goes in one `strings.js` as Lorem ipsum
  placeholders of realistic length, until the user supplies text or asks you to
  write it. Text the user gives you verbatim, such as a data credit, is fine.
- **Mockups and inspo images show layout and mood, not specs.** Match the
  intent and keep to web best practice.
- **Tuning is the user's job.** Expose look settings in a dev-only panel with
  **Copy settings**. The user tunes, pastes the values back, and you write them
  into `config.js`. Don't keep guessing at aesthetic values.
- Commit, push and open PRs only when asked. Once the repo exists, follow its
  `CLAUDE.md` release flow.

## 1. Inspect the data before proposing anything

Check, and report in the outline:

- **Tracks CSV:** columns, number of athletes or objects, time step (rows here
  were 1 s apart), total duration, gaps, and whether timestamps and names exist.
  A raw export often has more than a "clean" one; ask for it.
- **CRS:** projected metres (UTM etc.) or lat/lon. Projected is easiest:
  subtract the extent centre and you have local metres.
- **DEM:** read the size, dtype and GeoTIFF tags with Pillow. **It may have no
  georeference and no real heights** (16-bit stretched to 0–65535). Then you
  need:
  - **Extent:** ask the user for the corner coordinates plus width and height.
    Check that width / columns gives a round pixel size (0.5 m here).
  - **Heights:** if the CSV has a terrain-height column, fit
    `metres = a * raw + b` with `np.polyfit` on the DEM values at the GPS
    points. Report the residual (about 5 m here). If there's no such column,
    ask for min and max elevation.
- **Altitude below ground:** GPS altitude can sit under the terrain (by up to
  300 m here). Smooth it lightly and clamp it to ground + 1.5 m.

## 2. Stack and layout

Vite + three.js, plain JS, no framework. `public/data/` holds the generated
assets; `scripts/prep_data.py` (numpy + Pillow) builds them from `data/`.

```
src/config.js    every tunable value (look, lighting, camera, DOF, blur, playback)
src/strings.js   COPY (shipped UI text) + PANEL_COPY (dev panel only)
src/terrain.js   heightmap mesh, normal map + AO map, heightAt(), raycast()
src/trails.js    instanced trail shader + depth-only twin (DEPTH_LAYER)
src/heads.js     one glowing point per track at the interpolated current position
src/camera.js    map-style OrbitControls rig, tilt driven by zoom
src/fx.js        depth prepass -> bokeh DOF -> camera motion blur
src/timeline.js  play/pause, scrubber, speed, keyboard
src/panel.js     dev-only tuning panel with Copy settings
src/main.js      wiring + loop; panel and window.__viz only under import.meta.env.DEV
```

Composer order: `RenderPass → DepthPrepass → Bokeh → MotionBlur →
UnrealBloom → OutputPass`. Use ACES tone mapping and exponential fog toward
the background colour.

## 3. Data prep (`scripts/prep_data.py`)

World space: origin at the DEM centre, +x east, +y up (absolute metres),
−z north.

- **Terrain mesh:** downsample the DEM about 8× with `Image.resize(BOX)` on a
  mode-`F` image, which keeps the exact extent. Save it as raw `uint16`, with
  the scale and offset in `meta.json`. In JS, build the mesh from every Nth
  sample (`terrainMeshStep`).
- **Normal map:** compute from the about 4× downsample (2 m) with
  `np.gradient`, as **object-space** normals `(-dh/dx, 1, -dh/dz)`. Save as
  WebP at quality 90 (16 MB as PNG, 3 MB as WebP). Use
  `normalMapType: ObjectSpaceNormalMap` with the mesh built directly in XZ (no
  rotation).
- **Sky-view AO map:** this is the biggest lighting win. For 16 azimuths, march
  geometric steps out to 400 m and track the highest horizon slope. Visible sky
  per direction is `1 - sin(atan(maxSlope))`; average the directions. Do it
  with numpy array shifts on an edge-padded array (about 1 min at 2 m). Use it
  as `aoMap`: it only darkens the hemisphere (sky) light.
- **Traces:** Float32 `[x, y, z, t]`, grouped by track and sorted by `t`. In
  `meta.json` give each track's `start`, `count`, `tStart`, `tEnd`, name and
  nationality, plus `startTime` and `duration`.
- **Encoding:** write with `encoding="utf-8"` explicitly. On Windows the
  default is cp1252, which garbles names, and garbles `·` and `—` in edit
  scripts.

## 4. Rendering recipes

### Trails (`src/trails.js`)

- **One instanced draw call** for all tracks: a unit quad, with instance
  attributes read from **one interleaved buffer** at different offsets.
  - Pad the array with one point at each end. Offsets: prev = 0, start = 4,
    end = 8, next = 12, stride 4. `instanceCount = N - 1`.
  - Pad times are `1e9` at the front and `-1` at the back, so the padding never
    reads as part of the same track.
- **Time is a uniform; scrubbing never rebuilds geometry.** In the vertex
  shader:
  - collapse a segment if `tEnd <= tStart` (track boundary) or
    `tStart > uTime` (not reached yet);
  - clip the segment that contains "now" with `mix()`, so the head moves
    smoothly;
  - skip a segment if either end is behind the camera.
- **Width is in screen space** (px times the pixel ratio, from `uResolution`).
- **Mitered joins, never overlapping end caps.** Under additive blending,
  overlapping caps draw as bright beads at every GPS point.
  - Miter normal: perpendicular to `normalize(dirIn + dirOut)`.
  - Length: `1 / max(dot(miterN, segN), 0.5)`, to cap spikes at sharp turns.
  - Only join neighbours with ascending time; if `dot(a+b, a+b)` is about 0
    (a hairpin), fall back to a square end.
- **Fragment colour:**
  - `age = uTime - vT`
  - head glow: `head = exp(-age / headLength)`
  - tail: `tail = mix(floor, 1, exp(-age / fadeTime))`
  - colour: `mix(color, headColor, head) * (tail + head * trailHeadIntensity)`
  - soft edges from a `vSide` varying
- **Blending:** additive, `depthWrite: false`. For fog with additive
  blending, multiply the colour by `1 - fogFactor`; don't mix toward the fog
  colour.
- **Depth twin:** a second mesh with the same geometry and uniforms, writing
  `packDepthToRGBA(gl_FragCoord.z)`. Discard where `abs(vSide) > 0.6`. Put it
  on `DEPTH_LAYER` and add it to the same parent group, **not as a child** of
  the trail mesh: the depth pass hides the trail mesh, and hiding a parent
  hides its children.

### Brightness and bloom

- **Stacking:** many tracks share the same paths, so additive glow piles up.
  Keep trail head intensity low (about 0.5) and give the head points their own
  intensity (about 1.0).
- **Bloom:** threshold about 0.9 so only heads bloom; strength about 0.1–0.35.
  The first defaults were far too strong twice; start low.

### Lighting

- **Sky light does most of the work:** a hemisphere light at about 2.25
  (`#c4d3e0` over `#2a3036`), darkened by the AO map, plus a weak high key
  light at about 0.75. A strong low sun looks harsh.
- **Terrain:** colour multiplied by a `terrainBrightness` setting, roughness
  0.95.

### Camera (`src/camera.js`)

- **Controls:** OrbitControls with left = pan, right = rotate, wheel = dolly,
  `screenSpacePanning = false`. Touch: one finger pans, two fingers
  dolly-rotate.
- **Tilt follows zoom:** every frame, set `minPolarAngle = maxPolarAngle =
  tiltMax * (1 - smoothstep(tiltFull, tiltStart, distance))`. The user can't
  change tilt; the right-drag only orbits.
- **Target stays on the ground:** ease `target.y` (and the camera by the same
  amount) to `heightAt(target)`, and clamp the target to the DEM extent.
- **Opening view:** centred on the mean of every track's first fix, not on the
  bounding-box centre.
- **Live panel setters:** `setDistance()` and `setAzimuth()`, so the start
  zoom and heading sliders preview live.
- **`terrain.raycast()`:** march the ray over `heightAt()` with growing steps,
  then bisect. Cheap enough for every frame; never raycast the mesh.

### Post effects (`src/fx.js`)

- **Depth prepass (own Pass, `needsSwap = false`):**
  1. Hide the trails and heads.
  2. Set `scene.overrideMaterial` to a `MeshDepthMaterial` with
     `RGBADepthPacking` and render.
  3. Clear the override, switch the camera layers to `DEPTH_LAYER` and render
     again, depth-tested.
  4. Null `scene.background` during the pass.

  Custom-shader objects can't go through the override material; that's why
  the trails get a depth twin.
- **Only render depth when needed:** skip the prepass unless DOF or motion
  blur is active, so a still, top-down camera pays nothing.
- **DOF:** three's `BokehShader`, but patch the factor line to a **relative**
  circle of confusion: `(focus + viewZ) / max(-viewZ, 1.0)`, with aperture =
  strength × 0.003. three's stock version blurs by metres, which maxes out
  across a tilted landscape and changes with zoom. Guard the patch with an
  `includes()` check that throws if three changes the line.
  - Strength = tilt amount, so there's none top-down and full at max tilt.
- **Autofocus:**
  - Scan the trace points that are already drawn **and younger than
    `fadeTime`**. Faded trail must never take focus; the first version locked
    onto a 40-minute-old point.
  - The point must be within a screen radius of the centre and in front of the
    terrain hit.
  - Score = `d2 + r2max * age / fadeTime`. The penalty must be **additive**; a
    multiplicative one lets an old point at dead centre win forever.
  - Use its view depth (`clip.w`); otherwise fall back to the terrain hit.
  - Ease the focus distance.
  - The scan costs about 0.5 ms for 90k points.
- **Motion blur:**
  - Rebuild world position from depth with `inverse(viewProj)`, reproject it
    with the previous frame's `viewProj`, and take 10 taps along the velocity,
    scaled by strength and capped at a max.
  - Enable it only when the camera moved or turned since the last frame.

### Timeline (`src/timeline.js`)

A bottom bar: play/pause icon button, current clock time (start time +
seconds), a range input with a `--progress` fill, end time, and a speed button
that cycles 1–120×. Space plays and pauses; arrow keys step 10 s. Clamp `dt`
to 0.1 s.

## 5. Dev tuning panel

- **Dev only:** load it with `if (import.meta.env.DEV) { const { createPanel }
  = await import('./panel.js') … }` so production builds drop it.
  - Keep its labels in a separate `PANEL_COPY` export so they're dropped too.
  - Expose `window.__viz` the same way.
- **Sliders:** controls are `{ key, label, min, max, step, apply }` and write
  into `CONFIG[key]`. Code that reads `CONFIG` every frame needs a no-op
  `apply`.
- **Sections and readouts:** `{ section }` entries add headers. Live readouts
  are useful: zoom distance and tilt, focus distance and source, frame time.
- **Copy settings:** puts `  key: value,` lines on the clipboard, with a
  `prompt()` fallback.
- **Declaration order:** declare anything a readout reads (such as `frameMs`)
  **before** creating the panel, or the first refresh hits a temporal dead
  zone error.

## 6. Verifying in the built-in browser

- **Launch config:** add entries to the **workspace** `.claude/launch.json`
  (the parent folder), using `npm --prefix <app> run dev|preview` and a free
  port. A launch.json inside the app folder isn't read.
- **Run it like the user would:** dispatch `WheelEvent`s to zoom, set the
  range input and fire `input` to scrub, and read state through
  `window.__viz`.
- **Throttling:** a background or hidden tab gets no `requestAnimationFrame`.
  If time or focus looks frozen, check `document.hidden` and front the tab
  (then put the user's tab back). Also make sure the test subject is still
  moving: some tracks end early.
- **Old errors:** the console keeps errors from earlier HMR reloads. Compare
  the `?t=` timestamp in a stack trace with the current module URL before
  chasing it.
- **Dev vs production:** when something "only happens live", build, preview
  `dist/`, and compare against dev with the same scripted camera before
  touching code.

## 7. Publishing (same setup as the user's other apps)

1. `vite.config.js` sets `base: './'`. The data path is
   `${import.meta.env.BASE_URL}data/`.
2. `.gitignore` excludes the big or third-party source data (`data/*` except
   the extent file), inspo images, `node_modules/` and `dist/`.
   `.gitattributes` marks `*.bin`, `*.png` and `*.webp` as binary. GitHub
   rejects files over 100 MB.
3. Add a README (what it is, how to run it, controls, how it works, how to
   rebuild the data) and a `CLAUDE.md` with the branch and release rules,
   copied from a sibling app.
4. Copy `.github/workflows/deploy-pages.yml` from a sibling app: build on push
   to `main` and deploy `dist` to GitHub Pages.
5. Create the repo and publish:
   1. `git init -b main`, then commit.
   2. `gh repo create peterincan95/<name> --public --source . --remote origin`.
   3. **Enable Pages before the first push:**
      `gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`.
   4. Push `main`.
   5. Create `dev` from `main` and push it.
   6. `gh repo edit --default-branch dev --homepage <pages url>`.
6. Watch the run with `gh run watch <id> --exit-status`. Then load the live
   site and check: new bundle served, data returns 200, no console errors, no
   panel.
7. Releases: feature branch → PR into `dev` → `dev` → `main` PR (merge
   commit) → deploy → check live → `main` → `dev` sync PR, keeping both
   branches.
8. Offer to add the app to `interactives-gallery` (`site.json` entry plus a
   16:10 WebP screenshot). Ask first; it's a separate public repo.
