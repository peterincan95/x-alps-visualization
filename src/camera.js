import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CONFIG } from './config.js';

// Map-style camera:
//   wheel / pinch       zoom toward the centre of the view
//   left-drag / 1 finger  pan across the ground
//   right-drag / 2 fingers  orbit (azimuth only) around the point at the centre of the view
// Tilt is never user-controlled: it follows zoom, from top-down when zoomed out to
// CONFIG.tiltMax degrees off vertical when zoomed in. The orbit target is kept on the
// terrain surface so "centre of the view" is always a real ground point.

const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

export function createCameraRig(camera, domElement, terrain, extent, startTarget) {
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;       // pan along the ground plane
  controls.zoomSpeed = CONFIG.zoomSpeed;
  controls.minDistance = CONFIG.minZoomDistance;
  controls.maxDistance = CONFIG.maxZoomDistance;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.PAN,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  controls.touches = {
    ONE: THREE.TOUCH.PAN,
    TWO: THREE.TOUCH.DOLLY_ROTATE,
  };

  const ve = CONFIG.verticalExaggeration;
  const groundAt = (x, z) => {
    const h = terrain.heightAt(x, z);
    return h === null ? null : h * ve;
  };

  // 0 = top-down (zoomed out), 1 = full tilt (zoomed in)
  const tiltAmountFor = (d) => 1 - smoothstep(CONFIG.tiltFullDistance, CONFIG.tiltStartDistance, d);

  function applyTilt() {
    const phi = THREE.MathUtils.degToRad(CONFIG.tiltMax) * tiltAmountFor(controls.getDistance());
    controls.minPolarAngle = phi;
    controls.maxPolarAngle = phi;
  }

  // Place the camera: target on the ground, at the given distance, tilt from zoom
  const start = startTarget.clone();
  start.y = groundAt(start.x, start.z) ?? start.y;
  controls.target.copy(start);
  const d0 = CONFIG.startZoomDistance;
  const phi0 = THREE.MathUtils.degToRad(CONFIG.tiltMax) * tiltAmountFor(d0);
  const az0 = THREE.MathUtils.degToRad(CONFIG.startAzimuth);
  camera.position.copy(start).add(new THREE.Vector3().setFromSphericalCoords(d0, phi0, az0));
  applyTilt();
  controls.update();

  const halfW = extent.width / 2;
  const halfH = extent.height / 2;

  // Move the camera around the current target, keeping tilt tied to zoom
  const sph = new THREE.Spherical();
  function placeCamera(distance, azimuthRad) {
    const phi = THREE.MathUtils.degToRad(CONFIG.tiltMax) * tiltAmountFor(distance);
    sph.set(distance, Math.max(phi, 1e-6), azimuthRad);
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
    camera.lookAt(controls.target);
  }

  function update(dt) {
    controls.zoomSpeed = CONFIG.zoomSpeed;
    controls.minDistance = CONFIG.minZoomDistance;
    controls.maxDistance = Math.max(CONFIG.maxZoomDistance, CONFIG.minZoomDistance);
    applyTilt();
    controls.update();

    // Keep the target inside the terrain and glued (smoothly) to the ground
    const t = controls.target;
    const cx = THREE.MathUtils.clamp(t.x, -halfW, halfW);
    const cz = THREE.MathUtils.clamp(t.z, -halfH, halfH);
    if (cx !== t.x || cz !== t.z) {
      camera.position.x += cx - t.x;
      camera.position.z += cz - t.z;
      t.x = cx;
      t.z = cz;
    }
    const g = groundAt(t.x, t.z);
    if (g !== null) {
      const dy = (g - t.y) * (1 - Math.exp(-dt * 6));
      t.y += dy;
      camera.position.y += dy;
    }
  }

  return {
    controls,
    update,
    setDistance(d) { placeCamera(d, controls.getAzimuthalAngle()); },
    setAzimuth(deg) { placeCamera(controls.getDistance(), THREE.MathUtils.degToRad(deg)); },
    get tiltAmount() { return tiltAmountFor(controls.getDistance()); },
    get distance() { return controls.getDistance(); },
  };
}
