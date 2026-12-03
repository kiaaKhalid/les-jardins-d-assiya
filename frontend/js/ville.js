/* Les Jardins d’Assiya — Marrakech autour du domaine : sols, voies, bâtiments, remparts et trajets d'accès.
 * Données OpenStreetMap préparées par outils/carte-marrakech.js (« npm run ville »), déjà dans le repère de la scène.
 * Tout est dessiné par le calcul, sans image satellite : rien ne pixellise, de la rue à la ville entière. */
import * as THREE from '../vendor/three/three.module.min.js';
import { retoucher } from './matieres.js';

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
// Marrakech, « la ville rouge » : enduits ocre rose, toits-terrasses clairs, remparts de pisé.
const TONS = [0xd9a987, 0xcf9a78, 0xe1b697, 0xc98f6f, 0xdcbda2, 0xd4a27e].map(lin);
const REMPART = lin(0xb26f4b);
const TRAJETS = { gare: 0x14a3b8, aeroport: 0x4b5fe0 };

// rend la main à l'affichage entre deux tranches de calcul (un minuteur attendrait une seconde dans un onglet caché)
const canal = new MessageChannel();
const souffler = () => new Promise((r) => { canal.port1.onmessage = r; canal.port2.postMessage(0); });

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
const A_PLAT = (s) => s.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);');   // tout est posé au sol : pas besoin de normales dans le fichier

