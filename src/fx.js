import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { BokehShader } from 'three/addons/shaders/BokehShader.js';
import { CONFIG } from './config.js';
import { DEPTH_LAYER } from './trails.js';

// Camera post effects that need scene depth:
//   DepthPrepass  — terrain depth (override material) + trail depth (DEPTH_LAYER twins)
//   BokehPass     — depth of field, strength from tilt. Autofocus: the visible trace point
//                   nearest the screen centre (within dofAutofocusRadius), else the terrain
//                   at screen centre
//   MotionBlur    — camera-motion blur by reprojecting depth with last frame's camera
// The depth prepass only runs when one of the other two is active, so a still, top-down
// camera pays nothing.

class DepthPrepass extends Pass {
  constructor(scene, camera, hidden) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.hidden = hidden;     // objects that can't use the override depth material
    this.needsSwap = false;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: THREE.HalfFloatType,
    });
    this.material = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      blending: THREE.NoBlending,
    });
    this._clearColor = new THREE.Color();
  }

  setSize(w, h) { this.target.setSize(w, h); }

  render(renderer) {
    const { scene, camera } = this;
    const vis = this.hidden.map((o) => o.visible);
    this.hidden.forEach((o) => { o.visible = false; });
    const bg = scene.background;
    scene.background = null;
    renderer.getClearColor(this._clearColor);
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;

    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0xffffff, 1);
    renderer.clear();

    // 1. regular geometry (terrain)
    scene.overrideMaterial = this.material;
    renderer.render(scene, camera);
    scene.overrideMaterial = null;

    // 2. trail depth twins, depth-tested against the terrain
    const mask = camera.layers.mask;
    camera.layers.set(DEPTH_LAYER);
    renderer.render(scene, camera);
    camera.layers.mask = mask;

    scene.background = bg;
    this.hidden.forEach((o, i) => { o.visible = vis[i]; });
    renderer.setClearColor(this._clearColor, clearAlpha);
    renderer.autoClear = autoClear;
  }
}

class FullScreenPass extends Pass {
  constructor(material) {
    super();
    this.material = material;
    this.quad = new FullScreenQuad(material);
  }

