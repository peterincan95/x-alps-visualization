import * as THREE from 'three';
import { CONFIG } from './config.js';

// All athletes' trails in a single draw call.
//
// traces = Float32Array of [x, y, z, t] per point, athletes concatenated, each sorted by t.
// Each instance is one segment between point i and point i+1, read straight out of a padded
// copy of the interleaved buffer: offset 0 = previous point, 4 = start, 8 = end, 12 = next.
// Segments that cross an athlete boundary have tEnd <= tStart and are collapsed in the
// vertex shader. Neighbouring points give mitered joins, so consecutive segments meet
// without overlapping (overlaps double up under additive blending as bright dots).
//
// Scrubbing only changes uTime: the shader hides future segments, clips the segment that
// contains "now" so the head moves smoothly, and fades by age.

const vertexShader = /* glsl */ `
  attribute vec2 corner;              // x: 0 = start, 1 = end;  y: -1 / +1 side
  attribute vec3 instancePrev;
  attribute float instanceTPrev;
  attribute vec3 instanceNext;
  attribute float instanceTNext;
  attribute vec3 instanceStart;
  attribute vec3 instanceEnd;
  attribute float instanceTStart;
  attribute float instanceTEnd;

  uniform float uTime;
  uniform float uWidth;
  uniform float uHeadWidthBoost;
  uniform float uHeadLength;
  uniform vec2 uResolution;

  varying float vT;
  varying float vSide;

  #include <common>
  #include <fog_pars_vertex>

  vec2 toScreen(vec4 c) { return c.xy / c.w * uResolution * 0.5; }

  // Miter normal at a joint between incoming direction a and outgoing direction b
  vec2 miterNormal(vec2 a, vec2 b, vec2 fallback) {
    vec2 tng = a + b;
    if (dot(tng, tng) < 1e-4) return fallback;   // hairpin: no sensible miter
    tng = normalize(tng);
    return vec2(-tng.y, tng.x);
  }

  void main() {
    float tA = instanceTStart;
    float tB = instanceTEnd;
    if (tB <= tA || tA > uTime) {           // athlete boundary, or not reached yet
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float tEndC = min(tB, uTime);
    vec3 pB = mix(instanceStart, instanceEnd, (tEndC - tA) / (tB - tA));

    vec4 mvA = modelViewMatrix * vec4(instanceStart, 1.0);
    vec4 mvB = modelViewMatrix * vec4(pB, 1.0);
    if (mvA.z > -1.0 || mvB.z > -1.0) {     // behind / at the camera: skip rather than smear
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec4 cA = projectionMatrix * mvA;
    vec4 cB = projectionMatrix * mvB;

    vec2 sA = cA.xy / cA.w * uResolution * 0.5;
    vec2 sB = cB.xy / cB.w * uResolution * 0.5;
    vec2 d = sB - sA;
    vec2 dir = dot(d, d) > 1e-8 ? normalize(d) : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);

    bool isEnd = corner.x > 0.5;
    float t = isEnd ? tEndC : tA;
    float head = exp(-(uTime - t) / uHeadLength);
    float w = uWidth * (1.0 + uHeadWidthBoost * head);

    // Join with the neighbouring segment of the same athlete (times ascend within an athlete)
    vec2 n = nrm;
    if (!isEnd) {
      vec4 mvP = modelViewMatrix * vec4(instancePrev, 1.0);
      if (instanceTPrev < tA && mvP.z < -1.0) {
        vec2 dp = sA - toScreen(projectionMatrix * mvP);
        if (dot(dp, dp) > 1e-6) n = miterNormal(normalize(dp), dir, nrm);
      }
    } else if (tEndC >= tB) {                  // segment fully drawn: join with the next one
      vec4 mvN = modelViewMatrix * vec4(instanceNext, 1.0);
      if (instanceTNext > tB && mvN.z < -1.0) {
        vec2 dn = toScreen(projectionMatrix * mvN) - sB;
        if (dot(dn, dn) > 1e-6) n = miterNormal(dir, normalize(dn), nrm);
      }
    }
    float miterLen = 1.0 / max(dot(n, nrm), 0.5);   // cap spikes at sharp turns

    vec4 c = isEnd ? cB : cA;
    vec2 offsetPx = n * miterLen * corner.y * w * 0.5;
    c.xy += offsetPx / (uResolution * 0.5) * c.w;
    gl_Position = c;

    vT = t;
    vSide = corner.y;
    vec4 mvPosition = isEnd ? mvB : mvA;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uHeadColor;
  uniform float uTime;
  uniform float uHeadLength;
  uniform float uFadeTime;
  uniform float uFloor;
  uniform float uHeadIntensity;

  varying float vT;
  varying float vSide;

  #include <common>
  #include <fog_pars_fragment>

  void main() {
    float age = max(uTime - vT, 0.0);
    float head = exp(-age / uHeadLength);
    float tail = mix(uFloor, 1.0, exp(-age / uFadeTime));
    float edge = 1.0 - smoothstep(0.35, 1.0, abs(vSide));

    vec3 col = mix(uColor, uHeadColor, head * 0.85);
    float intensity = tail + head * uHeadIntensity;
    gl_FragColor = vec4(col * intensity * edge, 1.0);

    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
      #else
        float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
      #endif
      gl_FragColor.rgb *= 1.0 - fogFactor;   // additive: fade toward nothing, not fog colour
    #endif
  }
`;

