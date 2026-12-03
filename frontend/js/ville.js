/* Les Jardins d’Assiya — Marrakech autour du domaine : le sol en photo aérienne (photo.js), les arbres en relief et la
 * circulation (decor.js), l'éclairage des rues le soir et les trajets d'accès. Rues, sols et trajets : données
 * OpenStreetMap préparées par outils/carte-marrakech.js (« npm run ville »), déjà dans le repère de la scène.
 * Si la photo n'arrive pas, la carte dessinée (sols et rues) la remplace. */
import * as THREE from '../vendor/three/three.module.min.js';
import { retoucher } from './matieres.js';
import { creerPhoto } from './photo.js';
import { creerArbres, creerTrafic } from './decor.js';

const lin = (hex) => new THREE.Color(hex);     // teintes écrites en sRGB, converties pour le rendu

// Par classe de ligne (CLASSES dans l'outil) : teinte, demi-largeur (m), demi-largeur minimale (pixels), éclat du soir, opacité gardée vue de très haut.
const LIGNES = [
  /* 0 voie rapide      */ [0x6c6660, 7.5, 1.0, 1.0, 0.85],
  /* 1 route principale */ [0x756e68, 6.0, 0.9, 0.9, 0.8],
  /* 2 secondaire       */ [0x7f7870, 5.0, 0.75, 0.7, 0.7],
  /* 3 tertiaire        */ [0x89827a, 4.0, 0.65, 0.5, 0.55],
  /* 4 rue              */ [0x9b9387, 3.0, 0.55, 0.22, 0],
  /* 5 desserte, piste  */ [0xc8b69a, 1.9, 0.5, 0.04, 0],
  /* 6 voie piétonne    */ [0xd5c5a9, 1.3, 0.5, 0.1, 0],
  /* 7 voie ferrée      */ [0x4e4a47, 1.6, 0.6, 0, 0.5],
  /* 8 piste d'aéroport */ [0x5c5957, 22.5, 0.8, 0.3, 0.9],
  /* 9 voie de roulage  */ [0x6c6865, 9.0, 0.6, 0.1, 0.5],
  /* 10 oued, séguia    */ [0x9db1ab, 2.5, 0.5, 0, 0],
];
const ORDRE = [10, 8, 9, 6, 5, 4, 3, 2, 1, 0, 7];   // du dessous vers le dessus

// Par genre de sol (SURFACES dans l'outil) : teinte vue de loin, opacité.
const SOLS = [
  /* 0 quartier bâti */ [0xd9b9a1, 0.7],
  /* 1 cultures      */ [0x9c9565, 0.85],
  /* 2 verger        */ [0x77814b, 0.92],
  /* 3 bois          */ [0x57713d, 0.94],
  /* 4 jardin, parc  */ [0x6f8f46, 0.94],
  /* 5 cimetière     */ [0xc8c0ad, 0.75],
  /* 6 sport, golf   */ [0x7fa053, 0.94],
  /* 7 tarmac        */ [0x8a8682, 0.96],
  /* 8 eau           */ [0x3d98a5, 1],
];
const TRAJETS = { gare: 0x14a3b8, aeroport: 0x4b5fe0 };

/** Parcourt un fichier de contours : [genre u8][0][n u16] puis n × (x i16, z i16), en pas de « unite » autour de « centre ». */
function* contours(tampon, centre, unite) {
  const v = new DataView(tampon);
  for (let o = 0; o + 4 <= v.byteLength;) {
    const genre = v.getUint8(o), n = v.getUint16(o + 2, true), pts = new Float32Array(n * 2);
    o += 4;
    for (let i = 0; i < n * 2; i += 2, o += 4) { pts[i] = centre[0] + v.getInt16(o, true) * unite; pts[i + 1] = centre[1] + v.getInt16(o + 2, true) * unite; }
    yield { genre, pts };
  }
}

