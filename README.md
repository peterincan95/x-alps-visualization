# X-Alps Visualization

A 3D playback of the first hour of the 2025 X-Alps hike-and-fly race: 33 athletes'
GPS tracks over a 0.5 m terrain model, drawn as glowing streaks that leave faint
trails. Vite + three.js, no framework.

## Running

```
npm install
npm run dev
```

The dev server shows an **Appearance** panel (top right) for tuning the look,
lighting, camera, depth of field and motion blur. **Copy settings** puts the
current values on the clipboard as lines for `src/config.js`. The panel isn't
included in production builds.

## Controls

- **Scroll / pinch:** zoom. Tilt follows zoom, from top-down when zoomed out to
  `tiltMax` degrees when zoomed in.
- **Left-drag / one finger:** pan.
- **Right-drag / two fingers:** orbit around the centre of the view.
- **Timeline:** play/pause, scrub, playback speed. Space plays/pauses, arrow keys
  step 10 s.

## How it works

- **Trails** (`src/trails.js`) are one instanced draw call. Each segment reads
  its neighbours for mitered joins, and the shader hides future segments, clips
  the one containing "now" and fades by age, so scrubbing only changes a uniform.
- **Terrain** (`src/terrain.js`) is a heightmap mesh with a 2 m object-space
  normal map and a baked sky-view (ambient occlusion) map that darkens the
  hemisphere sky light in valleys and forest.
- **Camera** (`src/camera.js`) is OrbitControls with tilt locked to zoom
  distance and the orbit target kept on the ground.
- **Post effects** (`src/fx.js`): a shared depth prepass (terrain plus
  depth-only copies of the trails) feeds depth of field and camera motion blur.
  DOF strength follows the camera tilt and autofocuses on the trace nearest the
  centre of the view, falling back to the terrain there. Bloom runs last.
- **Settings** are all in `src/config.js`; UI text is in `src/strings.js`.

## Data

`public/data/` is built by `scripts/prep_data.py` (needs numpy and Pillow) from
files in `data/`. Only `BasemapExtent.txt` is in git: the DEM is too big for
GitHub and the GPS tracks are third-party data. To rebuild, put these in `data/`:

- `DEM.tif`: 16-bit heightmap, 9541 × 11491 px at 0.5 m, covering the extent
  in `BasemapExtent.txt` (UTM, lower-left corner plus width and height).
- `X_AlpsPointsRaw.csv`: GPS points with `datetime`, `X`, `Y`, `altitude`,
  `FPLTPILOT`, `Nationality`, `athelteID` and `TerrainMosaic_Clip_Band_1`.

Then run `npm run prep`. The DEM has no real heights stored in it, so the script
fits its values to the CSV's terrain-height column.

Data: Esri, Ubilabs, Naviter, Zooom.
