/* Les Jardins d’Assiya — la scène 3D : modèles exportés de Blender, lumière du ciel, ombres, eau, végétation.
 * Repère : x le long de la rue, y vers le haut, z en travers (mètres). Voir outils/exporter-blender.py. */
import * as THREE from '../vendor/three/three.module.min.js';
import { OrbitControls } from '../vendor/three/addons/controls/OrbitControls.js';
import { GLTFLoader } from '../vendor/three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from '../vendor/three/addons/loaders/DRACOLoader.js';
import { EffectComposer } from '../vendor/three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from '../vendor/three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from '../vendor/three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../vendor/three/addons/postprocessing/OutputPass.js';
import { creerCiel, AMBIANCES } from './ciel.js';
import { creerMatieres, cloner, retoucher } from './matieres.js';

const CENTRE = new THREE.Vector3(62, 0, 0);          // milieu du domaine
const RAYON = 118;                                   // tout le domaine tient dans ce rayon
const VUE_VILLA = { position: [-11, 25, -45], cible: [10.5, 2.5, -5.5] };     // depuis le jardin, par-dessus les palmiers, dans le repère de la villa
const VUE_COUPE = { position: [10.2, 47, -15.5], cible: [10.2, 2, -5.6] };   // presque à la verticale, pour lire le plan
const doux = (t) => t * t * t * (t * (t * 6 - 15) + 10);

