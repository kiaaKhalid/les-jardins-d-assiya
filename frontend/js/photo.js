/* Les Jardins d’Assiya — le sol en photo aérienne, par tuiles : plus la caméra approche, plus les tuiles sont fines,
 * comme sur une carte en ligne. La source se règle dans data/projet.json (geo.photo) : adresse des tuiles {z}/{y}/{x}
 * (Web Mercator, 256 pixels) et mention à afficher. De tout près, un grain calculé garde le sol net. */
import * as THREE from '../vendor/three/three.module.min.js';
import { retoucher, cloner } from './matieres.js';

const NEUVE = 0, DEMANDEE = 1, PRETE = 2, ABSENTE = 3;

/** I = geo.photo de projet.json ; repere = [lon0, lat0, a, b, c, d] de ville.json : x = Δlon·a + Δlat·b, z = Δlon·c + Δlat·d.
 *  bruit = le GLSL de la fonction bz() de ville.js. */
export function creerPhoto(I, [lon0, lat0, a, b, c, d], { tactile = false, anisotropie = 1, bruit = '' } = {}) {
  const zMin = I.zoomMin ?? 8, zMax = I.zoomMax ?? 18, budget = tactile ? 160 : 320;   // tuiles gardées en mémoire
  const groupe = new THREE.Group();
  groupe.name = 'Photo aérienne';
  const versScene = (i, j, z) => {                    // coin de tuile → mètres dans la scène
    const lon = i / 2 ** z * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * j / 2 ** z))) * 180 / Math.PI;
    return [(lon - lon0) * a + (lat - lat0) * b, (lon - lon0) * c + (lat - lat0) * d];
  };
  const point = new THREE.Vector3();
  function tuile(z, x, y) {
    const coins = [versScene(x, y, z), versScene(x + 1, y, z), versScene(x, y + 1, z), versScene(x + 1, y + 1, z)];   // nord-ouest, nord-est, sud-ouest, sud-est
    const boite = new THREE.Box3();
    for (const [px, pz] of coins) boite.expandByPoint(point.set(px, 0, pz));
    return { z, x, y, coins, boite, texel: Math.hypot(coins[1][0] - coins[0][0], coins[1][1] - coins[0][1]) / 256, etat: NEUVE, objet: null, enfants: null, vue: 0 };
  }
  // au départ : neuf grandes tuiles autour du domaine, jusqu'à l'horizon
  const n = 2 ** zMin, cx = Math.floor((lon0 + 180) / 360 * n), cy = Math.floor((1 - Math.asinh(Math.tan(lat0 * Math.PI / 180)) / Math.PI) / 2 * n);
  const racines = [];
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) racines.push(tuile(zMin, cx + i, cy + j));

  const base = retoucher(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), 'photo', (s) => {
    s.vertexShader = 'varying vec2 vSol;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vSol = position.xz;');
    s.fragmentShader = `varying vec2 vSol;\n${bruit}\n` + s.fragmentShader.replace('#include <map_fragment>', /* glsl */`#include <map_fragment>
      float pas = max(fwidth(vSol.x), fwidth(vSol.y));                       // mètres couverts par un pixel
      float pres = 1.0 - smoothstep(0.08, 0.5, pas);                         // plus près que la photo n'est fine
      // de près : les contours de la photo sont renforcés, et un grain de terre remplace le flou
      vec3 autour = (texture2D(map, vMapUv + vec2(0.0039, 0.0)).rgb + texture2D(map, vMapUv - vec2(0.0039, 0.0)).rgb + texture2D(map, vMapUv + vec2(0.0, 0.0039)).rgb + texture2D(map, vMapUv - vec2(0.0, 0.0039)).rgb) * 0.25;
      vec3 net = max(sampledDiffuseColor.rgb + (sampledDiffuseColor.rgb - autour) * (1.1 * pres), 0.0);
      float grain = 0.45 * bz(vSol * 1.7) + 0.35 * bz(vSol * 5.3) + 0.2 * bz(vSol * 17.0);
      net *= mix(1.0, 0.72 + 0.56 * grain, pres);
      diffuseColor.rgb = mix(vec3(dot(net, vec3(0.2126, 0.7152, 0.0722))), net, 1.12) * 1.15;   // un peu plus vif et plus clair : la photo est prise à travers l'atmosphère`);
  });

  let enCours = 0, pretes = 0, image = 0;
  async function charger(t) {
    t.etat = DEMANDEE; enCours++;
    try {
      const r = await fetch(I.url.replace('{z}', t.z).replace('{y}', t.y).replace('{x}', t.x));
      const blob = r.ok ? await r.blob() : null;
      // shortcut: hors de sa couverture la source renvoie une image « pas de photo ici », reconnue à son poids (I.vide) ; à revoir si la source change
      if (!blob || blob.size === I.vide) t.etat = ABSENTE;
      else {
        const carte = new THREE.Texture(await createImageBitmap(blob));
        Object.assign(carte, { colorSpace: THREE.SRGBColorSpace, flipY: false, anisotropy: anisotropie, needsUpdate: true });
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(t.coins.flatMap(([x, z]) => [x, -0.03, z]), 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));   // l'image n'est pas retournée : son haut (le nord) est à v = 0
        g.setIndex([0, 2, 1, 1, 2, 3]);
        const m = cloner(base);
        m.map = carte;
        t.objet = new THREE.Mesh(g, m);
        Object.assign(t.objet, { visible: false, receiveShadow: true, matrixAutoUpdate: false });
        groupe.add(t.objet);
        t.etat = PRETE; pretes++;
      }
    } catch { setTimeout(() => { t.etat = NEUVE; }, 8000); }   // réseau coupé : la tuile sera redemandée
    enCours--;
  }
  function liberer(t) {
    const { geometry, material } = t.objet;
    groupe.remove(t.objet);
    material.map.image.close(); material.map.dispose(); material.dispose(); geometry.dispose();
    t.objet = null; t.etat = NEUVE; pretes--;
  }

  const champ = new THREE.Frustum(), m4 = new THREE.Matrix4(), oeil = new THREE.Vector3(), montrees = [], voulues = [];
  /** Montre la tuile, ou ses quatre filles si elle est trop grossière pour l'écran et qu'elles sont arrivées. */
  function visiter(t, finesse, portee) {
    t.vue = image;
    const loin = t.boite.distanceToPoint(oeil);
    if (t.z < zMax && loin < portee && t.texel > loin * finesse) {
      t.enfants ||= [0, 1, 2, 3].map((k) => tuile(t.z + 1, t.x * 2 + (k & 1), t.y * 2 + (k >> 1)));
      const vues = t.enfants.filter((e) => champ.intersectsBox(e.boite));
      if (vues.every((e) => e.etat === PRETE)) { for (const e of vues) visiter(e, finesse, portee); return; }
      for (const e of vues) if (e.etat === NEUVE) voulues.push([loin, e]);
    }
    t.objet.visible = true; montrees.push(t.objet);
  }
  /** À chaque image : choisit les tuiles à montrer, demande celles qui manquent (les plus proches d'abord), oublie les plus anciennes.
   *  pixel = mètres couverts par un pixel à un mètre de la caméra ; densite = celle de la brume. */
  function imageDe(camera, pixel, densite) {
    image++;
    for (const o of montrees) o.visible = false;
    montrees.length = 0;
    camera.updateMatrixWorld();
    champ.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    oeil.copy(camera.position);
    const finesse = pixel * (tactile ? 2.4 : 1.6), portee = 2.3 / densite + 800;
    for (const r of racines) {
      if (r.etat === NEUVE) charger(r);
      else if (r.etat === PRETE && champ.intersectsBox(r.boite)) visiter(r, finesse, portee);
    }
    voulues.sort((u, v) => u[0] - v[0]);
    for (const [, t] of voulues) { if (enCours >= 8) break; if (t.etat === NEUVE) charger(t); }
    voulues.length = 0;
    if (pretes > budget && image % 90 === 0) {
      const vieilles = [];
      const voir = (t) => { for (const e of t.enfants || []) { voir(e); if (e.etat === PRETE && e.vue < image - 180) vieilles.push(e); } };
      racines.forEach(voir);
      vieilles.sort((u, v) => u.vue - v.vue);
      for (const t of vieilles.slice(0, pretes - budget)) liberer(t);
    }
  }

  return { groupe, image: imageDe, pret: () => racines[4].etat === PRETE, etat: () => ({ pretes, enCours, montrees: montrees.length }) };
}
