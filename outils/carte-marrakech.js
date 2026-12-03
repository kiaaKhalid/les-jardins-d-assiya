'use strict';

/*
 * Marrakech en données compactes pour la vue 3D : routes, bâtiments, espaces verts, remparts, repères,
 * et les trajets en voiture de la gare et de l'aéroport jusqu'à l'entrée du domaine.
 * Source : OpenStreetMap (© les contributeurs d'OpenStreetMap, licence ODbL), lue par l'API Overpass.
 *   npm run ville              réutilise les téléchargements rangés dans .cache/osm/
 *   npm run ville -- --frais   retélécharge tout
 * Sortie : frontend/data/ville/ville.json, lignes.bin, batiments.bin, surfaces.bin
 * Repère : celui de la scène 3D (mètres, origine et axes du domaine), posé sur le terrain par « geo.origine »
 * de frontend/data/projet.json.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

const RACINE = path.join(__dirname, '..');
const CACHE = path.join(RACINE, '.cache', 'osm');
const SORTIE = path.join(RACINE, 'frontend', 'data', 'ville');
const EMPRISE = '31.515,-8.105,31.705,-7.885'; // sud, ouest, nord, est : toute la ville, l'aéroport, la Palmeraie, Tassoultant
const SERVEURS = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const b = EMPRISE;
const REQUETES = {
  routes: `[out:json][timeout:240];way[highway](${b});out body geom;`,
  batiments: `[out:json][timeout:240];way[building](${b});out tags geom;`,
  surfaces: `[out:json][timeout:240];(way[landuse](${b});way[natural](${b});way[leisure](${b});way[waterway](${b});way[barrier=city_wall](${b});way[historic=city_wall](${b});way[railway=rail](${b});way[aeroway](${b}););out tags geom;(relation[landuse](${b});relation[natural](${b});relation[leisure](${b}););out body geom;`,
  reperes: `[out:json][timeout:120];(nwr[railway=station](${b});nwr[aeroway~"terminal|aerodrome"](${b});node[place](${b});nwr[tourism~"attraction|museum"][name](${b});nwr[historic][name](${b});nwr[amenity=place_of_worship][name~"Koutoubia|Kutubiyya",i](${b});nwr[leisure~"park|garden"][name](${b}););out tags center;`,
};

// emprise du domaine dans la scène : les murs, puis la voie devant le portail ; la maquette y remplace la carte
const DOMAINE = [{ min: [-13, -38.5], max: [128, 32] }, { min: [-34, -26], max: [-12.7, 55] }];
const AXE_VOIE = -23; // milieu de la chaussée devant le portail
const ENTREE = [[AXE_VOIE, 55], [AXE_VOIE, 0], [-10, 0]]; // le bout de la voie de la maquette, le devant du portail, le portail
const [SUD, OUEST, NORD, EST] = EMPRISE.split(',').map(Number);
const MARGE = 0.003; // degrés : ce qui dépasse de l'emprise est coupé
const dansEmprise = (p) => p.lat > SUD - MARGE && p.lat < NORD + MARGE && p.lon > OUEST - MARGE && p.lon < EST + MARGE;
const borner = (p) => ({ lat: Math.min(NORD + MARGE, Math.max(SUD - MARGE, p.lat)), lon: Math.min(EST + MARGE, Math.max(OUEST - MARGE, p.lon)) });

// classe de chaque voie : largeur et dessin dans la vue, vitesse pour le calcul des trajets
const CLASSES = {
  motorway: 0, trunk: 0, motorway_link: 0, trunk_link: 0, primary: 1, primary_link: 1, secondary: 2, secondary_link: 2,
  tertiary: 3, tertiary_link: 3, residential: 4, unclassified: 4, living_street: 4, road: 4, service: 5, track: 5,
  pedestrian: 6, footway: 6, path: 6,
};
const RAIL = 7, PISTE = 8, TAXI = 9, EAU = 10;
const VITESSES = [70, 50, 45, 40, 28, 15]; // km/h, hors trafic : les durées sont des ordres de grandeur

const SURFACES = { urbain: 0, culture: 1, verger: 2, bois: 3, jardin: 4, cimetiere: 5, sport: 6, tarmac: 7, eau: 8 };
function genreSurface(t) {
  if (t.natural === 'water' || t.leisure === 'swimming_pool' || t.landuse === 'basin') return SURFACES.eau;
  if (t.aeroway === 'apron') return SURFACES.tarmac;
  if (t.leisure === 'pitch' || t.leisure === 'track') return SURFACES.sport;
  if (t.landuse === 'cemetery') return SURFACES.cimetiere;
  if (/^(park|garden|golf_course|common)$/.test(t.leisure) || /^(grass|village_green|meadow|recreation_ground)$/.test(t.landuse) || t.natural === 'grassland') return SURFACES.jardin;
  if (t.landuse === 'forest' || /^(wood|scrub|heath)$/.test(t.natural)) return SURFACES.bois;
  if (t.landuse === 'orchard') return SURFACES.verger;
  if (/^(farmland|farmyard|greenhouse_horticulture)$/.test(t.landuse)) return SURFACES.culture;
  if (/^(residential|commercial|retail|industrial)$/.test(t.landuse)) return SURFACES.urbain;
  return -1;
}

// repères montrés sur la ville : le lieu est cherché par son nom dans les données téléchargées
const REPERES = [
  { id: 'gare', nom: 'Gare de Marrakech', si: (t, n) => t.railway === 'station' && /Marrakech/i.test(n) },
  { id: 'aeroport', nom: 'Aéroport Marrakech-Ménara', si: (t, n) => t.aeroway === 'terminal' && /1/.test(n) },
  { id: 'jemaa', nom: 'Place Jemaa el-Fna', si: (t, n) => t.tourism === 'attraction' && /Jemaa el-Fna/i.test(n) },
  { id: 'koutoubia', nom: 'Koutoubia', si: (t, n) => t.amenity === 'place_of_worship' && /Koutoubia/i.test(n) },
  { id: 'majorelle', nom: 'Jardin Majorelle', si: (t, n) => /Jardin Majorelle/i.test(n) },
  { id: 'bahia', nom: 'Palais Bahia', si: (t, n) => /Palais Bahia/i.test(n) },
  { id: 'agdal', nom: 'Jardins de l’Agdal', si: (t, n) => t.leisure === 'park' && /Agdal/i.test(n) },
  { id: 'gueliz', nom: 'Guéliz', si: (t, n) => t.place === 'suburb' && /Gu[ée]liz/i.test(n) },
  { id: 'hivernage', nom: 'L’Hivernage', si: (t, n) => !!t.place && /Hivernage/i.test(n) },
  { id: 'medina', nom: 'Médina', si: (t, n) => t.place === 'suburb' && /M[ée]dina/i.test(n) },
  { id: 'palmeraie', nom: 'La Palmeraie', si: (t, n) => t.tourism === 'attraction' && /Palmeraie/i.test(n) },
];

async function telecharger(nom, frais) {
  const fichier = path.join(CACHE, `${nom}.json`);
  if (!frais && fs.existsSync(fichier)) return JSON.parse(fs.readFileSync(fichier, 'utf8'));
  for (const serveur of SERVEURS) {
    try {
      const r = await fetch(serveur, { method: 'POST', headers: { 'User-Agent': 'carte-locale/1.0' }, body: new URLSearchParams({ data: REQUETES[nom] }), signal: AbortSignal.timeout(300000) });
      const texte = await r.text();
      const json = JSON.parse(texte); // un serveur en panne répond une page d'erreur : on passe au suivant
      fs.mkdirSync(CACHE, { recursive: true });
      fs.writeFileSync(fichier, texte);
      console.log(`[ville] ${nom} : ${json.elements.length} éléments (${serveur})`);
      return json;
    } catch (e) {
      console.warn(`[ville] ${nom} : ${serveur} ne répond pas (${e.message})`);
    }
  }
  throw new Error(`Téléchargement impossible : ${nom}`);
}

/** Simplifie une ligne (Douglas-Peucker) : retire les points à moins de « tol » mètres de la ligne. */
function simplifier(pts, tol) {
  if (pts.length < 3) return pts;
  const garde = new Uint8Array(pts.length);
  garde[0] = garde[pts.length - 1] = 1;
  const pile = [[0, pts.length - 1]];
  while (pile.length) {
    const [a, c] = pile.pop();
    const [ax, az] = pts[a], dx = pts[c][0] - ax, dz = pts[c][1] - az, l2 = dx * dx + dz * dz;
    let pire = -1, dmax = tol * tol;
    for (let i = a + 1; i < c; i++) {
      const px = pts[i][0] - ax, pz = pts[i][1] - az;
      const k = l2 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / l2)) : 0;
      const d = (px - k * dx) ** 2 + (pz - k * dz) ** 2;
      if (d > dmax) { dmax = d; pire = i; }
    }
    if (pire > 0) { garde[pire] = 1; pile.push([a, pire], [pire, c]); }
  }
  return pts.filter((_, i) => garde[i]);
}