// tirage reproductible : les mêmes plantes ont les mêmes teintes à chaque visite
function tirage(graine) { let s = graine >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

export async function creerScene(canvas, donnees, { progres = () => {}, coupes = { rdc: 3.7, etage: 7.5 }, proches = {} } = {}) {
  const tactile = matchMedia('(pointer: coarse)').matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.NeutralToneMapping;      // garde les teintes du projet (le filmique les délave)
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;               // rien ne bouge : les ombres se calculent à la demande
  renderer.localClippingEnabled = true;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.4, 5000);
  const ciel = creerCiel(renderer);
  ciel.dome.material.allowOverride = false;            // le ciel garde son dessin dans la passe d'occlusion
  scene.add(ciel.dome);
  const matieres = creerMatieres(renderer, ciel.uniformes);
  scene.fog = new THREE.FogExp2(0xbcd3f2, 0.0017);   // la campagne se fond dans l'horizon

  const soleil = new THREE.DirectionalLight(0xffffff, 3);
  soleil.castShadow = true;
  soleil.shadow.mapSize.set(tactile ? 2048 : 4096, tactile ? 2048 : 4096);
  soleil.shadow.bias = -0.0003;
  scene.add(soleil, soleil.target);
  const rebond = new THREE.HemisphereLight(0xfff0d8, 0xd2b890, 0.45);   // lumière renvoyée par les murs clairs et le sol : des ombres chaudes, pas bleues
  scene.add(rebond);
  const directionSoleil = new THREE.Vector3();
  function ombres(centre, rayon) {
    const c = soleil.shadow.camera;
    soleil.target.position.copy(centre);
    soleil.position.copy(centre).addScaledVector(directionSoleil, 400);
    c.left = c.bottom = -rayon; c.right = c.top = rayon; c.near = 50; c.far = 750;
    c.updateProjectionMatrix();
    soleil.shadow.normalBias = rayon / soleil.shadow.mapSize.x * 2.2;
    renderer.shadowMap.needsUpdate = true;
  }

  // ------------------------------------------------------------------ chargement des trois fichiers
  const draco = new DRACOLoader().setDecoderPath('vendor/three/draco/');
  const chargeur = new GLTFLoader().setDRACOLoader(draco);
  // Download fills 90 % of the gauge, weighted by file size; the rest covers building the scene.
  // Behind a compressing CDN e.total is 0, so the sizes written by the exporter stand in for it.
  const NOMS = ['villa', 'site', 'modeles'];
  const attendu = Object.fromEntries(NOMS.map((n) => [n, donnees.octets?.[n] || 1]));
  const totalAttendu = NOMS.reduce((s, n) => s + attendu[n], 0);
  const recu = { villa: 0, site: 0, modeles: 0 };
  const signaler = () => progres(0.9 * NOMS.reduce((s, n) => s + recu[n] * attendu[n], 0) / totalAttendu);
  const lire = (nom) => chargeur.loadAsync(`modeles/${nom}.glb`, (e) => {
    const total = e.total || donnees.octets?.[nom];
    if (total) { recu[nom] = Math.min(e.loaded / total, 0.98); signaler(); }
  }).then((gltf) => { recu[nom] = 1; signaler(); return gltf; });
  const [gVilla, gSite, gModeles] = await Promise.all(NOMS.map(lire));
  progres(0.94);
  await new Promise(requestAnimationFrame);   // let the gauge paint before the synchronous build below
  draco.dispose();

  const maillages = (racine) => { const l = []; racine.updateMatrixWorld(true); racine.traverse((o) => { if (o.isMesh) l.push(o); }); return l; };
  const ombrer = (o, m) => { o.castShadow = !m.sansOmbre; o.receiveShadow = !m.sansOmbre; };

  // le domaine : rue, trottoirs, entrée, aire de jeux
  for (const o of maillages(gSite.scene)) { o.material = matieres.pour(o.material); ombrer(o, o.material); }
  scene.add(gSite.scene);

  // au-delà des murs : un sol de terre jusqu'à l'horizon ; un disque près du domaine, puis un anneau pour la plaine vue de très haut
  const terres = [];
  for (const forme of [new THREE.CircleGeometry(4500, 64), new THREE.RingGeometry(4500, 330000, 64, 6)]) {
    const terre = new THREE.Mesh(forme.rotateX(-Math.PI / 2), matieres.pour({ name: 'Terre_Exterieure' }));
    const uv = forme.attributes.uv, p = forme.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i), p.getZ(i));
    terre.position.set(CENTRE.x, -0.06, 0);
    terre.receiveShadow = true;
    scene.add(terre); terres.push(terre);
  }

  // ------------------------------------------------------------------ les huit villas : un seul dessin par matière
  const VIDE = new THREE.Matrix4().makeScale(0, 0, 0);
  // La rangée sud est le miroir de la rangée nord (chaque parking face à celui d'en face). Three.js ne retourne les faces
  // que pour un objet entier, d'après le signe de sa matrice, jamais copie par copie : les villas en miroir ont donc leur
  // propre dessin, posé dans un repère retourné, où chaque copie redevient une villa droite.
  const RETOURNE = new THREE.Matrix4().makeScale(1, 1, -1);
  const villas = donnees.villas.map((v, i) => {
    const matrice = new THREE.Matrix4().fromArray(v.matrice);
    const local = (p) => new THREE.Vector3(...p).applyMatrix4(matrice);
    const milieu = [(donnees.lot.min[0] + donnees.lot.max[0]) / 2, 0, (donnees.lot.min[1] + donnees.lot.max[1]) / 2];
    return { i, repere: v.repere, matrice, miroir: matrice.determinant() < 0, local, centre: local(milieu), repereHaut: local([10.5, 11.2, -5]) };
  });
  const groupes = [false, true].map((miroir) => villas.filter((v) => v.miroir === miroir)).filter((liste) => liste.length);
  groupes.forEach((liste, g) => liste.forEach((v, k) => Object.assign(v, { g, k })));
  /** Pose la villa v (ou la retire, pose = VIDE) dans le dessin d'une matière. */
  const placer = (p, v, pose) => p.ims[v.g].setMatrixAt(v.k, pose === VIDE ? VIDE : (v.miroir ? RETOURNE.clone().multiply(pose) : pose.clone()).multiply(p.propre));
  const partsVilla = maillages(gVilla.scene).map((o) => {
    const matiere = matieres.pour(o.material);
    const ims = groupes.map((liste) => {
      const im = new THREE.InstancedMesh(o.geometry, matiere, liste.length);
      if (liste[0].miroir) { im.matrixAutoUpdate = false; im.matrix.copy(RETOURNE); im.matrixWorldNeedsUpdate = true; }
      ombrer(im, matiere);
      scene.add(im);
      return im;
    });
    const p = { ims, geometrie: o.geometry, propre: o.matrixWorld.clone(), matiere };
    for (const v of villas) placer(p, v, v.matrice);
    for (const im of ims) im.computeBoundingSphere();
    return p;
  });

  // ------------------------------------------------------------------ végétation et voitures : une instance par plante
  const hasard = tirage(20261203);
  const couleur = new THREE.Color();
  // hors les murs : quelques oliviers, palmiers et touffes posés au hasard (un décor), à l'écart des voies et des bâtiments réels du voisinage
  const alentours = {};
  { const semis = tirage(7), dehors = (x, z) => (x < -44 || x > 158 || Math.abs(z) > 46) && !(x < 0 && Math.abs(z) < 16)
      && !(proches.batiments || []).some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r + 3)
      && !(proches.voies || []).some(([ax, az, bx, bz]) => { const dx = bx - ax, dz = bz - az, t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1); return Math.hypot(x - ax - t * dx, z - az - t * dz) < 7; });
    for (const [nom, combien, taille] of [['Olivier_31', 22, 1.15], ['Olivier_32', 20, 1.35], ['Palmier_Washingtonia_8m', 14, 1], ['Buisson_Dense_41', 46, 1.9], ['Graminee_51', 110, 1.8]]) {
      alentours[nom] = [];
      while (alentours[nom].length < combien) {
        const x = -250 + 640 * semis(), z = -260 + 520 * semis();
        if (!dehors(x, z)) continue;
        const e = taille * (0.75 + 0.6 * semis());
        alentours[nom].push(new THREE.Matrix4().compose(new THREE.Vector3(x, -0.05, z), new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, semis() * 6.283), new THREE.Vector3(e, e, e)));
      }
    } }
  let plantes = 0;
  const vegetal = new THREE.Group();       // caché de très haut : chaque plante y est plus petite qu'un pixel
  scene.add(vegetal);
  for (const noeud of gModeles.scene.children) {
    const nom = noeud.name;
    const poses = (donnees.plantesSite[nom] || []).map((m) => new THREE.Matrix4().fromArray(m)).concat(alentours[nom] || []);
    // dans une villa en miroir, la plante est retournée sur place : à sa position, mais droite (faces dans le bon sens)
    for (const m of donnees.plantesVilla[nom] || []) for (const v of villas) poses.push(v.matrice.clone().multiply(new THREE.Matrix4().fromArray(m)).multiply(v.miroir ? RETOURNE : new THREE.Matrix4()));
    if (!poses.length) continue;
    plantes += poses.length;
    const teintes = poses.map(() => [hasard(), hasard()]);
    for (const o of maillages(noeud)) {
      const matiere = matieres.pour(o.material);
      const im = new THREE.InstancedMesh(o.geometry, matiere, poses.length);
      poses.forEach((m, k) => {
        im.setMatrixAt(k, m);
        const [t, u] = teintes[k];
        if (matiere.teintes) couleur.copy(matiere.teintes[0]).lerp(matiere.teintes[1], 0.25 + 0.6 * t).multiplyScalar(0.9 + 0.25 * u);
        else couleur.setScalar(0.88 + 0.2 * t);
        im.setColorAt(k, couleur);
      });
      im.computeBoundingSphere();
      ombrer(im, matiere);
      vegetal.add(im);
    }
  }

  // ------------------------------------------------------------------ rendu : occlusion ambiante, halo des lumières, tons filmiques
  const cible = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: tactile || devicePixelRatio >= 1.75 ? 2 : 4 });   // écran dense : deux échantillons suffisent, et l'image reste fine
  const composer = new EffectComposer(renderer, cible);
  composer.addPass(new RenderPass(scene, camera));
  const gtao = tactile ? null : new GTAOPass(scene, camera, 1, 1);
  if (gtao) {
    gtao.updateGtaoMaterial({ radius: 0.75, distanceExponent: 1.2, thickness: 1.2, scale: 1.15, samples: 12, distanceFallOff: 1, screenSpaceRadius: false });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, radiusExponent: 1.4, rings: 2, samples: 12 });
    gtao.blendIntensity = 0.95;
    // les calques de la ville sont à plat, sans profondeur : ils s'effacent le temps de la passe d'occlusion (la photo du sol, elle, y reste)
    const montrerVille = (oui) => ({ enabled: true, needsSwap: false, clear: false, renderToScreen: false, setSize() {}, dispose() {}, render() { if (ville) ville.groupe.visible = oui; } });
    composer.addPass(montrerVille(false));
    composer.addPass(gtao);
    composer.addPass(montrerVille(true));
  }
  const halo = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.12, 0.55, 1.0);
  { const regler = halo.setSize.bind(halo); halo.setSize = (l, h) => regler(l / 2, h / 2); }   // un halo est flou : moitié moins de pixels lui suffisent
  composer.addPass(halo);
  composer.addPass(new OutputPass());

  let ratio = Math.min(devicePixelRatio || 1, tactile ? 1.5 : 2);
  function taille() {
    const l = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setPixelRatio(ratio); renderer.setSize(l, h, false);
    composer.setPixelRatio(ratio); composer.setSize(l, h);
    camera.aspect = l / h; camera.updateProjectionMatrix();
    decaler();
  }
  function decaler() {
    const l = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    if (marge.x || marge.y) camera.setViewOffset(l, h, marge.x, marge.y, l, h); else camera.clearViewOffset();
  }
  new ResizeObserver(taille).observe(canvas);

  // ------------------------------------------------------------------ ambiances : jour, soir
  const etat = {};
  const CLES = ['zenith', 'horizon', 'sol', 'couleurSoleil', 'soleil'];
  const valeurs = (nom) => ({ ...AMBIANCES[nom], soleil: AMBIANCES[nom].soleil || donnees.soleil });
  function appliquer() {
    const u = ciel.uniformes;
    u.uZenith.value.setRGB(...etat.zenith); u.uHorizon.value.setRGB(...etat.horizon); u.uSol.value.setRGB(...etat.sol);
    u.uCouleurSoleil.value.setRGB(...etat.couleurSoleil); u.uNuages.value = etat.nuages;
    directionSoleil.set(...etat.soleil).normalize(); u.uSoleil.value.copy(directionSoleil);
    soleil.color.setRGB(...etat.couleurSoleil); soleil.intensity = etat.intensiteSoleil;
    scene.fog.color.setRGB(...etat.horizon);          // la brume a la teinte de l'horizon : le sol lointain s'y fond sans couture
    renderer.toneMappingExposure = etat.exposition;
    scene.environmentIntensity = etat.ambiance * 0.85; rebond.intensity = 0.5 * etat.ambiance * (1 - 0.6 * etat.lueur);
    halo.strength = 0.12 + 0.3 * etat.lueur;
    matieres.reglerLueur(etat.lueur);
    for (const [o, c] of clips) if (o.reglerLueur) c.emissiveIntensity = o.emissiveIntensity;
  }
  function eclairer() { scene.environment = ciel.ambiante(); ombres(foyer.centre, foyer.rayon); }
  const foyer = { centre: CENTRE.clone(), rayon: RAYON };
  const clips = new Map();
  let fondu = null, ambianceActive = 'jour';
  function ambiance(nom, duree = 1.4) {
    ambianceActive = nom;
    const a = { ...etat }, b = valeurs(nom);
    fondu = { a, b, t: 0, duree, pas: 0 };
    if (!duree) { Object.assign(etat, structuredClone(b)); appliquer(); eclairer(); fondu = null; }
  }
  Object.assign(etat, structuredClone(valeurs('jour')));

  // ------------------------------------------------------------------ caméra : orbite libre et trajets doux
  const controles = new OrbitControls(camera, canvas);
  Object.assign(controles, { enableDamping: true, dampingFactor: 0.07, maxPolarAngle: Math.PI * 0.492, minDistance: 3, maxDistance: 420, zoomSpeed: 0.8, rotateSpeed: 0.55, enabled: false });
  let trajet = null, ronde = true;
  const fovPour = (fov) => {        // les vues sont réglées pour un écran 16:9 : sur un écran étroit, on garde la même largeur de champ
    const h = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * 16 / 9);
    // le plafond de 78° évite la déformation sur écran étroit ; une vue réglée plus large (l'entrée, grand angle du rendu) garde le sien
    return Math.min(Math.max(78, fov), Math.max(fov, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(h / 2) / camera.aspect))));
  };
  function aller(position, cibleVue, fov = 40, duree = 1.8) {
    ronde = false;
    const p = new THREE.Vector3(...position), c = new THREE.Vector3(...cibleVue);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) duree = 0;
    trajet = { p0: camera.position.clone(), c0: controles.target.clone(), f0: camera.fov, p, c, f: fovPour(fov), t: 0, duree };
    if (!duree) avancerTrajet(1);
  }
  function avancerTrajet(dt) {
    const j = trajet;
    j.t = j.duree ? Math.min(1, j.t + dt / j.duree) : 1;
    const k = doux(j.t);
    camera.position.lerpVectors(j.p0, j.p, k);
    camera.position.y += Math.sin(Math.PI * k) * Math.min(18, j.p0.distanceTo(j.p) * 0.08);   // le trajet s'élève un peu : on survole au lieu de traverser
    controles.target.lerpVectors(j.c0, j.c, k);
    camera.fov = j.f0 + (j.f - j.f0) * k; camera.updateProjectionMatrix();
    if (j.t >= 1) trajet = null;
  }
  const vues = Object.fromEntries(donnees.vues.map((v) => [v.nom, v]));
  const allerVue = (nom, duree) => { const v = vues[nom]; if (v) aller(v.position, v.cible, v.fov, duree); };
  /** Recule la caméra jusqu'à voir tous les points [x, z], de biais, le nord en haut. */
  function cadrer(points, duree = 2.6) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const f = Math.tan(THREE.MathUtils.degToRad(fovPour(40)) / 2), pente = 1.1;
    // sur téléphone, le volet du bas et l'en-tête ne laissent qu'une bande de l'écran
    const libre = Math.max(0.2, 1 - (marge.bas + marge.haut) / (canvas.clientHeight || innerHeight));
    const d = Math.hypot(x1 - x0, z1 - z0) / 2 / Math.sin(Math.atan(Math.min(f * libre, f * camera.aspect)));
    aller([(x0 + x1) / 2 + d * Math.cos(pente), d * Math.sin(pente), (z0 + z1) / 2], [(x0 + x1) / 2, 0, (z0 + z1) / 2], 40, duree);
  }
  /** Survole un trajet [[x, z]…] d'un bout à l'autre, la caméra derrière le point qui avance, puis se pose sur la vue d'arrivée. */
  function suivre(points, duree = 26, arrivee = 'Entree') {
    if (!duree || matchMedia('(prefers-reduced-motion: reduce)').matches) return allerVue(arrivee, 0);
    const cumul = [0];
    for (let i = 1; i < points.length; i++) cumul.push(cumul[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    ronde = false;
    trajet = { suivi: true, points, cumul, t: 0, duree, arrivee, cap: null, p0: camera.position.clone(), c0: controles.target.clone(), f0: camera.fov };
  }
  const surTrajet = (j, s, v) => {
    const { points, cumul } = j;
    s = THREE.MathUtils.clamp(s, 0, cumul[cumul.length - 1]);
    let i = 1; while (i < cumul.length - 1 && cumul[i] < s) i++;
    const k = (s - cumul[i - 1]) / (cumul[i] - cumul[i - 1] || 1);
    return v.set(points[i - 1][0] + (points[i][0] - points[i - 1][0]) * k, 0, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * k);
  };
  const ici = new THREE.Vector3(), devant = new THREE.Vector3(), derriere = new THREE.Vector3();
  function avancerSuivi(dt) {
    const j = trajet, total = j.cumul[j.cumul.length - 1];
    j.t = Math.min(1, j.t + dt / j.duree);
    const s = total * j.t * j.t * (3 - 2 * j.t);
    const haut = Math.sin(Math.PI / 2 * Math.min(1, Math.min(j.t, 1 - j.t) * 5));      // on décolle, on croise, on redescend vers le portail
    surTrajet(j, s, ici); surTrajet(j, s + 120 + 260 * haut, devant); surTrajet(j, s - 120 - 260 * haut, derriere);
    devant.sub(derriere).normalize();
    if (!j.cap) j.cap = devant.clone(); else j.cap.lerp(devant, 1 - Math.exp(-dt * 1.6)).normalize();   // le cap suit la route sans à-coups
    const recul = 70 + 720 * haut, depart = doux(Math.min(1, j.t * j.duree / 2));
    derriere.copy(ici).addScaledVector(j.cap, -recul); derriere.y = 34 + 500 * haut;
    devant.copy(ici).addScaledVector(j.cap, recul * 0.2); devant.y = 2;
    camera.position.lerpVectors(j.p0, derriere, depart);
    controles.target.lerpVectors(j.c0, devant, depart);
    camera.fov = j.f0 + (fovPour(40) - j.f0) * depart; camera.updateProjectionMatrix();
    if (j.t >= 1) { trajet = null; allerVue(j.arrivee, 2.6); }
  }

  // ------------------------------------------------------------------ Marrakech : la carte autour du domaine, chargée à la demande
  let ville = null, ouverture = null;
  /** Charge la ville (une seule fois) et l'ajoute à la scène ; V = data/ville/ville.json, source = geo.photo de projet.json. */
  function ouvrirVille(V, source) {
    const voiture = maillages(gModeles.scene.getObjectByName('Voiture_Blanche')).map((o) => ({ geometry: o.geometry, material: matieres.pour(o.material), teinte: /carrosserie/.test(o.material.name) }));
    const exclu = (x, z) => x > -46 && x < 160 && Math.abs(z) < 47.5;                // dans ses murs, le domaine a ses propres plantes
    ouverture ||= import('./ville.js').then(({ creerVille }) => creerVille(V, { tactile, lueur: matieres.lueur, temps: matieres.temps, nuages: ciel.uniformes.uNuages, source, voiture, exclu, anisotropie: Math.min(tactile ? 4 : 16, renderer.capabilities.getMaxAnisotropy()) })).then((v) => {
      ville = v; scene.add(v.groupe);
      if (v.photo) scene.add(v.photo.groupe);
      Object.assign(controles, { maxDistance: 45000, maxTargetRadius: 17000 });      // on peut reculer jusqu'à voir toute la ville, sans la quitter
      controles.cursor.set(V.centre[0], 0, V.centre[1]);
      return v;
    }).catch((e) => { ouverture = null; throw e; });
    return ouverture;
  }

  // ------------------------------------------------------------------ une villa : survol, choix, coupe par niveau
  const zones = villas.map((v) => {
    const { min, max } = donnees.lot, z = new THREE.Mesh(new THREE.BoxGeometry(max[0] - min[0], 9, max[1] - min[1]));
    z.position.set((min[0] + max[0]) / 2, 4.5, (min[1] + max[1]) / 2).applyMatrix4(v.matrice);
    z.updateMatrixWorld(); z.villa = v;
    return z;
  });
  // liseré du lot survolé ou choisi
  const contour = (() => {
    const { min, max } = donnees.lot, e = 0.22, f = new THREE.Shape();
    f.moveTo(min[0], min[1]); f.lineTo(max[0], min[1]); f.lineTo(max[0], max[1]); f.lineTo(min[0], max[1]); f.closePath();
    const t = new THREE.Path();
    t.moveTo(min[0] + e, min[1] + e); t.lineTo(min[0] + e, max[1] - e); t.lineTo(max[0] - e, max[1] - e); t.lineTo(max[0] - e, min[1] + e); t.closePath();
    f.holes.push(t);
    const m = new THREE.Mesh(new THREE.ShapeGeometry(f).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xfff4dc, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    m.matrixAutoUpdate = false; m.visible = false; m.renderOrder = 5;
    scene.add(m);
    return m;
  })();
  const poserContour = (v) => { contour.visible = !!v; if (v) { contour.matrix.copy(v.matrice).multiply(new THREE.Matrix4().makeTranslation(0, 0.5, 0)); contour.matrixWorldNeedsUpdate = true; } };

  let choisie = null, survolee = null, niveau = null, copie = null;
  const plan = new THREE.Plane(new THREE.Vector3(0, -1, 0), 100);
  const ecoute = { villa: () => {}, survol: () => {}, image: () => {} };
  const rayon = new THREE.Raycaster(), souris = new THREE.Vector2();
  function sous(e) {
    const r = canvas.getBoundingClientRect();
    souris.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    rayon.setFromCamera(souris, camera);
    const t = rayon.intersectObjects(zones, false)[0];
    return t ? t.object.villa : null;
  }
  let appui = null;
  canvas.addEventListener('pointerdown', (e) => { appui = [e.clientX, e.clientY]; ronde = false; if (trajet && trajet.suivi) trajet = null; });   // toucher la vue reprend la main sur le survol
  canvas.addEventListener('pointermove', (e) => {
    if (!controles.enabled || e.pointerType === 'touch') return;
    const v = sous(e);
    if (v === survolee) return;
    survolee = v; canvas.style.cursor = v && v !== choisie ? 'pointer' : '';
    poserContour(v || choisie); ecoute.survol(v);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!controles.enabled || !appui || Math.hypot(e.clientX - appui[0], e.clientY - appui[1]) > 6) return;   // un glissement tourne la vue, il ne choisit rien
    const v = sous(e);
    if (v && v !== choisie) ecoute.villa(v);
  });

  function coupe(n) {
    niveau = n;
    // la villa choisie quitte le dessin commun : sa copie seule est coupée
    if (copie) { scene.remove(copie); copie = null; }
    for (const p of partsVilla) for (const v of villas) placer(p, v, n && v === choisie ? VIDE : v.matrice);
    for (const p of partsVilla) for (const im of p.ims) im.instanceMatrix.needsUpdate = true;
    if (gtao) gtao.normalMaterial.clippingPlanes = n ? [plan] : null;
    if (n && choisie) {
      plan.constant = coupes[n];
      copie = new THREE.Group();
      copie.matrixAutoUpdate = false; copie.matrix.copy(choisie.matrice); copie.matrixWorldNeedsUpdate = true;
      for (const p of partsVilla) {
        if (!clips.has(p.matiere)) {
          let c = p.matiere;
          if (!c.isShaderMaterial) {
            c = cloner(p.matiere);
            c.clippingPlanes = [plan]; c.clipShadows = true;
            if (!c.transparent) retoucher(c, 'poche', (s) => {       // l'intérieur des murs coupés : un aplat sombre, comme sur un plan
              s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n if (!gl_FrontFacing) gl_FragColor = vec4(0.035, 0.032, 0.03, 1.0);');
            });
          }
          clips.set(p.matiere, c);
        }
        const m = new THREE.Mesh(p.geometrie, clips.get(p.matiere));
        m.matrixAutoUpdate = false; m.matrix.copy(p.propre);
        ombrer(m, p.matiere);
        copie.add(m);
      }
      scene.add(copie);
    }
    renderer.shadowMap.needsUpdate = true;
  }

  /** Choisit une villa (la caméra s'en approche) ou aucune ; bouger = false laisse la caméra où elle est. */
  function choisir(v, bouger = true) {
    if (niveau) coupe(null);
    choisie = v; poserContour(v);
    if (!v) {
      Object.assign(foyer, { centre: CENTRE.clone(), rayon: RAYON });
      if (bouger) allerVue('Aerienne');
    } else {
      Object.assign(foyer, { centre: v.centre.clone(), rayon: 34 });
      aller(v.local(VUE_VILLA.position).toArray(), v.local(VUE_VILLA.cible).toArray(), 40);
    }
    ombres(foyer.centre, foyer.rayon);
  }
  function niveauVilla(n) {
    if (!choisie) return;
    coupe(n);
    const vue = n ? VUE_COUPE : VUE_VILLA;
    aller(choisie.local(vue.position).toArray(), choisie.local(vue.cible).toArray(), n ? 34 : 40, 1.5);
  }

  // ------------------------------------------------------------------ boucle d'images
  const horloge = new THREE.Clock();
  const projete = new THREE.Vector3();
  /** Position à l'écran (pixels CSS) d'un point de la scène ; null s'il est derrière la caméra. */
  function ecran(p) {
    projete.copy(p).project(camera);
    if (projete.z > 1 || projete.z < -1) return null;
    return [(projete.x + 1) / 2 * canvas.clientWidth, (1 - projete.y) / 2 * canvas.clientHeight];
  }
  let enPause = false, lenteur = 0, images = 0, fenetres = 0, lentes = 0, fige = false, allege = false;
  const plancher = Math.min(ratio, tactile ? 1 : 1.5);   // sur un écran dense, en dessous de 1,5 la photo du sol devient floue
  const marge = { droite: 0, bas: 0, haut: 0, x: 0, y: 0 };
  function image(instant, vr, pas) {
    const dt = pas ?? Math.min(horloge.getDelta(), 0.1);
    if (enPause) return;
    matieres.temps.value += dt; ciel.uniformes.uTemps.value += dt;
    if (fondu) {
      const f = fondu; f.t = Math.min(1, f.t + dt / f.duree);
      const k = doux(f.t);
      for (const c of Object.keys(f.b)) {
        if (CLES.includes(c)) etat[c] = f.a[c].map((x, i) => x + (f.b[c][i] - x) * k);
        else if (typeof f.b[c] === 'number') etat[c] = f.a[c] + (f.b[c] - f.a[c]) * k;
      }
      appliquer();
      if (f.t >= 1 || ++f.pas % 8 === 0) eclairer();    // la lumière ambiante suit le ciel, par paliers
      if (f.t >= 1) fondu = null;
    }
    if (trajet) (trajet.suivi ? avancerSuivi : avancerTrajet)(dt);
    else if (ronde) { camera.position.sub(CENTRE).applyAxisAngle(THREE.Object3D.DEFAULT_UP, dt * 0.018).add(CENTRE); }
    // la caméra reste au-dessus du sol, mais peut lever les yeux depuis la rue
    controles.maxPolarAngle = Math.acos(THREE.MathUtils.clamp((0.6 - controles.target.y) / camera.position.distanceTo(controles.target), -1, 0.1));
    controles.update();
    // de haut, la brume s'éclaircit et la vue porte loin : on passe du jardin à la ville entière sans rupture
    const h = Math.max(camera.position.y, 1);
    scene.fog.density = THREE.MathUtils.clamp(0.12 / h, 1.2e-5, ville && ville.sousPhoto() ? 0.0003 : 0.0017);   // sur la photo aérienne, la vue porte loin : un simple voile vers l'horizon
    const pres = THREE.MathUtils.clamp((h - 70) * 0.35, 0.4, 5000);                   // rien n'est plus près : la profondeur reste précise à toutes les échelles
    if (Math.abs(pres - camera.near) > camera.near * 0.03) { camera.near = pres; camera.far = THREE.MathUtils.clamp(9000 + 20 * h, 9000, 340000); camera.updateProjectionMatrix(); }
    controles.screenSpacePanning = h < 150;                                           // de haut, on fait glisser la carte à plat
    if (gtao) gtao.enabled = h < 400 && !allege;
    vegetal.visible = h < 3000;
    if (ville) {
      ville.image(camera, renderer.domElement.height, scene.fog.density, dt, controles.target);
      // sous la photo aérienne, la terre calculée descend : elle ne reste visible qu'au-delà, vers l'horizon
      const bas = ville.sousPhoto() ? -40 : -0.06;
      if (terres[0].position.y !== bas) for (const t of terres) t.position.y = bas;
    }
    // la fiche d'une villa couvre un bord de l'écran : la vue se décale pour garder la villa au milieu du reste
    const my = (marge.bas - marge.haut) / 2;
    if (Math.abs(marge.droite / 2 - marge.x) + Math.abs(my - marge.y) > 0.5) {
      marge.x += (marge.droite / 2 - marge.x) * Math.min(1, dt * 5); marge.y += (my - marge.y) * Math.min(1, dt * 5);
      decaler();
    }
    composer.render(dt);
    ecoute.image();
    // écran trop lent (moins de 26 images par seconde) : on allège — d'abord l'occlusion ambiante, puis la finesse, sans jamais descendre jusqu'au flou
    lenteur += dt; images++;
    if (images === 45) {   // trois mesures lentes de suite ; les premières images compilent les shaders, et les tuiles de photo qui arrivent ne comptent pas
      const charge = ville && ville.photo && ville.photo.etat().enCours > 0;
      lentes = ++fenetres > 4 && !charge && lenteur / images > 1 / 26 ? lentes + 1 : 0;
      if (lentes >= 3 && !fige) {
        lentes = 0;
        if (gtao && !allege) allege = true;
        else if (ratio > plancher) { ratio = Math.max(plancher, ratio - 0.25); taille(); }
      }
      lenteur = images = 0;
    }
  }

  // premier affichage : la vue d'ensemble, de jour
  taille();
  appliquer(); eclairer();
  { const v = vues.Aerienne; camera.position.set(...v.position); controles.target.set(...v.cible); camera.fov = fovPour(v.fov); camera.updateProjectionMatrix(); }
  renderer.setAnimationLoop(image);

  return {
    villas, plantes, vues: donnees.vues.map((v) => v.nom),
    allerVue, choisir, niveauVilla, ecran, cadrer, suivre,
    ville: { ouvrir: ouvrirVille, choisir: (id) => { if (ville) ville.choisir(id); } },
    survoler: (v) => poserContour(v || choisie),
    ambiance, ambianceActive: () => ambianceActive,
    explorer(oui) { controles.enabled = oui; if (oui) ronde = false; },
    pause(oui) { enPause = oui; },
    sur(evenement, fn) { ecoute[evenement] = fn; },
    altitude: () => camera.position.y,
    recul: () => camera.position.distanceTo(CENTRE),
    marges(droite, bas, haut = 0) { marge.droite = droite; marge.bas = bas; marge.haut = haut; },
    interne: { ville: () => ville, scene, renderer, camera, soleil, gtao, halo, composer, partsVilla, clips, plan, controles, etat, appliquer, eclairer, finesse(r) { ratio = r; fige = true; taille(); }, ratio: () => ratio, image: (pas) => image(0, null, pas) },   // pour régler la scène depuis la console
  };
}