/** Triangles d'un contour à plat [x0, z0, x1, z1…], tous tournés vers le haut. */
function trianguler(pts) {
  const n = pts.length >> 1, faces = [];
  if (n < 3) return faces;
  let signe = 0, convexe = true;
  for (let i = 0; i < n && convexe; i++) {
    const a = 2 * i, b = 2 * ((i + 1) % n), c = 2 * ((i + 2) % n);
    const k = (pts[b] - pts[a]) * (pts[c + 1] - pts[b + 1]) - (pts[b + 1] - pts[a + 1]) * (pts[c] - pts[b]);
    if (k && signe && Math.sign(k) !== signe) convexe = false; else if (k) signe = Math.sign(k);
  }
  if (convexe) for (let i = 1; i < n - 1; i++) faces.push(0, i, i + 1);
  else {
    const p = []; for (let i = 0; i < n; i++) p.push(new THREE.Vector2(pts[2 * i], pts[2 * i + 1]));
    for (const f of THREE.ShapeUtils.triangulateShape(p, [])) faces.push(f[0], f[1], f[2]);
  }
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i] * 2, b = faces[i + 1] * 2, c = faces[i + 2] * 2;
    if ((pts[b + 1] - pts[a + 1]) * (pts[c] - pts[a]) - (pts[b] - pts[a]) * (pts[c + 1] - pts[a + 1]) < 0) { const t = faces[i + 1]; faces[i + 1] = faces[i + 2]; faces[i + 2] = t; }
  }
  return faces;
}

/** Ruban d'une ligne brisée [x0, z0, x1, z1…] : deux sommets par point, que le shader écarte de part et d'autre.
 *  « cote » = écart pour une demi-largeur de 1 (onglet aux coudes, bout carré) ; sa 3e valeur = marque, ou le côté (±1). */
function ruban(pts, y, s, marque) {
  const n = pts.length >> 1;
  if (n < 2) return;
  const base = s.pos.length / 3;
  let parcours = 0, ex = 0, ez = 0;                   // direction du tronçon d'avant
  for (let i = 0; i < n; i++) {
    const x = pts[2 * i], z = pts[2 * i + 1];
    let sx = 0, sz = 0, pas = 0;                      // direction du tronçon d'après
    if (i < n - 1) { sx = pts[2 * i + 2] - x; sz = pts[2 * i + 3] - z; pas = Math.hypot(sx, sz); sx /= pas || 1; sz /= pas || 1; }
    let tx = ex + sx, tz = ez + sz, l = Math.hypot(tx, tz);
    if (l < 1e-3) { tx = sx || ex || 1; tz = sz || ez; l = Math.hypot(tx, tz); }   // demi-tour, ou points confondus
    tx /= l; tz /= l;
    const bout = i === 0 ? -0.5 : i === n - 1 ? 0.5 : 0;
    const k = bout ? 1 : 1 / Math.max(0.5, tx * sx + tz * sz);
    const px = tz * k, pz = -tx * k;
    s.pos.push(x, y, z, x, y, z);
    s.cote.push(px + tx * bout, pz + tz * bout, marque ?? 1, -px + tx * bout, -pz + tz * bout, marque ?? -1);
    if (s.parcours) s.parcours.push(parcours, parcours);
    if (i < n - 1) { const a = base + 2 * i; s.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    parcours += pas; ex = sx; ez = sz;
  }
}
function geometrieRuban(s) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(s.pos, 3));
  g.setAttribute('cote', new THREE.Float32BufferAttribute(s.cote, 3));
  if (s.parcours) g.setAttribute('parcours', new THREE.Float32BufferAttribute(s.parcours, 1));
  g.setIndex(s.idx);
  return g;
}

const BRUIT = /* glsl */`
  float hz(vec2 p) { p = fract(mod(p, 251.0) * vec2(0.1234, 0.4562)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float bz(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hz(i), hz(i + vec2(1.0, 0.0)), f.x), mix(hz(i + vec2(0.0, 1.0)), hz(i + vec2(1.0, 1.0)), f.x), f.y); }`;