const aire = (p) => { let s = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; s += p[i][0] * q[1] - q[0] * p[i][1]; } return s / 2; };
const dansDomaine = ([x, z]) => DOMAINE.some((d) => x > d.min[0] && x < d.max[0] && z > d.min[1] && z < d.max[1]);
/** Point où le segment dehors → dedans touche le bord du domaine (recherche par moitiés, au centimètre). */
function bord(dehors, dedans) {
  let a = dehors, c = dedans;
  for (let i = 0; i < 16; i++) { const m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2]; if (dansDomaine(m)) c = m; else a = m; }
  // aux deux bouts de la voie de la maquette, la piste de la carte (tracée à quelques mètres près) se raccorde à son axe
  const v = DOMAINE[1];
  return a[0] > v.min[0] && a[0] < v.max[0] && (Math.abs(a[1] - v.max[1]) < 0.05 || Math.abs(a[1] - v.min[1]) < 0.05) ? [AXE_VOIE, a[1]] : a;
}
const hasard = (n) => { let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/** Anneaux extérieurs d'une relation multipolygone : les tronçons sont recousus bout à bout. */
function anneaux(relation) {
  const reste = relation.members.filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry.slice());
  const cle = (p) => `${p.lat},${p.lon}`, faits = [];
  while (reste.length) {
    let a = reste.pop(), bouge = true;
    while (bouge && cle(a[0]) !== cle(a[a.length - 1])) {
      bouge = false;
      for (let i = 0; i < reste.length; i++) {
        const r = reste[i];
        if (cle(r[0]) === cle(a[a.length - 1])) a = a.concat(r.slice(1));
        else if (cle(r[r.length - 1]) === cle(a[a.length - 1])) a = a.concat(r.slice(0, -1).reverse());
        else continue;
        reste.splice(i, 1); bouge = true; break;
      }
    }
    if (a.length > 3 && cle(a[0]) === cle(a[a.length - 1])) faits.push(a);
  }
  return faits;
}