const depthFragmentShader = /* glsl */ `
  #include <packing>
  varying float vSide;
  void main() {
    if (abs(vSide) > 0.6) discard;
    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
  }
`;

// Objects only drawn by the depth prepass
export const DEPTH_LAYER = 1;

export function createTrails(traces) {
  const pointCount = traces.length / 4;

  const geom = new THREE.InstancedBufferGeometry();
  // Unit quad: 4 corners, 2 triangles
  geom.setAttribute('corner', new THREE.Float32BufferAttribute([0, -1, 0, 1, 1, -1, 1, 1], 2));
  geom.setIndex([0, 2, 1, 1, 2, 3]);

  // One padding point at each end so every segment can read its neighbours.
  // Pad times are chosen so the shader never treats them as the same athlete.
  const padded = new Float32Array(traces.length + 8);
  padded.set(traces, 4);
  padded.set(traces.subarray(0, 3), 0);
  padded[3] = 1e9;
  padded.set(traces.subarray(traces.length - 4, traces.length - 1), padded.length - 4);
  padded[padded.length - 1] = -1;

  const ib = new THREE.InstancedInterleavedBuffer(padded, 4, 1);
  const attr = (size, offset) => new THREE.InterleavedBufferAttribute(ib, size, offset);
  geom.setAttribute('instancePrev', attr(3, 0));
  geom.setAttribute('instanceTPrev', attr(1, 3));
  geom.setAttribute('instanceStart', attr(3, 4));
  geom.setAttribute('instanceTStart', attr(1, 7));
  geom.setAttribute('instanceEnd', attr(3, 8));
  geom.setAttribute('instanceTEnd', attr(1, 11));
  geom.setAttribute('instanceNext', attr(3, 12));
  geom.setAttribute('instanceTNext', attr(1, 15));
  geom.instanceCount = pointCount - 1;

  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: { value: 0 },
      uWidth: { value: CONFIG.trailWidth },
      uHeadWidthBoost: { value: CONFIG.headWidthBoost },
      uHeadLength: { value: CONFIG.headLength },
      uFadeTime: { value: CONFIG.fadeTime },
      uFloor: { value: CONFIG.trailFloor },
      uHeadIntensity: { value: CONFIG.trailHeadIntensity },
      uColor: { value: new THREE.Color(CONFIG.trailColor) },
      uHeadColor: { value: new THREE.Color(CONFIG.headColor) },
      uResolution: { value: new THREE.Vector2(1, 1) },
    },
  ]);

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: true,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false; // instanced bounds aren't computed from the interleaved data
  mesh.renderOrder = 1;

  // Depth-only twin for the depth prepass (DOF / motion blur). Same geometry and uniforms,
  // writes packed depth for the visible core of each line. Lives on DEPTH_LAYER so the
  // main render never draws it.
  const depthMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: depthFragmentShader,
    blending: THREE.NoBlending,
  });
  const depthMesh = new THREE.Mesh(geom, depthMat);
  depthMesh.frustumCulled = false;
  depthMesh.layers.set(DEPTH_LAYER); // add to the same parent as `mesh`

  return {
    mesh,
    depthMesh,
    setTime(t) { uniforms.uTime.value = t; },
    setResolution(w, h) { uniforms.uResolution.value.set(w, h); },
    setWidth(px) { uniforms.uWidth.value = px; },
  };
}