  render(renderer, writeBuffer, readBuffer) {
    this.material.uniforms.tColor.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

const motionBlurShader = {
  defines: { SAMPLES: 10 },
  uniforms: {
    tColor: { value: null },
    tDepth: { value: null },
    uInvViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uStrength: { value: 0.5 },
    uMaxBlur: { value: 0.04 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform mat4 uInvViewProj;
    uniform mat4 uPrevViewProj;
    uniform float uStrength;
    uniform float uMaxBlur;
    varying vec2 vUv;

    void main() {
      float depth = unpackRGBAToDepth(texture2D(tDepth, vUv));
      vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 world = uInvViewProj * ndc;
      world /= world.w;
      vec4 prev = uPrevViewProj * world;
      prev /= prev.w;

      vec2 vel = (ndc.xy - prev.xy) * 0.5 * uStrength;   // in UV units
      float len = length(vel);
      if (len > uMaxBlur) vel *= uMaxBlur / len;

      vec4 sum = vec4(0.0);
      for (int i = 0; i < SAMPLES; i++) {
        float t = float(i) / float(SAMPLES - 1) - 0.5;
        sum += texture2D(tColor, vUv + vel * t);
      }
      gl_FragColor = sum / float(SAMPLES);
    }
  `,
};

// Trace point to focus on: within `radius` of screen centre (fraction of half the screen
// height), drawn already, and still visibly bright (younger than CONFIG.fadeTime, so the
// faint permanent trace never takes focus). Fresher points win over closer-but-older ones.
// Returns its view depth, or null. Points behind `maxDepth` (hidden by the terrain at the
// centre) are ignored.
function findTraceFocus(traces, time, vp, aspect, radius, maxDepth) {
  const e = vp.elements;
  const ve = CONFIG.verticalExaggeration;
  const r2max = radius * radius;
  const fade = CONFIG.fadeTime;
  let best = Infinity;
  let bestDepth = null;
  for (let i = 0; i < traces.length; i += 4) {
    const age = time - traces[i + 3];
    if (age < 0 || age > fade) continue;
    const x = traces[i];
    const y = traces[i + 1] * ve;
    const z = traces[i + 2];
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];   // = view depth
    if (w <= 0 || w > maxDepth) continue;
    const nx = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w) * aspect;
    const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
    const d2 = nx * nx + ny * ny;
    if (d2 > r2max) continue;
    // Additive age penalty: a fully faded point at dead centre scores the same as a fresh
    // one at the edge of the radius, so moving athletes pull focus from old trail
    const score = d2 + r2max * (age / fade);
    if (score < best) {
      best = score;
      bestDepth = w;
    }
  }
  return bestDepth;
}

// dofStrength slider units -> relative-blur aperture
const DOF_APERTURE_SCALE = 0.003;

export function createCameraFx(scene, camera, terrain, hidden, traces) {
  const depth = new DepthPrepass(scene, camera, hidden);

  // three's bokeh blurs by depth difference in metres, which makes the blur depend on zoom
  // and grow huge across a tilted landscape. Use relative distance instead, like a lens:
  // blur ∝ |focus − depth| / depth.
  const BOKEH_ABS = 'float factor = ( focus + viewZ );';
  if (!BokehShader.fragmentShader.includes(BOKEH_ABS)) throw new Error('BokehShader changed: update fx.js');
  const bokehMat = new THREE.ShaderMaterial({
    defines: { ...BokehShader.defines },
    uniforms: THREE.UniformsUtils.clone(BokehShader.uniforms),
    vertexShader: BokehShader.vertexShader,
    fragmentShader: BokehShader.fragmentShader.replace(
      BOKEH_ABS, 'float factor = ( focus + viewZ ) / max( -viewZ, 1.0 );'),
  });
  bokehMat.uniforms.tDepth.value = depth.target.texture;
  const bokeh = new FullScreenPass(bokehMat);
  bokeh.setSize = (w, h) => { bokehMat.uniforms.aspect.value = w / h; };

  const blurMat = new THREE.ShaderMaterial({
    defines: { ...motionBlurShader.defines },
    uniforms: THREE.UniformsUtils.clone(motionBlurShader.uniforms),
    vertexShader: motionBlurShader.vertexShader,
    fragmentShader: motionBlurShader.fragmentShader,
  });
  blurMat.uniforms.tDepth.value = depth.target.texture;
  const motion = new FullScreenPass(blurMat);

  const dir = new THREE.Vector3();
  const prevPos = camera.position.clone();
  const prevQuat = camera.quaternion.clone();
  const prevViewProj = new THREE.Matrix4();
  let focus = 1000;
  let focusSource = 'terrain';
  let dofAmount = 0;
  let motionAmount = 0;
  let first = true;

  // dofStrength01: 0..1 (camera tilt), fallbackFocus: used if the centre ray misses terrain,
  // time: current playback time (only traces already drawn can take focus)
  function update(dt, dofStrength01, fallbackFocus, time) {
    camera.updateMatrixWorld();
    const viewProj = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

    // ----- DOF -----
    dofAmount = dofStrength01;
    bokeh.enabled = dofAmount > 0.001 && CONFIG.dofStrength > 0;
    if (bokeh.enabled) {
      camera.getWorldDirection(dir);
      const hit = terrain.raycast(camera.position, dir, CONFIG.verticalExaggeration);
      // Terrain hit is euclidean along the centre ray; at the centre that equals view depth
      const groundDepth = hit ?? fallbackFocus;
      let target = groundDepth;
      focusSource = 'terrain';
      if (CONFIG.dofAutofocusRadius > 0) {
        const traceDepth = findTraceFocus(traces, time, viewProj, camera.aspect,
          CONFIG.dofAutofocusRadius, hit === null ? Infinity : groundDepth * 1.02 + 20);
        if (traceDepth !== null) {
          target = traceDepth;
          focusSource = 'trace';
        }
      }
      focus += (target - focus) * (1 - Math.exp(-dt * CONFIG.dofFocusSpeed));
    }
    const bu = bokehMat.uniforms;
    bu.focus.value = focus;
    bu.aperture.value = CONFIG.dofStrength * DOF_APERTURE_SCALE * dofAmount;
    bu.maxblur.value = CONFIG.dofMaxBlur * dofAmount;
    bu.nearClip.value = camera.near;
    bu.farClip.value = camera.far;

    // ----- Motion blur -----
    const moved = camera.position.distanceTo(prevPos) / Math.max(fallbackFocus, 1);
    const turned = camera.quaternion.angleTo(prevQuat);
    motionAmount = moved + turned;
    motion.enabled = !first && CONFIG.motionBlur > 0 && motionAmount > 2e-4;
    const mu = blurMat.uniforms;
    mu.uInvViewProj.value.copy(viewProj).invert();
    mu.uPrevViewProj.value.copy(first ? viewProj : prevViewProj);
    mu.uStrength.value = CONFIG.motionBlur;
    mu.uMaxBlur.value = CONFIG.motionBlurMax;

    prevViewProj.copy(viewProj);
    prevPos.copy(camera.position);
    prevQuat.copy(camera.quaternion);
    first = false;

    depth.enabled = bokeh.enabled || motion.enabled;
  }

  return {
    passes: [depth, bokeh, motion],
    update,
    get focus() { return focus; },
    get focusSource() { return focusSource; },
    get dofAmount() { return bokeh.enabled ? dofAmount : 0; },
    get motionActive() { return motion.enabled; },
  };
}
