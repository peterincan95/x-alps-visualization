import * as THREE from 'three';
import { CONFIG } from './config.js';

// One glowing point per athlete at their interpolated position for the current time.

const vertexShader = /* glsl */ `
  attribute float aAlpha;
  uniform float uSize;
  uniform float uPixelRatio;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    // Gentle size attenuation, clamped so far heads stay visible and near ones don't balloon
    float atten = clamp(2500.0 / -mv.z, 0.6, 2.5);
    gl_PointSize = uSize * uPixelRatio * atten;
    vAlpha = aAlpha;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float core = exp(-r2 * 18.0);
    float halo = exp(-r2 * 4.0) * 0.35;
    gl_FragColor = vec4(uColor * (core * uIntensity + halo) * vAlpha, 1.0);
  }
`;

export function createHeads(traces, athletes) {
  const n = athletes.length;
  const positions = new Float32Array(n * 3);
  const alphas = new Float32Array(n);

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', posAttr);
  geom.setAttribute('aAlpha', alphaAttr);

  const uniforms = {
    uSize: { value: CONFIG.headPointSize },
    uPixelRatio: { value: 1 },
    uColor: { value: new THREE.Color(CONFIG.headColor) },
    uIntensity: { value: CONFIG.headPointIntensity },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geom, mat);
  points.frustumCulled = false;
  points.renderOrder = 2;

  // Index of the last point with t <= time within an athlete's chunk
  function search(a, time) {
    let lo = a.start;
    let hi = a.start + a.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (traces[mid * 4 + 3] <= time) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  function setTime(time) {
    for (let i = 0; i < n; i++) {
      const a = athletes[i];
      let alpha = 0;
      if (time >= a.tStart) {
        const j = search(a, time);
        const last = a.start + a.count - 1;
        const o = j * 4;
        if (j < last) {
          const t0 = traces[o + 3];
          const t1 = traces[o + 7];
          const f = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
          positions[i * 3] = traces[o] + (traces[o + 4] - traces[o]) * f;
          positions[i * 3 + 1] = traces[o + 1] + (traces[o + 5] - traces[o + 1]) * f;
          positions[i * 3 + 2] = traces[o + 2] + (traces[o + 6] - traces[o + 2]) * f;
          alpha = 1;
        } else {
          positions[i * 3] = traces[o];
          positions[i * 3 + 1] = traces[o + 1];
          positions[i * 3 + 2] = traces[o + 2];
          alpha = Math.max(0, 1 - (time - a.tEnd) / CONFIG.headLinger);
        }
      }
      alphas[i] = alpha;
    }
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  return {
    points,
    setTime,
    setPixelRatio(pr) { uniforms.uPixelRatio.value = pr; },
  };
}
