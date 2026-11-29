import * as THREE from 'three';
import { CONFIG } from './config.js';

// Builds the terrain mesh in world space (+x east, +y up, -z north, origin at DEM centre).
export async function createTerrain(meta) {
  const { terrain, extent } = meta;
  const buf = await fetch(CONFIG.dataPath + terrain.file).then((r) => r.arrayBuffer());
  const raw = new Uint16Array(buf);

  const step = Math.max(1, CONFIG.terrainMeshStep | 0);
  const cols = Math.floor((terrain.cols - 1) / step) + 1;
  const rows = Math.floor((terrain.rows - 1) / step) + 1;
  const W = extent.width;
  const H = extent.height;

  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  for (let r = 0; r < rows; r++) {
    const sr = Math.min(r * step, terrain.rows - 1);
    const v = sr / (terrain.rows - 1);
    for (let c = 0; c < cols; c++) {
      const sc = Math.min(c * step, terrain.cols - 1);
      const u = sc / (terrain.cols - 1);
      const i = r * cols + c;
      const h = raw[sr * terrain.cols + sc] * terrain.scale + terrain.offset;
      positions[i * 3] = (u - 0.5) * W;
      positions[i * 3 + 1] = h;
      positions[i * 3 + 2] = (v - 0.5) * H;
      uvs[i * 2] = u;
      uvs[i * 2 + 1] = 1 - v; // row 0 = north = top of the image
    }
  }

  const indices = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices[k++] = a; indices[k++] = d; indices[k++] = b;
      indices[k++] = b; indices[k++] = d; indices[k++] = e;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeVertexNormals();
  geom.computeBoundingBox();

  const normalMap = await new THREE.TextureLoader().loadAsync(CONFIG.dataPath + terrain.normalMap);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.anisotropy = 8;

  // Sky-view factor baked by prep_data.py; occludes the sky (hemisphere) light only
  const aoMap = await new THREE.TextureLoader().loadAsync(CONFIG.dataPath + (terrain.aoMap ?? 'terrain_ao.png'));
  aoMap.colorSpace = THREE.NoColorSpace;
  aoMap.anisotropy = 8;

  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(CONFIG.terrainColor).multiplyScalar(CONFIG.terrainBrightness),
    roughness: 0.95,
    metalness: 0,
    normalMap,
    normalMapType: THREE.ObjectSpaceNormalMap,
    aoMap,
    aoMapIntensity: CONFIG.aoIntensity,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.matrixAutoUpdate = false;

  // Bilinear ground height (local, before any vertical exaggeration) at world x/z
  function heightAt(x, z) {
    const fc = (x / W + 0.5) * (terrain.cols - 1);
    const fr = (z / H + 0.5) * (terrain.rows - 1);
    if (fc < 0 || fr < 0 || fc > terrain.cols - 1 || fr > terrain.rows - 1) return null;
    const c0 = Math.floor(fc);
    const r0 = Math.floor(fr);
    const c1 = Math.min(c0 + 1, terrain.cols - 1);
    const r1 = Math.min(r0 + 1, terrain.rows - 1);
    const tc = fc - c0;
    const tr = fr - r0;
    const at = (r, c) => raw[r * terrain.cols + c];
    const top = at(r0, c0) + (at(r0, c1) - at(r0, c0)) * tc;
    const bot = at(r1, c0) + (at(r1, c1) - at(r1, c0)) * tc;
    return (top + (bot - top) * tr) * terrain.scale + terrain.offset;
  }

  // March a world-space ray over the heightfield; returns hit distance or null.
  // Cheap enough to run every frame (no mesh raycast).
  function raycast(origin, dir, verticalScale = 1, maxDist = 30000) {
    let prev = 0;
    let d = 0;
    let stepLen = 10;
    while (d < maxDist) {
      const x = origin.x + dir.x * d;
      const y = origin.y + dir.y * d;
      const z = origin.z + dir.z * d;
      const h = heightAt(x, z);
      if (h !== null && y <= h * verticalScale) {
        // refine between prev and d
        let lo = prev;
        let hi = d;
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2;
          const hm = heightAt(origin.x + dir.x * mid, origin.z + dir.z * mid);
          if (hm !== null && origin.y + dir.y * mid <= hm * verticalScale) hi = mid; else lo = mid;
        }
        return hi;
      }
      prev = d;
      d += stepLen;
      stepLen = Math.min(stepLen * 1.05, 60);
    }
    return null;
  }

  return { mesh, heightAt, raycast };
}