/** Les bâtiments d'une tuile : [n u8][hauteur × 4 u8][genre u8][teinte u8] puis n × (x i16, z i16), en pas de 5 cm autour du centre. */
function tuile(vue, debut, longueur) {
  const fin = debut + longueur;
  let sommets = 0;
  for (let o = debut; o < fin; o += 4 + vue.getUint8(o) * 4) sommets += vue.getUint8(o) * 2;
  const pos = new Int16Array(sommets * 3), coul = new Uint8Array(sommets * 4), idx = [], c = new THREE.Color();
  let k = 0;
  for (let o = debut; o < fin;) {
    const n = vue.getUint8(o), h4 = vue.getUint8(o + 1), h = h4 * 5, genre = vue.getUint8(o + 2), teinte = vue.getUint8(o + 3), pts = new Array(n * 2);
    o += 4;
    for (let i = 0; i < n * 2; i += 2, o += 4) { pts[i] = vue.getInt16(o, true); pts[i + 1] = vue.getInt16(o + 2, true); }
    let aire = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) aire += pts[2 * j] * pts[2 * i + 1] - pts[2 * i] * pts[2 * j + 1];
    if (aire < 0) for (let i = 0, j = n - 1; i < j; i++, j--) for (const d of [0, 1]) { const t = pts[2 * i + d]; pts[2 * i + d] = pts[2 * j + d]; pts[2 * j + d] = t; }
    c.copy(genre === 1 ? REMPART : TONS[teinte % TONS.length]).multiplyScalar(0.88 + 0.24 * (teinte >> 3) / 31);
    const r = Math.min(255, c.r * 255), v = Math.min(255, c.g * 255), b = Math.min(255, c.b * 255);
    for (let i = 0; i < n; i++) {
      const bas = (k + i) * 3, haut = (k + n + i) * 3, cb = (k + i) * 4, ch = (k + n + i) * 4, j = (i + 1) % n;
      pos[bas] = pos[haut] = pts[2 * i]; pos[bas + 2] = pos[haut + 2] = pts[2 * i + 1]; pos[haut + 1] = h;
      coul[cb] = coul[ch] = r; coul[cb + 1] = coul[ch + 1] = v; coul[cb + 2] = coul[ch + 2] = b;
      coul[cb + 3] = coul[ch + 3] = genre === 1 ? 0 : h4;                 // la hauteur (× 4), pour caler les étages ; 0 = rempart, sans fenêtres
      idx.push(k + i, k + n + j, k + j, k + i, k + n + i, k + n + j);      // mur, tourné vers le dehors
    }
    for (const f of trianguler(pts)) idx.push(k + n + f);                  // toit
    k += 2 * n;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(coul, 4, true));
  g.setIndex(new THREE.BufferAttribute(sommets > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  g.computeBoundingSphere();
  return g;
}

/** Construit la ville. V = data/ville/ville.json ; lueur et temps = les réglages partagés des matières du domaine. */
export async function creerVille(V, { tactile = false, lueur = { value: 0 }, temps = { value: 0 } } = {}) {
  const lire = (f) => fetch(`data/ville/${f}`).then((r) => { if (!r.ok) throw new Error(f); return r.arrayBuffer(); });
  const [tLignes, tSols, tBati] = await Promise.all([lire(V.lignes.fichier), lire(V.surfaces.fichier), lire(V.batiments.fichier)]);
  const groupe = new THREE.Group();
  groupe.name = 'Marrakech';
  const pixel = { value: 0.001 };      // mètres couverts par un pixel, à un mètre de la caméra
  const brume = { value: 0.0017 };
  const calque = (m, rang, decalage) => { Object.assign(m, { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 * decalage }); return rang; };
  const poser = (g, m, rang) => { const o = new THREE.Mesh(g, m); o.renderOrder = rang; o.frustumCulled = false; o.matrixAutoUpdate = false; groupe.add(o); return o; };

  // ------------------------------------------------------------------ sols : quartiers, cultures, vergers, jardins, eau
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
    poser(g, m, rang);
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
      Object.assign(sh.uniforms, { uPixel: pixel, uLueur: lueur, uLigne: { value: LIGNES.map((l) => new THREE.Vector4(l[1], l[2], l[3], l[4])) }, uTeinte: { value: LIGNES.map((l) => lin(l[0])) } });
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
      sh.fragmentShader = 'uniform float uLueur;\nvarying vec3 vTeinte;\nvarying vec2 vTrait;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', 'diffuseColor = vec4(vTeinte, vTrait.x);')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance = vec3(1.0, 0.56, 0.22) * (vTrait.y * uLueur * 1.5);');   // l'éclairage public, le soir
    });
    poser(geometrieRuban(s), m, rang);
  }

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

  // ------------------------------------------------------------------ bâtiments et remparts, par tuiles d'un kilomètre
  const mur = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.96, metalness: 0 });
  retoucher(mur, 'bati', (s) => {
    s.uniforms.uLueur = lueur;
    s.vertexShader = 'varying float vHaut;\nvarying vec3 vMonde;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n vHaut = position.y * ${V.batiments.pas.toFixed(3)}; vMonde = (modelMatrix * vec4(position, 1.0)).xyz;`);
    s.fragmentShader = `uniform float uLueur;\nvarying float vHaut;\nvarying vec3 vMonde;\n${BRUIT}\n` + s.fragmentShader
      .replace('#include <color_fragment>', 'float hBati = vColor.a * 63.75;\n diffuseColor.rgb *= vColor.rgb;')       // la 4e valeur de la couleur porte la hauteur, pas une transparence
      .replace('#include <normal_fragment_begin>', /* glsl */`#include <normal_fragment_begin>
        vec3 nMonde = (vec4(normal, 0.0) * viewMatrix).xyz;
        float dessus = step(0.6, nMonde.y);                                        // toit-terrasse, plus clair ; pied des murs, plus sombre
        diffuseColor.rgb = mix(diffuseColor.rgb * mix(0.7, 1.0, smoothstep(0.0, 3.2, vHaut)), mix(diffuseColor.rgb, vec3(0.62, 0.55, 0.47), 0.55), dessus);
        // fenêtres : une trame par étage, qui se fond dans la teinte du mur dès qu'elle serait plus fine que le pixel
        vec2 trame = vec2(dot(vMonde.xz, vec2(-nMonde.z, nMonde.x)) / 2.7, vHaut / (hBati / max(floor(hBati / 3.1 + 0.3), 1.0)));
        vec2 carreau = fract(trame) - 0.5;
        float net = clamp(1.6 - (fwidth(trame.x) + fwidth(trame.y)) * 2.2, 0.0, 1.0) * (1.0 - dessus) * step(2.4, hBati);
        float fenetre = mix(0.17, step(abs(carreau.x), 0.21) * step(abs(carreau.y + 0.04), 0.2), net) * (1.0 - dessus) * step(2.4, hBati);
        float allumee = mix(0.3, step(0.7, hz(floor(trame) + 17.0)), net);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.1, 0.13, 0.16), 0.72 * fenetre);`)
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
        totalEmissiveRadiance += uLueur * (vec3(1.0, 0.55, 0.24) * (0.16 * (1.0 - dessus) * smoothstep(7.0, 0.0, vHaut)) + vec3(1.0, 0.74, 0.42) * (1.5 * fenetre * allumee));`);   // le soir : les rues éclairent le bas des façades, des fenêtres s'allument
  });
  // ombres portées au sol : les mêmes volumes, couchés à l'opposé du soleil ; le pochoir évite d'assombrir deux fois
  const ombre = tactile ? null : new THREE.ShaderMaterial({
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    uniforms: { uSoleil: { value: new THREE.Vector3(0, 1, 0) }, uForce: { value: 0.36 }, uBrume: brume },
    vertexShader: /* glsl */`uniform vec3 uSoleil; varying float vLoin;
      void main() {
        vec4 m = modelMatrix * vec4(position, 1.0);
        m.xz -= uSoleil.xz * (m.y / max(uSoleil.y, 0.26));       // soleil bas : l'ombre s'arrête à quatre fois la hauteur
        m.y = 0.03;
        vec4 v = viewMatrix * m; vLoin = -v.z;
        gl_Position = projectionMatrix * v;
      }`,
    fragmentShader: 'uniform float uForce; uniform float uBrume; varying float vLoin;\n void main() { gl_FragColor = vec4(0.07, 0.05, 0.09, uForce * exp(-uBrume * uBrume * vLoin * vLoin)); }',
  });
  const rangOmbre = ombre ? calque(ombre, -6, 3) : 0;
  const tuiles = V.batiments.tuiles.map(([ox, oz, debut, longueur]) => ({ ox, oz, debut, longueur, mur: null, ombre: null, montree: false }));
  const complet = (async () => {
    const vue = new DataView(tBati), pas = V.batiments.pas;
    let depuis = performance.now();
    for (const t of [...tuiles].sort((a, b) => Math.hypot(a.ox - 62, a.oz) - Math.hypot(b.ox - 62, b.oz))) {      // d'abord le voisinage du domaine
      const g = tuile(vue, t.debut, t.longueur);
      const faire = (m, rang) => { const o = new THREE.Mesh(g, m); o.position.set(t.ox, 0, t.oz); o.scale.setScalar(pas); o.renderOrder = rang; o.visible = false; o.matrixAutoUpdate = false; o.updateMatrix(); groupe.add(o); return o; };
      if (ombre) t.ombre = faire(ombre, rangOmbre);
      t.mur = faire(mur, 0);
      if (performance.now() - depuis > 9) { await souffler(); depuis = performance.now(); }
    }
  })();

  /** À chaque image : largeur des traits, brume, soleil, et les tuiles assez proches pour être vues à travers la brume. */
  function image(camera, hauteurPixels, densite, versSoleil, jour) {
    pixel.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / hauteurPixels;
    brume.value = densite;
    if (ombre) { ombre.uniforms.uSoleil.value.copy(versSoleil); ombre.uniforms.uForce.value = 0.36 * jour; }
    const portee = 2.3 / densite + 800, { x, y, z } = camera.position;
    let quota = 10;                                   // premières apparitions par image : la carte graphique reçoit les tuiles peu à peu
    for (const t of tuiles) {
      if (!t.mur) continue;
      let vue = (t.ox - x) ** 2 + (t.oz - z) ** 2 + y * y < portee * portee;
      if (vue && !t.montree) { if (quota-- > 0) t.montree = true; else vue = false; }
      t.mur.visible = vue;
      if (t.ombre) t.ombre.visible = vue && jour > 0.03;
    }
  }

  return { groupe, image, choisir, complet };
}