/** Plus court trajet en temps (Dijkstra) dans le graphe des voies carrossables. */
function trajet(graphe, depart, arrivee) {
  const { voisins, n } = graphe;
  const temps = new Float64Array(n).fill(Infinity), avant = new Int32Array(n).fill(-1);
  const tas = [[0, depart]];
  temps[depart] = 0;
  const monter = (i) => { while (i) { const p = (i - 1) >> 1; if (tas[p][0] <= tas[i][0]) break; [tas[p], tas[i]] = [tas[i], tas[p]]; i = p; } };
  const descendre = () => { let i = 0; for (;;) { let m = i; const g = 2 * i + 1, d = g + 1; if (g < tas.length && tas[g][0] < tas[m][0]) m = g; if (d < tas.length && tas[d][0] < tas[m][0]) m = d; if (m === i) break; [tas[m], tas[i]] = [tas[i], tas[m]]; i = m; } };
  while (tas.length) {
    const [t, u] = tas[0];
    const fin = tas.pop();
    if (tas.length) { tas[0] = fin; descendre(); }
    if (t > temps[u]) continue;
    if (u === arrivee) break;
    for (const [v, dt] of voisins[u] || []) {
      if (t + dt < temps[v]) { temps[v] = t + dt; avant[v] = u; tas.push([t + dt, v]); monter(tas.length - 1); }
    }
  }
  assert(Number.isFinite(temps[arrivee]), 'aucun trajet trouvé');
  const chemin = [];
  for (let u = arrivee; u !== -1; u = avant[u]) chemin.push(u);
  return { noeuds: chemin.reverse(), secondes: temps[arrivee] };
}

