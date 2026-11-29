import * as THREE from 'three';

import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { CONFIG } from './config.js';
import { COPY, PANEL_COPY } from './strings.js';
import { createTerrain } from './terrain.js';
import { createTrails } from './trails.js';
import { createHeads } from './heads.js';
import { createTimeline } from './timeline.js';
import { createCameraFx } from './fx.js';
import { createCameraRig } from './camera.js';
import './style.css';

document.title = COPY.pageTitle;
document.getElementById('credit').textContent = COPY.dataCredit;
const loadingEl = document.getElementById('loading');
loadingEl.querySelector('.loading-text').textContent = COPY.loading;

async function init() {
  const meta = await fetch(CONFIG.dataPath + 'meta.json').then((r) => r.json());
  const traces = new Float32Array(
    await fetch(CONFIG.dataPath + meta.traces.file).then((r) => r.arrayBuffer()),
  );

  // ---------- Renderer / scene ----------
  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = CONFIG.exposure;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(CONFIG.background);
  scene.fog = new THREE.FogExp2(CONFIG.fogColor, CONFIG.fogDensity);

  // Everything geographic sits in one group so vertical exaggeration applies uniformly
  const world = new THREE.Group();
  world.scale.y = CONFIG.verticalExaggeration;
  scene.add(world);

  // Soft sky light does most of the work (occluded by the baked sky-view AO map);
  // a weak, high key light from the north-west keeps the relief readable
  const sky = new THREE.HemisphereLight(CONFIG.skyColor, CONFIG.groundColor, CONFIG.skyIntensity);
  scene.add(sky);
  const sun = new THREE.DirectionalLight(CONFIG.sunColor, CONFIG.sunIntensity);
  sun.position.set(-2000, 4000, -2000);
  scene.add(sun);

  // ---------- Content ----------
  const terrain = await createTerrain(meta);
  world.add(terrain.mesh);

  const trails = createTrails(traces);
  world.add(trails.mesh, trails.depthMesh);

  const heads = createHeads(traces, meta.athletes);
  world.add(heads.points);

  // ---------- Camera ----------
  // Open centred on the start: the average of every athlete's first fix
  const startPoint = new THREE.Vector3();
  for (const a of meta.athletes) {
    const o = a.start * 4;
    startPoint.x += traces[o];
    startPoint.z += traces[o + 2];
  }
  startPoint.divideScalar(meta.athletes.length);

  const camera = new THREE.PerspectiveCamera(40, 1, 5, 40000);
  const rig = createCameraRig(camera, canvas, terrain, meta.extent, startPoint);

  // ---------- Post ----------
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const fx = createCameraFx(scene, camera, terrain, [trails.mesh, heads.points], traces);
  fx.passes.forEach((p) => composer.addPass(p));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(1, 1),
    CONFIG.bloomStrength,
    CONFIG.bloomRadius,
    CONFIG.bloomThreshold,
  );
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- Timeline ----------
  const timeline = createTimeline(document.getElementById('timeline'), {
    duration: meta.duration,
    startTime: meta.startTime,
  });

  let frameMs = 0;                     // smoothed frame time, for the dev readout

  // ---------- Appearance panel (dev server only; stripped from production builds) ----------
  if (import.meta.env.DEV) {
    const { createPanel } = await import('./panel.js');
    const terrainBase = new THREE.Color(CONFIG.terrainColor);
    const noop = () => {};
    createPanel(document.getElementById('panel'), [
      { section: PANEL_COPY.sectionLook },
      { key: 'bloomStrength', label: PANEL_COPY.bloomStrength, min: 0, max: 2, step: 0.01,
        apply: (v) => { bloom.strength = v; } },
      { key: 'trailWidth', label: PANEL_COPY.lineThickness, min: 0.5, max: 8, step: 0.1,
        apply: (v) => trails.setWidth(v) },
      { key: 'terrainBrightness', label: PANEL_COPY.terrainBrightness, min: 0.2, max: 2.5, step: 0.01,
        apply: (v) => terrain.mesh.material.color.copy(terrainBase).multiplyScalar(v) },
      { section: PANEL_COPY.sectionLighting },
      { key: 'skyIntensity', label: PANEL_COPY.skyIntensity, min: 0, max: 5, step: 0.05,
        apply: (v) => { sky.intensity = v; } },
      { key: 'sunIntensity', label: PANEL_COPY.sunIntensity, min: 0, max: 4, step: 0.05,
        apply: (v) => { sun.intensity = v; } },
      { key: 'aoIntensity', label: PANEL_COPY.aoIntensity, min: 0, max: 1.5, step: 0.05,
        apply: (v) => { terrain.mesh.material.aoMapIntensity = v; } },
      { section: PANEL_COPY.sectionCamera },
      { key: 'tiltMax', label: PANEL_COPY.tiltMax, min: 0, max: 80, step: 1, apply: noop },
      { key: 'tiltStartDistance', label: PANEL_COPY.tiltStartDistance, min: 500, max: 15000, step: 50, apply: noop },
      { key: 'tiltFullDistance', label: PANEL_COPY.tiltFullDistance, min: 100, max: 8000, step: 50, apply: noop },
      { key: 'zoomSpeed', label: PANEL_COPY.zoomSpeed, min: 0.1, max: 4, step: 0.05, apply: noop },
      { key: 'minZoomDistance', label: PANEL_COPY.minZoomDistance, min: 50, max: 3000, step: 10, apply: noop },
      { key: 'maxZoomDistance', label: PANEL_COPY.maxZoomDistance, min: 2000, max: 20000, step: 100, apply: noop },
      { key: 'startZoomDistance', label: PANEL_COPY.startZoomDistance, min: 100, max: 20000, step: 50,
        apply: (v) => rig.setDistance(v) },
      { key: 'startAzimuth', label: PANEL_COPY.startAzimuth, min: -180, max: 180, step: 1,
        apply: (v) => rig.setAzimuth(v) },
      { section: PANEL_COPY.sectionDof },
      { key: 'dofStrength', label: PANEL_COPY.dofStrength, min: 0, max: 20, step: 0.1, apply: noop },
      { key: 'dofMaxBlur', label: PANEL_COPY.dofMaxBlur, min: 0, max: 0.03, step: 0.001, apply: noop },
      { key: 'dofAutofocusRadius', label: PANEL_COPY.dofAutofocusRadius, min: 0, max: 0.5, step: 0.01, apply: noop },
      { key: 'dofFocusSpeed', label: PANEL_COPY.dofFocusSpeed, min: 0.5, max: 20, step: 0.5, apply: noop },
      { section: PANEL_COPY.sectionMotionBlur },
      { key: 'motionBlur', label: PANEL_COPY.motionBlur, min: 0, max: 2, step: 0.05, apply: noop },
      { key: 'motionBlurMax', label: PANEL_COPY.motionBlurMax, min: 0, max: 0.1, step: 0.005, apply: noop },
    ], [
      { label: PANEL_COPY.zoomReadout, get: () => `${Math.round(rig.distance)} m · ${Math.round(rig.tiltAmount * CONFIG.tiltMax)}°` },
      { label: PANEL_COPY.dofFocusReadout, get: () => `${fx.focusSource === 'trace' ? '◆ ' : ''}${Math.round(fx.focus)} m · ${Math.round(fx.dofAmount * 100)}%` },
      { label: PANEL_COPY.frameReadout, get: () => `${frameMs.toFixed(1)} ms${fx.motionActive ? ' · blur' : ''}` },
    ]);
  }

  // ---------- Resize ----------
  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pr = renderer.getPixelRatio();
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    trails.setResolution(w * pr, h * pr);
    heads.setPixelRatio(pr);
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  // ---------- Loop ----------
  const timer = new THREE.Timer();
  timer.connect(document);
  renderer.setAnimationLoop((now) => {
    timer.update(now);
    const rawDt = timer.getDelta();
    frameMs += (rawDt * 1000 - frameMs) * 0.05;
    const dt = Math.min(rawDt, 0.1);
    const t = timeline.tick(dt);
    trails.setTime(t);
    heads.setTime(t);
    rig.update(dt);
    fx.update(dt, rig.tiltAmount, rig.distance, t);
    composer.render();
  });

  loadingEl.hidden = true;

  // Handy for tuning from the dev console (dev server only)
  if (import.meta.env.DEV) {
    window.__viz = { scene, camera, rig, terrain, timeline, bloom, fx, meta };
  }
}

init().catch((err) => {
  console.error(err);
  loadingEl.querySelector('.loading-text').textContent = COPY.loadError;
});
