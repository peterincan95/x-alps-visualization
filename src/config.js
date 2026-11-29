// Tunable look & behaviour. Times are in seconds of real (data) time.
export const CONFIG = {
  dataPath: `${import.meta.env.BASE_URL}data/`,   // works from any host folder

  // Scene
  background: '#05070a',
  fogColor: '#05070a',
  fogDensity: 0.00008,

  // Terrain
  terrainColor: '#7d8a92',
  terrainBrightness: 0.55,      // multiplier on terrainColor

  // Lighting
  skyColor: '#c4d3e0',
  groundColor: '#2a3036',
  skyIntensity: 2.25,           // hemisphere sky light (occluded by the AO map)
  sunColor: '#e6eef5',
  sunIntensity: 0.75,           // weak key light so relief stays readable
  aoIntensity: 1,            // strength of the baked sky-view occlusion
  exposure: 1.25,
  terrainMeshStep: 2,          // use every Nth heightmap sample (1 = ~4 m, 2 = ~8 m)
  verticalExaggeration: 1,

  // Trails
  trailColor: '#ff2f63',
  headColor: '#ffd3df',
  trailWidth: 3.8,             // px
  headWidthBoost: 1.5,         // extra width at the head (multiplier)
  headLength: 25,              // s — length of the bright streak
  fadeTime: 300,               // s — time for the trail to decay to its floor
  trailFloor: 0.07,            // remaining brightness of old trail (0–1)
  trailHeadIntensity: 0.5,     // extra brightness at the streak head (stacks additively)

  // Head points
  headPointSize: 9,            // px at reference distance
  headPointIntensity: 1.0,     // HDR brightness of the head point (drives bloom)
  headLinger: 20,              // s — head fades out this long after an athlete's last fix

  // Bloom
  bloomStrength: 0.11,
  bloomRadius: 0.25,
  bloomThreshold: 0.9,

  // Camera — tilt follows zoom: top-down when zoomed out, tiltMax when zoomed in
  tiltMax: 61,                 // degrees off vertical at full zoom
  tiltStartDistance: 6000,     // m — camera starts tilting when closer than this
  tiltFullDistance: 1200,      // m — camera fully tilted when closer than this
  zoomSpeed: 1,
  minZoomDistance: 250,        // m from the ground point at screen centre
  maxZoomDistance: 9000,
  startZoomDistance: 3500,
  startAzimuth: 126,            // degrees, 0 = looking north

  // Depth of field — focus = terrain at screen centre; strength follows camera tilt
  dofStrength: 4.3,            // blur per unit of relative distance from focus
  dofMaxBlur: 0.012,           // max blur radius, fraction of screen
  dofAutofocusRadius: 0.12,    // focus on traces this close to centre (fraction of half screen height; 0 = off)
  dofFocusSpeed: 11,            // how quickly focus eases to a new distance

  // Motion blur (camera movement only)
  motionBlur: 1.45,             // fraction of each frame's camera motion smeared
  motionBlurMax: 0.06,         // cap on blur length, fraction of screen

  // Playback
  speeds: [1, 5, 15, 30, 60, 120],
  defaultSpeed: 30,
  keyboardStep: 10,            // s per arrow-key press
};
