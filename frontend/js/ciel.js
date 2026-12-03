/* Les Jardins d’Assiya — ciel : dégradé, soleil et nuages calculés, et la lumière ambiante qui en découle. */
import * as THREE from '../vendor/three/three.module.min.js';

// Même fonction pour le dôme, les reflets de l'eau et la lumière ambiante : tout reste cohérent.
export const CIEL_GLSL = /* glsl */`
uniform vec3 uSoleil;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSol;
uniform vec3 uCouleurSoleil;
uniform float uNuages;
uniform float uDisque;
uniform float uTemps;
float hasard(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float bruit(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hasard(i), hasard(i + vec2(1.0, 0.0)), f.x), mix(hasard(i + vec2(0.0, 1.0)), hasard(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * bruit(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; } return s; }
vec3 ciel(vec3 d) {
  float h = d.y;
  vec3 c = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.45));
  c = mix(c, uSol, smoothstep(0.0, -0.06, h));
  float s = max(dot(d, uSoleil), 0.0);
  c += uCouleurSoleil * (pow(s, 1200.0) * 40.0 * uDisque + pow(s, 64.0) * 0.4 + pow(s, 6.0) * 0.1);
  if (h > 0.005 && uNuages > 0.0) {
    vec2 q = d.xz / (h + 0.2) * 1.25 + uTemps * vec2(0.004, 0.0015);
    float n = fbm(q) + 0.14 * fbm(q * 3.3);
    float voile = smoothstep(0.5, 0.92, n) * uNuages * smoothstep(0.005, 0.22, h);
    vec3 nuage = mix(vec3(1.0), uCouleurSoleil, 0.3) * (0.86 + 0.3 * pow(s, 3.0)) * (0.55 + 0.45 * length(uZenith + uHorizon));
    c = mix(c, nuage, voile);
  }
  return c;
}`;

// Deux ambiances : plein jour (comme les rendus de l'agence) et fin de journée (les éclairages s'allument).
export const AMBIANCES = {
  jour: {
    soleil: null, // direction prise dans la scène Blender
    zenith: [0.1, 0.3, 0.78], horizon: [0.72, 0.84, 0.97], sol: [0.5, 0.42, 0.34], couleurSoleil: [1.0, 0.95, 0.86],
    intensiteSoleil: 3.1, ambiance: 0.9, nuages: 0.9, exposition: 1.0, lueur: 0.0,
  },
  soir: {
    soleil: [-0.78, 0.085, 0.62],
    zenith: [0.035, 0.07, 0.2], horizon: [0.9, 0.5, 0.3], sol: [0.1, 0.085, 0.08], couleurSoleil: [1.0, 0.55, 0.28],
    intensiteSoleil: 1.1, ambiance: 0.5, nuages: 0.55, exposition: 1.2, lueur: 1.0,
  },
};

export function creerCiel(renderer) {
  const u = {
    uSoleil: { value: new THREE.Vector3(0, 1, 0) }, uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
    uSol: { value: new THREE.Color() }, uCouleurSoleil: { value: new THREE.Color() }, uNuages: { value: 1 }, uDisque: { value: 1 }, uTemps: { value: 0 },
  };
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 24),
    new THREE.ShaderMaterial({
      uniforms: u, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; vec4 p = viewMatrix * vec4(position * 50.0, 0.0); gl_Position = (projectionMatrix * vec4(p.xyz, 1.0)).xyww; }',   // au fond, quel que soit le plan proche de la caméra
      fragmentShader: `${CIEL_GLSL} varying vec3 vDir; void main() { gl_FragColor = vec4(ciel(normalize(vDir)), 1.0); }`,
    }),
  );
  dome.frustumCulled = false;
  dome.renderOrder = -10;

  // Lumière ambiante : le ciel lui-même, flouté par Three.js (sans le disque du soleil, que la lumière directe apporte déjà).
  const pmrem = new THREE.PMREMGenerator(renderer);
  const sceneCiel = new THREE.Scene();
  const domeAmbiant = new THREE.Mesh(dome.geometry, dome.material);
  domeAmbiant.frustumCulled = false;
  sceneCiel.add(domeAmbiant);
  let cible = null;
  const ambiante = () => {
    u.uDisque.value = 0;
    const suivant = pmrem.fromScene(sceneCiel, 0, 0.1, 100);
    u.uDisque.value = 1;
    if (cible) cible.dispose();
    cible = suivant;
    return cible.texture;
  };
  return { dome, uniformes: u, ambiante };
}
