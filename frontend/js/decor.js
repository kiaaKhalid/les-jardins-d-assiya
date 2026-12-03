/* Les Jardins d’Assiya — la vie sur la carte : les arbres en relief, plantés là où la photo aérienne les montre, et la
 * circulation sur les rues d'OpenStreetMap. C'est du décor : la hauteur des arbres est estimée d'après leur couronne,
 * les voitures ne suivent aucun comptage. Tout est léger : un dessin par tuile pour les arbres, quatre pour les voitures. */
import * as THREE from '../vendor/three/three.module.min.js';
import { retoucher } from './matieres.js';
import { reperer } from './reperer.js';

/** Les arbres. temps = l'horloge des matières ; glsl, uniformes = bz() et ombreNuages() de ville.js ;
 *  exclu(x, z) = vrai là où il ne faut rien planter (le domaine a ses propres plantes). */
export function creerArbres({ tactile = false, temps, glsl = '', uniformes = {}, exclu = () => false }) {
  const portee = tactile ? 520 : 900;                  // au-delà, l'arbre de la photo suffit
  const couronne = new THREE.IcosahedronGeometry(1, 1).attributes.position.array, c = new THREE.Color();
  const toile = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), crayon = toile.getContext('2d', { willReadFrequently: true });
  const matiere = retoucher(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), 'arbres', (s) => {
    Object.assign(s.uniforms, uniformes, { uTemps: temps, uPortee: { value: portee } });
    // arbre = x, z, rayon de la couronne, graine ; teinte = couleur, instant de la plantation
    s.vertexShader = 'attribute vec4 arbre;\nattribute vec4 teinte;\nuniform float uTemps;\nuniform float uPortee;\nvarying vec3 vTeinte;\nvarying vec3 vPlace;\nvarying float vHaut;\n' + s.vertexShader
      .replace('#include <beginnormal_vertex>', /* glsl */`float elance = mix(0.62, 1.0, fract(arbre.w * 7.13));           // hauteur de la couronne, pour une largeur de 1
        vec3 objectNormal = normalize(position / vec3(1.0, elance, 1.0));`)
      .replace('#include <begin_vertex>', /* glsl */`
        float bosse = 1.0 + 0.28 * sin(position.x * 3.1 + arbre.w * 40.0) * sin(position.y * 2.7 + arbre.w * 17.0) + 0.16 * sin(position.z * 4.3 + arbre.w * 29.0);   // une couronne irrégulière, différente pour chaque arbre
        float pousse = 1.0 - clamp((uTemps - teinte.w) / 1.4, 0.0, 1.0);                                 // l'arbre sort de terre à son arrivée
        float taille = arbre.z * (1.0 - pousse * pousse) * (1.0 - smoothstep(0.7, 1.0, distance(cameraPosition, vec3(arbre.x, 0.0, arbre.y)) / uPortee));
        vHaut = position.y * 0.5 + 0.5;
        vec3 transformed = vec3(position.x * bosse, (position.y * bosse + 1.0) * elance + 0.25, position.z * bosse) * taille;
        transformed.xz += vec2(sin(uTemps * 1.2 + arbre.w * 60.0), cos(uTemps * 0.9 + arbre.w * 47.0)) * (0.05 * taille * vHaut * vHaut) + arbre.xy;   // le vent
        vTeinte = teinte.rgb; vPlace = transformed;`);
    s.fragmentShader = `varying vec3 vTeinte;\nvarying vec3 vPlace;\nvarying float vHaut;\n${glsl}\n` + s.fragmentShader.replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
      float feuilles = 0.55 * bz(vPlace.xz * 1.9 + vPlace.y * 1.3) + 0.45 * bz(vPlace.xz * 5.7 - vPlace.y * 3.1);
      diffuseColor.rgb = vTeinte * mix(0.42, 1.15, smoothstep(0.0, 0.85, vHaut)) * (0.76 + 0.48 * feuilles) * ombreNuages(vPlace.xz);   // sombre au pied, clair au sommet`)
      .replace('#include <normal_fragment_begin>', /* glsl */`#include <normal_fragment_begin>
      normal = normalize(normal + (vec3(bz(vPlace.xz * 1.6 + vPlace.y), bz(vPlace.zy * 1.6 + 9.0), bz(vPlace.xy * 1.6 + 5.0)) - 0.5) * 0.9);   // des paquets de feuilles, pas une boule lisse`);
  });

  /** Les arbres d'une tuile de la photo (image de 256 pixels, t.coins = ses coins dans la scène) : un seul dessin, ou rien. */
  function planter(image, t) {
    crayon.drawImage(image, 0, 0, 256, 256);
    const a = reperer(crayon.getImageData(0, 0, 256, 256).data, 256), [no, ne, so, se] = t.coins, places = [], teintes = [];
    for (let k = 0; k < a.length; k += 6) {
      const u = a[k] / 256, v = a[k + 1] / 256;
      const x = (no[0] * (1 - u) + ne[0] * u) * (1 - v) + (so[0] * (1 - u) + se[0] * u) * v, z = (no[1] * (1 - u) + ne[1] * u) * (1 - v) + (so[1] * (1 - u) + se[1] * u) * v;
      if (exclu(x, z)) continue;
      const graine = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1, clair = 0.8 + 0.5 * (graine * 7.31 % 1);
      places.push(x, z, a[k + 2] * t.texel, graine);
      // la teinte de la photo, éclaircie : vue du ciel une couronne est presque noire, de côté on voit ses feuilles au soleil
      c.setRGB(a[k + 3] / 255, a[k + 4] / 255, a[k + 5] / 255, THREE.SRGBColorSpace);
      teintes.push((c.r * 1.3 + 0.035) * clair, (c.g * 1.3 + 0.056) * clair, (c.b * 1.3 + 0.021) * clair, temps.value);
    }
    if (!places.length) return null;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(couronne, 3));
    g.setAttribute('arbre', new THREE.InstancedBufferAttribute(new Float32Array(places), 4));
    g.setAttribute('teinte', new THREE.InstancedBufferAttribute(new Float32Array(teintes), 4));
    g.instanceCount = places.length / 4;
    g.boundingSphere = t.boite.getBoundingSphere(new THREE.Sphere());
    g.boundingSphere.radius += 6;
    return Object.assign(new THREE.Mesh(g, matiere), { visible: false, matrixAutoUpdate: false, raycast() {} });
  }
  return { zoom: 17, portee, planter };
}