// L'ombre des nuages qui passent, la même sur la photo et sur les arbres. Elle s'efface près du domaine, dont les matières ne la reçoivent pas.
const NUAGES = /* glsl */`
  uniform float uTemps;
  uniform float uOmbre;
  float ombreNuages(vec2 p) {
    vec2 q = p * 0.0011 + uTemps * vec2(0.011, 0.004);
    float n = 0.55 * bz(q) + 0.3 * bz(q * 2.1 + 7.3) + 0.15 * bz(q * 4.7 + 2.9);
    return 1.0 - uOmbre * smoothstep(0.5, 0.68, n) * smoothstep(350.0, 1100.0, length(p - vec2(60.0, 0.0)));
  }`;
const A_PLAT = (s) => s.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);');   // tout est posé au sol : pas besoin de normales dans le fichier

/** Construit la ville. V = data/ville/ville.json ; lueur et temps = les réglages partagés des matières du domaine ;
 *  source = geo.photo de projet.json (la photo aérienne), ou rien pour s'en passer ; nuages = la part de ciel couverte ;
 *  voiture = les maillages d'une voiture (voir creerTrafic) ; exclu(x, z) = vrai là où aucun arbre ne doit être planté. */
export async function creerVille(V, { tactile = false, lueur = { value: 0 }, temps = { value: 0 }, source = null, anisotropie = 1, nuages = { value: 0 }, voiture = null, exclu } = {}) {
  const lire = (f) => fetch(`data/ville/${f}`).then((r) => { if (!r.ok) throw new Error(f); return r.arrayBuffer(); });
  const [tLignes, tSols] = await Promise.all([lire(V.lignes.fichier), lire(V.surfaces.fichier)]);
  const ombre = { value: 0 }, partage = { glsl: BRUIT + NUAGES, uniformes: { uTemps: temps, uOmbre: ombre } };
  const photo = source && V.geo ? creerPhoto(source, V.geo, { tactile, anisotropie, ...partage, arbres: creerArbres({ tactile, temps, ...partage, exclu }) }) : null;
  const sousPhoto = { value: 0 };      // 1 quand la photo couvre le sol : la carte dessinée s'efface, les rues ne gardent que leur éclairage du soir
  const groupe = new THREE.Group();
  groupe.name = 'Marrakech';
  const pixel = { value: 0.001 };      // mètres couverts par un pixel, à un mètre de la caméra
  const brume = { value: 0.0017 };
  const calque = (m, rang, decalage) => { Object.assign(m, { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 * decalage }); return rang; };
  const poser = (g, m, rang) => { const o = new THREE.Mesh(g, m); o.renderOrder = rang; o.frustumCulled = false; o.matrixAutoUpdate = false; groupe.add(o); return o; };

  // ------------------------------------------------------------------ sols : quartiers, cultures, vergers, jardins, eau
  let sols, voies, trafic = null;
  {
    const pos = [], coul = [], genres = [], idx = [], c = new THREE.Color();
    for (const { genre, pts } of contours(tSols, V.centre, V.unite)) {
      const base = pos.length / 3, [teinte, opacite] = SOLS[genre] || SOLS[0];
      c.set(teinte);
      for (let i = 0; i < pts.length; i += 2) { pos.push(pts[i], genre === 8 ? -0.02 : -0.035, pts[i + 1]); coul.push(c.r, c.g, c.b, opacite); genres.push(genre); }
      for (const f of trianguler(pts)) idx.push(base + f);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(coul, 4));
    g.setAttribute('genre', new THREE.Float32BufferAttribute(genres, 1));
    g.setIndex(idx);
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    const rang = calque(m, -8, 1);
    retoucher(m, 'sols', (s) => {
      s.vertexShader = 'attribute float genre;\nvarying float vGenre;\nvarying vec2 vSol;\n' + A_PLAT(s.vertexShader).replace('#include <begin_vertex>', '#include <begin_vertex>\n vGenre = genre; vSol = position.xz;');
      s.fragmentShader = `varying float vGenre;\nvarying vec2 vSol;\n${BRUIT}\n` + s.fragmentShader.replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        float pas = max(fwidth(vSol.x), fwidth(vSol.y));                       // mètres couverts par un pixel
        diffuseColor.rgb *= 0.86 + 0.28 * bz(vSol * 0.011);
        if (vGenre > 0.5 && vGenre < 1.5) {                                     // cultures : un damier de parcelles
          vec2 q = vec2(vSol.x * 0.94 + vSol.y * 0.34, vSol.y * 0.94 - vSol.x * 0.34) / vec2(70.0, 115.0);
          float t = hz(floor(q));
          vec3 champ = t < 0.38 ? vec3(0.47, 0.33, 0.18) : mix(vec3(0.2, 0.26, 0.08), vec3(0.5, 0.43, 0.17), fract(t * 7.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, champ, 0.6 * clamp(2.0 - pas / 28.0, 0.0, 1.0));
        }
        if (vGenre > 1.5 && vGenre < 4.5) {                                     // vergers, bois, jardins : la tache sombre de chaque arbre
          float maille = vGenre < 2.5 ? 8.5 : (vGenre < 3.5 ? 6.0 : 11.0);
          vec2 g = vSol / maille, id = floor(g);
          vec2 f = fract(g) - 0.5 - (vec2(hz(id), hz(id + 37.0)) - 0.5) * (vGenre < 2.5 ? 0.25 : 0.6);
          float arbre = smoothstep(0.36, 0.2, length(f)) * step(0.12, hz(id + 91.0));
          diffuseColor.rgb *= mix(1.0, mix(1.2, 0.56, arbre), clamp(1.6 - pas / (maille * 0.28), 0.0, 1.0));
        }
        if (vGenre < 7.5) diffuseColor.a *= smoothstep(45.0, 260.0, length(vViewPosition));   // de près, le sol garde sa matière`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n if (vGenre > 7.5) roughnessFactor = 0.4;');
    });
    sols = poser(g, m, rang);
  }

  // ------------------------------------------------------------------ voies : jamais plus fines qu'un trait net, même vues de très haut
  {
    const parClasse = LIGNES.map(() => []);
    for (const { genre, pts } of contours(tLignes, V.centre, V.unite)) if (parClasse[genre]) parClasse[genre].push(pts);
    const s = { pos: [], cote: [], idx: [] };
    for (const classe of ORDRE) for (const pts of parClasse[classe]) ruban(pts, 0.012, s, classe);
    const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
    const rang = calque(m, -7, 2);
    retoucher(m, 'voies', (sh) => {
      Object.assign(sh.uniforms, { uPixel: pixel, uLueur: lueur, uPhoto: sousPhoto, uLigne: { value: LIGNES.map((l) => new THREE.Vector4(l[1], l[2], l[3], l[4])) }, uTeinte: { value: LIGNES.map((l) => lin(l[0])) } });
      sh.vertexShader = `attribute vec3 cote;\nuniform float uPixel;\nuniform vec4 uLigne[${LIGNES.length}];\nuniform vec3 uTeinte[${LIGNES.length}];\nvarying vec3 vTeinte;\nvarying vec2 vTrait;\n` +
        A_PLAT(sh.vertexShader).replace('#include <begin_vertex>', /* glsl */`vec3 transformed = vec3(position);
        {
          int c = int(cote.z + 0.5);
          vec4 l = uLigne[c];
          float mini = l.y * max(-(modelViewMatrix * vec4(position, 1.0)).z, 0.0) * uPixel;
          transformed.xz += cote.xy * max(l.x, mini);
          vTeinte = uTeinte[c];
          vTrait = vec2(max(l.w, min(1.0, l.x / max(mini, 1e-5))), l.z);       // plus fine qu'un pixel : le trait pâlit au lieu de scintiller
        }`);
      sh.fragmentShader = 'uniform float uLueur;\nuniform float uPhoto;\nvarying vec3 vTeinte;\nvarying vec2 vTrait;\n' + sh.fragmentShader
        // sur la photo, la rue n'est que son éclairage du soir : un trait lumineux vu de loin, un voile chaud sur la chaussée vue de près
        .replace('#include <color_fragment>', 'diffuseColor = vec4(vTeinte, vTrait.x * mix(1.0, uLueur * mix(0.3, 1.0, smoothstep(150.0, 1600.0, length(vViewPosition))), uPhoto));')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance = vec3(1.0, 0.56, 0.22) * (vTrait.y * uLueur * 1.5);');   // l'éclairage public, le soir
    });
    voies = poser(geometrieRuban(s), m, rang);
    if (voiture) { trafic = creerTrafic(parClasse.slice(0, 5).flatMap((l, classe) => l.map((pts) => ({ pts, classe }))), voiture, { tactile, lueur }); groupe.add(trafic.groupe); }
  }
  if (photo) groupe.add(photo.verger);

  // ------------------------------------------------------------------ trajets d'accès : un ruban lumineux, des tirets qui avancent vers le domaine
  const trajets = V.trajets.map((t) => {
    const s = { pos: [], cote: [], idx: [], parcours: [] };
    ruban(t.points.flat(), 0.3, s);
    const m = new THREE.ShaderMaterial({
      uniforms: { uPixel: pixel, uTemps: temps, uBrume: brume, uCouleur: { value: lin(TRAJETS[t.id] || 0x14a3b8) }, uVif: { value: 1 } },
      vertexShader: /* glsl */`attribute vec3 cote; attribute float parcours; uniform float uPixel; uniform float uVif;
        varying float vBord; varying float vParcours; varying float vPixel; varying float vLoin;
        void main() {
          vec4 v = modelViewMatrix * vec4(position, 1.0);
          vPixel = max(-v.z, 0.0) * uPixel; vLoin = -v.z;
          vec3 p = position; p.xz += cote.xy * max(1.1, mix(2.6, 4.4, uVif) * vPixel);
          vBord = cote.z; vParcours = parcours;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */`uniform vec3 uCouleur; uniform float uTemps; uniform float uVif; uniform float uBrume;
        varying float vBord; varying float vParcours; varying float vPixel; varying float vLoin;
        void main() {
          float b = abs(vBord), fin = fwidth(vBord);
          float periode = 30.0 * exp2(floor(log2(max(vPixel, 0.4)) + 0.5));
          float d = fract(vParcours / periode - uTemps * 0.55);
          float tiret = smoothstep(0.0, 0.1, d) * (1.0 - smoothstep(0.4, 0.5, d));
          vec3 c = mix(mix(uCouleur, vec3(1.0), 0.5 * tiret * uVif), vec3(1.0, 0.98, 0.94), smoothstep(0.58 - fin, 0.58 + fin, b));
          float brouillard = exp(-uBrume * uBrume * vLoin * vLoin * 0.3) * smoothstep(22.0, 110.0, vLoin);   // à pied, le ruban s'efface sous la caméra
          gl_FragColor = vec4(c, (1.0 - smoothstep(1.0 - fin * 1.5, 1.0, b)) * mix(0.6, 1.0, uVif) * brouillard);
        }`,
    });
    const objet = poser(geometrieRuban(s), m, calque(m, -4, 4));
    return { id: t.id, objet, vif: m.uniforms.uVif };
  });
  /** Met un trajet en avant (les autres s'effacent) ; sans identifiant, tous sont montrés. */
  function choisir(id) {
    for (const t of trajets) { const oui = !id || t.id === id; t.vif.value = oui ? 1 : 0; t.objet.renderOrder = oui ? -3 : -4; }
  }

  /** À chaque image : largeur des traits, brume, ombre des nuages, circulation, et les tuiles de la photo.
   *  dt = secondes écoulées ; cible = le point que regarde la caméra. */
  function image(camera, hauteurPixels, densite, dt, cible) {
    pixel.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / hauteurPixels;
    brume.value = densite;
    ombre.value = 0.3 * nuages.value * (1 - 0.75 * lueur.value);
    if (trafic) trafic.image(dt, camera, cible);
    if (!photo) return;
    photo.image(camera, pixel.value, densite);
    sousPhoto.value = photo.pret() ? 1 : 0;
    sols.visible = !sousPhoto.value;
    voies.visible = !sousPhoto.value || lueur.value > 0.01;
  }

  return { groupe, photo, image, choisir, sousPhoto: () => sousPhoto.value === 1 };
}