async function principal() {
  const frais = process.argv.includes('--frais');
  const projetFichier = path.join(RACINE, 'frontend', 'data', 'projet.json');
  const geo = JSON.parse(fs.readFileSync(projetFichier, 'utf8')).geo.origine;
  assert(geo && Number.isFinite(geo.latitude) && Number.isFinite(geo.cap), 'geo.origine manque dans projet.json');

  // mètres par degré à cette latitude (ellipsoïde WGS 84), puis rotation vers les axes de la scène
  const rad = Math.PI / 180, phi = geo.latitude * rad;
  const KY = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const KX = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);
  const S = Math.sin(geo.cap * rad), C = Math.cos(geo.cap * rad);
  const versScene = (p) => { const e = (p.lon - geo.longitude) * KX, n = (p.lat - geo.latitude) * KY; return [e * S + n * C, e * C - n * S]; };

  const [routes, batiments, surfaces, reperes] = [await telecharger('routes', frais), await telecharger('batiments', frais), await telecharger('surfaces', frais), await telecharger('reperes', frais)];
  const dateDonnees = (routes.osm3s && routes.osm3s.timestamp_osm_base || '').slice(0, 10);

  // --- voies : dessin et graphe des trajets
  const lignes = []; // { c: classe, p: [[x, z]…] }
  const indice = new Map(), X = [], Z = [], voisins = [], carrossable = [];
  const noeud = (id, p) => { let i = indice.get(id); if (i === undefined) { i = X.length; indice.set(id, i); X.push(p[0]); Z.push(p[1]); } return i; };
  for (const w of routes.elements) {
    const t = w.tags || {}, c = CLASSES[t.highway];
    if (c === undefined || t.area === 'yes' || !w.geometry) continue;
    const pts = w.geometry.map(versScene);
    // dans le domaine, la maquette porte ses propres voies : la carte s'arrête à son bord ; hors de l'emprise, elle est coupée
    let morceau = [];
    for (let i = 0; i < pts.length; i++) {
      const dedans = dansDomaine(pts[i]);
      if (dedans || !dansEmprise(w.geometry[i])) {
        if (dedans && morceau.length) morceau.push(bord(pts[i - 1], pts[i]));
        if (morceau.length > 1) lignes.push({ c, p: morceau });
        morceau = [];
      } else {
        if (i && !morceau.length && dansDomaine(pts[i - 1])) morceau.push(bord(pts[i], pts[i - 1]));
        morceau.push(pts[i]);
      }
    }
    if (morceau.length > 1) lignes.push({ c, p: morceau });
    if (c > 5 || t.motor_vehicle === 'no' || t.access === 'no') continue;
    const prive = t.access === 'private' || t.access === 'customers' ? 8 : 1; // voies privées : seulement faute de mieux
    const sens = t.oneway === '-1' ? -1 : (t.oneway === 'yes' || t.junction === 'roundabout' || t.junction === 'circular' || t.highway === 'motorway') ? 1 : 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const u = noeud(w.nodes[i], pts[i]), v = noeud(w.nodes[i + 1], pts[i + 1]);
      const dt = Math.hypot(pts[i][0] - pts[i + 1][0], pts[i][1] - pts[i + 1][1]) / (VITESSES[c] / 3.6) * prive;
      if (sens >= 0) (voisins[u] = voisins[u] || []).push([v, dt]);
      if (sens <= 0) (voisins[v] = voisins[v] || []).push([u, dt]);
      if (prive === 1) carrossable[u] = carrossable[v] = true;
    }
  }
  const graphe = { voisins, n: X.length };
  const plusProche = ([x, z]) => { let m = -1, d = Infinity; for (let i = 0; i < X.length; i++) { if (!carrossable[i]) continue; const e = (X[i] - x) ** 2 + (Z[i] - z) ** 2; if (e < d) { d = e; m = i; } } return m; };

  // --- voies ferrées, pistes de l'aéroport, oueds et canaux
  for (const w of surfaces.elements) {
    const t = w.tags || {};
    const c = t.railway === 'rail' ? RAIL : t.aeroway === 'runway' ? PISTE : t.aeroway === 'taxiway' ? TAXI : t.waterway ? EAU : -1;
    if (c < 0 || w.type !== 'way' || !w.geometry) continue;
    let morceau = [];
    for (const g of w.geometry) {
      if (dansEmprise(g)) { morceau.push(versScene(g)); continue; }
      if (morceau.length > 1) lignes.push({ c, p: morceau });
      morceau = [];
    }
    if (morceau.length > 1) lignes.push({ c, p: morceau });
  }

  // --- repères
  const lieux = [];
  for (const r of REPERES) {
    const e = reperes.elements.find((x) => { const t = x.tags || {}; return r.si(t, `${t.name || ''} ${t['name:fr'] || ''}`); });
    assert(e, `repère introuvable dans les données : ${r.nom}`);
    const [x, z] = versScene(e.center || e);
    lieux.push({ id: r.id, nom: r.nom, x: Math.round(x), z: Math.round(z) });
  }

  // --- trajets jusqu'au portail
  const arrivee = plusProche(ENTREE[1]);
  const trajets = [['gare', 'Depuis la gare'], ['aeroport', 'Depuis l’aéroport']].map(([id, nom]) => {
    const lieu = lieux.find((l) => l.id === id);
    const { noeuds, secondes } = trajet(graphe, plusProche([lieu.x, lieu.z]), arrivee);
    let pts = noeuds.map((i) => [X[i], Z[i]]);
    const sortie = pts.findIndex(dansDomaine); // la fin se fait sur la voie de la maquette, jusqu'au portail
    if (sortie > 0) pts = pts.slice(0, sortie);
    pts.push(...ENTREE);
    pts = simplifier(pts, 0.8);
    let m = 0;
    for (let i = 1; i < pts.length; i++) m += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return { id, nom, depart: lieu.nom, km: Math.round(m / 100) / 10, minutes: Math.round(secondes / 60), points: pts.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]) };
  });

  // --- bâtiments (et remparts de la médina, en murs épais)
  const bats = []; // { p, h, g } g : 0 bâtiment, 1 rempart
  for (const w of batiments.elements) {
    const t = w.tags || {};
    if (!w.geometry || w.geometry.length < 4 || !dansEmprise(w.geometry[0])) continue;
    let p = simplifier(w.geometry.map(versScene), 0.3);
    if (p.length > 3 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p = p.slice(0, -1);
    if (p.length < 3 || p.length > 250) continue;
    const a = aire(p);
    if (Math.abs(a) < 12) continue;
    if (a < 0) p.reverse(); // sens direct : le site en déduit la face extérieure des murs
    const cx = p.reduce((s, q) => s + q[0], 0) / p.length, cz = p.reduce((s, q) => s + q[1], 0) / p.length;
    if (dansDomaine([cx, cz])) continue;
    // hauteur : celle de la carte si elle y est ; sinon estimée d'après l'emprise et le type (décor, pas un relevé)
    const r = hasard(w.id), s = Math.abs(a);
    let h = parseFloat(t.height) || (parseFloat(t['building:levels']) * 3.1 + 0.6) || 0;
    if (!h) {
      if (/^(roof|gazebo|shed|greenhouse|service)$/.test(t.building)) h = 3;
      else if (t.building === 'apartments') h = 13 + 3.1 * Math.floor(r * 2);
      else if (/^(house|detached|terrace)$/.test(t.building)) h = 6.6;
      else if (s < 40) h = 3.3;
      else if (s < 450) h = 6.6 + 3.1 * Math.floor(r * 2.3);
      else if (s < 3000) h = 9.7 + 3.1 * Math.floor(r * 2);
      else h = 11 + 4 * r;
    }
    bats.push({ p, h: Math.min(60, Math.max(2.5, h)), g: 0, cx, cz });
  }
  for (const w of surfaces.elements) {
    const t = w.tags || {};
    if (w.type !== 'way' || !w.geometry || (t.barrier !== 'city_wall' && t.historic !== 'city_wall')) continue;
    const pts = simplifier(w.geometry.map(versScene), 0.5);
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1], l = Math.hypot(bx - ax, bz - az);
      if (l < 0.5) continue;
      const nx = -(bz - az) / l * 1.1, nz = (bx - ax) / l * 1.1, ex = (bx - ax) / l * 0.6, ez = (bz - az) / l * 0.6;
      let p = [[ax - ex + nx, az - ez + nz], [bx + ex + nx, bz + ez + nz], [bx + ex - nx, bz + ez - nz], [ax - ex - nx, az - ez - nz]];
      if (aire(p) < 0) p.reverse();
      bats.push({ p, h: 8.5, g: 1, cx: (ax + bx) / 2, cz: (az + bz) / 2 });
    }
  }

  // --- surfaces
  const surfs = [];
  for (const w of surfaces.elements) {
    const g = genreSurface(w.tags || {});
    if (g < 0) continue;
    const contours = w.type === 'relation' ? anneaux(w) : (w.geometry && w.geometry.length > 3 ? [w.geometry] : []);
    for (const contour of contours) {
      let p = simplifier(contour.map((x) => versScene(borner(x))), g === SURFACES.eau ? 0.4 : 2);
      if (p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p = p.slice(0, -1); else if (w.type === 'way') continue; // ligne ouverte
      const a = Math.abs(aire(p));
      if (p.length < 3 || a < (g === SURFACES.eau ? 12 : 150)) continue;
      const cx = p.reduce((s, q) => s + q[0], 0) / p.length, cz = p.reduce((s, q) => s + q[1], 0) / p.length;
      if (dansDomaine([cx, cz])) continue;
      surfs.push({ g, p, a });
    }
  }
  surfs.sort((u, v) => u.g - v.g || v.a - u.a); // dessin dans l'ordre : les grandes d'abord, l'eau en dernier

  // --- emprise, unité de quantification
  let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  const voir = ([x, z]) => { if (x < min[0]) min[0] = x; if (z < min[1]) min[1] = z; if (x > max[0]) max[0] = x; if (z > max[1]) max[1] = z; };
  for (const l of lignes) l.p = simplifier(l.p, l.c >= RAIL ? 1 : 1.2);
  lignes.forEach((l) => l.p.forEach(voir)); surfs.forEach((s) => s.p.forEach(voir)); bats.forEach((x) => x.p.forEach(voir));
  const centre = [Math.round((min[0] + max[0]) / 2), Math.round((min[1] + max[1]) / 2)];
  const unite = Math.ceil(Math.max(max[0] - min[0], max[1] - min[1]) / 2 / 32000 * 20) / 20; // mètres par pas (entiers 16 bits)
  const q = (v, c) => Math.round((v - c) / unite);

  fs.mkdirSync(SORTIE, { recursive: true });
  const ecrire = (nom, morceaux) => { const tout = Buffer.concat(morceaux); fs.writeFileSync(path.join(SORTIE, nom), tout); return tout.length; };

  // lignes.bin : classe (u8), vide (u8), n (u16), puis n × (x, z) en i16
  const mLignes = [];
  let nLignes = 0;
  for (const l of lignes) {
    for (let i = 0; i < l.p.length; i += 65000) { // sécurité : une ligne tient dans un compteur 16 bits
      const p = l.p.slice(i, i + 65001);
      if (p.length < 2) continue;
      const t = Buffer.alloc(4 + p.length * 4);
      t.writeUInt8(l.c, 0); t.writeUInt16LE(p.length, 2);
      p.forEach(([x, z], k) => { t.writeInt16LE(q(x, centre[0]), 4 + k * 4); t.writeInt16LE(q(z, centre[1]), 6 + k * 4); });
      mLignes.push(t); nLignes++;
    }
  }
  const oLignes = ecrire('lignes.bin', mLignes);

  // surfaces.bin : genre (u8), vide (u8), n (u16), puis n × (x, z) en i16
  const mSurfs = surfs.filter((s) => s.p.length < 65000).map((s) => {
    const t = Buffer.alloc(4 + s.p.length * 4);
    t.writeUInt8(s.g, 0); t.writeUInt16LE(s.p.length, 2);
    s.p.forEach(([x, z], k) => { t.writeInt16LE(q(x, centre[0]), 4 + k * 4); t.writeInt16LE(q(z, centre[1]), 6 + k * 4); });
    return t;
  });
  const oSurfs = ecrire('surfaces.bin', mSurfs);

  // batiments.bin, rangé par tuile d'un kilomètre : n (u8), hauteur en quarts de mètre (u8), genre (u8), teinte (u8),
  // puis n × (x, z) en i16, en pas de 5 cm depuis le centre de la tuile
  const TUILE = 1000, PAS = 0.05;
  const parTuile = new Map();
  for (const x of bats) {
    const col = Math.floor((x.cx - min[0]) / TUILE), lig = Math.floor((x.cz - min[1]) / TUILE), cle = `${col},${lig}`;
    if (!parTuile.has(cle)) parTuile.set(cle, { col, lig, liste: [] });
    parTuile.get(cle).liste.push(x);
  }
  const mBats = [], tuiles = [];
  let decalage = 0, nBats = 0, k = 0;
  for (const t of parTuile.values()) {
    const ox = min[0] + (t.col + 0.5) * TUILE, oz = min[1] + (t.lig + 0.5) * TUILE;
    const debut = decalage;
    for (const x of t.liste) {
      const pts = x.p.map(([px, pz]) => [Math.round((px - ox) / PAS), Math.round((pz - oz) / PAS)]);
      if (pts.some(([px, pz]) => Math.abs(px) > 32767 || Math.abs(pz) > 32767)) continue;
      const tampon = Buffer.alloc(4 + pts.length * 4);
      tampon.writeUInt8(pts.length, 0); tampon.writeUInt8(Math.round(x.h * 4), 1); tampon.writeUInt8(x.g, 2); tampon.writeUInt8(Math.floor(hasard(k++) * 256), 3);
      pts.forEach(([px, pz], i) => { tampon.writeInt16LE(px, 4 + i * 4); tampon.writeInt16LE(pz, 6 + i * 4); });
      mBats.push(tampon); decalage += tampon.length; nBats++;
    }
    if (decalage > debut) tuiles.push([Math.round(ox), Math.round(oz), debut, decalage - debut]);
  }
  const oBats = ecrire('batiments.bin', mBats);

  // --- abords du domaine : ce que le décor planté doit éviter (voies et bâtiments réels à moins de 600 m)
  const pres = ([x, z]) => Math.hypot(x - 62, z) < 600;
  const proches = { voies: [], batiments: [] };
  for (const l of lignes) {
    if (l.c > 6) continue;
    for (let i = 0; i + 1 < l.p.length; i++) if (pres(l.p[i]) || pres(l.p[i + 1])) proches.voies.push([...l.p[i], ...l.p[i + 1]].map(Math.round));
  }
  for (const x of bats) if (pres([x.cx, x.cz])) proches.batiments.push([Math.round(x.cx), Math.round(x.cz), Math.ceil(Math.max(...x.p.map(([px, pz]) => Math.hypot(px - x.cx, pz - x.cz))))]);

  const ville = {
    source: 'OpenStreetMap',
    attribution: '© les contributeurs d’OpenStreetMap',
    licence: 'ODbL',
    donnees: dateDonnees,
    note: 'Fichier généré par « npm run ville » : ne pas le modifier à la main. Hauteurs des bâtiments estimées quand la carte ne les donne pas ; durées des trajets hors trafic.',
    emprise: { min: min.map(Math.floor), max: max.map(Math.ceil) },
    centre, unite,
    lignes: { fichier: 'lignes.bin', n: nLignes },
    surfaces: { fichier: 'surfaces.bin', n: mSurfs.length, genres: Object.keys(SURFACES) },
    batiments: { fichier: 'batiments.bin', n: nBats, pas: PAS, tuiles },
    reperes: lieux,
    trajets,
    proches,
  };
  const oVille = Buffer.byteLength(JSON.stringify(ville));
  fs.writeFileSync(path.join(SORTIE, 'ville.json'), JSON.stringify(ville));

  // --- vérifications : un résultat incohérent arrête l'outil au lieu de publier une carte fausse
  for (const t of trajets) {
    assert(t.km > 8 && t.km < 25, `trajet ${t.id} : ${t.km} km, hors de l'ordre de grandeur attendu`);
    assert(t.minutes > 8 && t.minutes < 60, `trajet ${t.id} : ${t.minutes} min`);
    const fin = t.points[t.points.length - 1];
    assert(fin[0] === ENTREE[2][0] && fin[1] === ENTREE[2][1], `trajet ${t.id} : n'arrive pas au portail`);
  }
  assert(nBats > 50000 && nLignes > 10000 && mSurfs.length > 1000, 'données incomplètes');
  const Ko = (o) => `${Math.round(o / 1024)} Ko`;
  console.log(`[ville] données du ${dateDonnees} · unité ${unite} m · emprise ${ville.emprise.min} → ${ville.emprise.max}`);
  console.log(`[ville] ${nLignes} lignes (${Ko(oLignes)}), ${nBats} bâtiments en ${tuiles.length} tuiles (${Ko(oBats)}), ${mSurfs.length} surfaces (${Ko(oSurfs)}), ville.json ${Ko(oVille)}`);
  for (const t of trajets) console.log(`[ville] ${t.nom} : ${t.km} km, environ ${t.minutes} min, ${t.points.length} points`);
  console.log(`[ville] abords : ${proches.voies.length} tronçons, ${proches.batiments.length} bâtiments`);
}

principal().catch((e) => { console.error(`[ville] ${e.message}`); process.exit(1); });