// Par classe de rue (LIGNES de ville.js, 0 à 4) : allure (m/s), part du trafic par mètre de rue, écart à l'axe (on roule à droite).
const ALLURE = [22, 15, 13, 11, 8], PART = [1, 0.9, 0.7, 0.5, 0.12], ECART = [3.4, 3.2, 1.8, 1.6, 1.5];
const ROBES = [0xf4f4f1, 0xf4f4f1, 0xc9ccd1, 0x8d9299, 0x2b2d31, 0xd9c79a, 0x9b2f2a, 0x2f4d7a];   // blanc deux fois : c'est la plus courante

/** La circulation : des voitures qui suivent les rues proches de ce que regarde la caméra, et passent de l'une à l'autre.
 *  rues = [{ pts: [x0, z0, x1, z1…], classe }] ; pieces = les maillages d'une voiture, l'avant vers +x :
 *  [{ geometry, material, teinte }] (teinte = vrai pour la carrosserie) ; lueur = 0 le jour, 1 le soir. */
export function creerTrafic(rues, pieces, { tactile = false, lueur = { value: 0 } } = {}) {
  const N = tactile ? 40 : 110, RAYON = tactile ? 900 : 1400, groupe = new THREE.Group();
  groupe.name = 'Circulation';
  const bouts = new Map();                              // extrémité de rue → les rues qui s'y rejoignent
  const voies = [];
  for (const { pts, classe } of rues) {
    const n = pts.length / 2, cumul = new Float32Array(n), v = { pts, cumul, classe, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
    for (let i = 0; i < n; i++) {
      if (i) cumul[i] = cumul[i - 1] + Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
      v.x0 = Math.min(v.x0, pts[2 * i]); v.x1 = Math.max(v.x1, pts[2 * i]); v.z0 = Math.min(v.z0, pts[2 * i + 1]); v.z1 = Math.max(v.z1, pts[2 * i + 1]);
    }
    v.long = cumul[n - 1];
    if (n < 2 || v.long < 25) continue;
    voies.push(v);
    for (const fin of [0, 1]) { const cle = `${pts[fin ? 2 * n - 2 : 0]},${pts[fin ? 2 * n - 1 : 1]}`; bouts.set(cle, (bouts.get(cle) || []).concat({ v, fin })); }
  }

  // l'ombre portée sous la voiture : une tache douce, pour qu'elle touche le sol
  const tache = document.createElement('canvas'); tache.width = tache.height = 32;
  { const d = tache.getContext('2d'), g = d.createRadialGradient(16, 16, 2, 16, 16, 16); g.addColorStop(0, '#fff'); g.addColorStop(1, '#000'); d.fillStyle = g; d.fillRect(0, 0, 32, 32); }
  const ombre = { geometry: new THREE.PlaneGeometry(6.4, 3.2).rotateX(-Math.PI / 2).translate(0, 0.03, 0), material: new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: new THREE.CanvasTexture(tache), transparent: true, opacity: 0.55, depthWrite: false }) };
  const corps = [ombre, ...pieces].map(({ geometry, material, teinte }) => {
    const im = new THREE.InstancedMesh(geometry, material, N);
    im.frustumCulled = false;                           // les voitures bougent : on ne recalcule pas leur emprise
    if (teinte) { const c = new THREE.Color(); for (let k = 0; k < N; k++) im.setColorAt(k, c.set(ROBES[k % ROBES.length])); }
    groupe.add(im);
    return im;
  });
  // le soir : phares et feux arrière, deux points de lumière par voiture
  const feux = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 7, map: ombre.material.alphaMap, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  feux.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3));
  feux.geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: N * 6 }, (_, i) => [5, 4.4, 3, 4.5, 0.25, 0.1][i % 6]), 3));
  feux.frustumCulled = false;
  groupe.add(feux);

  const autos = Array.from({ length: N }, () => ({ v: null, s: 0, sens: 1, allure: 0, ne: 0 }));
  const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Vector3(), HAUT = new THREE.Vector3(0, 1, 0);
  let proches = [], total = 0, attente = 0, horloge = 0;
  const engager = (a, v, sens, s) => { Object.assign(a, { v, sens, s, i: sens > 0 ? 0 : v.cumul.length - 2, allure: ALLURE[v.classe] * (0.8 + 0.4 * Math.random()) }); };
  /** Pose la voiture sur une rue proche, tirée au sort au prorata du trafic qu'elle porte. */
  function poser(a) {
    let tirage = Math.random() * total, v = proches[0];
    for (const w of proches) { tirage -= w.long * PART[w.classe]; if (tirage <= 0) { v = w; break; } }
    engager(a, v, Math.random() < 0.5 ? 1 : -1, Math.random() * v.long);
    a.ne = horloge;
  }
  /** Au bout de la rue : la voiture prend une des rues qui s'y rejoignent, sinon elle repart d'ailleurs. */
  function suivre(a) {
    const n = a.v.cumul.length, fin = a.sens > 0 ? n - 1 : 0, suites = (bouts.get(`${a.v.pts[2 * fin]},${a.v.pts[2 * fin + 1]}`) || []).filter((b) => b.v !== a.v);
    if (!suites.length) return poser(a);
    const b = suites[Math.floor(Math.random() * suites.length)];
    engager(a, b.v, b.fin ? -1 : 1, b.fin ? b.v.long : 0);
  }

  /** À chaque image : dt = secondes écoulées, cible = le point que regarde la caméra. */
  function image(dt, camera, cible) {
    horloge += dt; attente -= dt;
    groupe.visible = camera.position.y < 2500 && voies.length > 0;   // de plus haut, une voiture est plus petite qu'un pixel
    if (!groupe.visible) return;
    if (attente <= 0) {
      attente = 0.8; total = 0;
      proches = voies.filter((v) => v.x1 > cible.x - RAYON && v.x0 < cible.x + RAYON && v.z1 > cible.z - RAYON && v.z0 < cible.z + RAYON);
      for (const v of proches) total += v.long * PART[v.classe];
    }
    const pos = feux.geometry.attributes.position;
    for (let k = 0; k < N; k++) {
      const a = autos[k];
      let taille = 0;
      if (proches.length) {
        if (!a.v) poser(a);
        a.s += a.allure * a.sens * dt;
        if (a.s < 0 || a.s > a.v.long) suivre(a);
        const { pts, cumul } = a.v;
        while (a.i < cumul.length - 2 && a.s > cumul[a.i + 1]) a.i++;
        while (a.i > 0 && a.s < cumul[a.i]) a.i--;
        const i = a.i, pas = cumul[i + 1] - cumul[i] || 1, f = (a.s - cumul[i]) / pas;
        const dx = (pts[2 * i + 2] - pts[2 * i]) / pas * a.sens, dz = (pts[2 * i + 3] - pts[2 * i + 1]) / pas * a.sens, ecart = ECART[a.v.classe];
        p.set(pts[2 * i] + (pts[2 * i + 2] - pts[2 * i]) * f - dz * ecart, 0, pts[2 * i + 1] + (pts[2 * i + 3] - pts[2 * i + 1]) * f + dx * ecart);
        if (Math.hypot(p.x - cible.x, p.z - cible.z) > RAYON * 1.3) { a.v = null; }   // trop loin de ce qu'on regarde : elle reviendra près
        else {
          taille = Math.min(1, (horloge - a.ne) / 0.6);
          q.setFromAxisAngle(HAUT, Math.atan2(-dz, dx));
          pos.setXYZ(2 * k, p.x + dx * 2.5, 0.62, p.z + dz * 2.5); pos.setXYZ(2 * k + 1, p.x - dx * 2.5, 0.8, p.z - dz * 2.5);   // juste devant et derrière la carrosserie, qui sinon les cache
        }
      }
      if (!taille) { pos.setXYZ(2 * k, 0, -99, 0); pos.setXYZ(2 * k + 1, 0, -99, 0); }
      m.compose(p, q, e.setScalar(taille));
      for (const im of corps) im.setMatrixAt(k, m);
    }
    for (const im of corps) im.instanceMatrix.needsUpdate = true;
    feux.visible = lueur.value > 0.02;
    feux.material.opacity = lueur.value;
    pos.needsUpdate = true;
  }
  return { groupe, image };
}
