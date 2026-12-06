/* Les Jardins d’Assiya — l'interface : accueil, points de vue, fiche d'une villa (niveaux, avancement), rubriques, accès.
 * Les données viennent de data/projet.json (book d'exécution) et data/avancement.json ; quand le serveur répond,
 * l'avancement saisi dans l'admin (api/avancement) les remplace. Sans serveur, le site reste entier.
 * data/ville/ville.json (Marrakech, trajets d'accès) est facultatif : sans lui, la rubrique Accès disparaît. */
import { creerScene } from './scene3d.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Number(n).toLocaleString('fr-FR');
const lire = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(url); return r.json(); });
const api = (url) => { const c = new AbortController(); setTimeout(() => c.abort(), 10000); return fetch(url, { signal: c.signal, cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null); };

const VUES = [['Aerienne', 'Vue d’ensemble'], ['Entree', 'L’entrée'], ['Enseigne', 'L’enseigne'], ['Rue_Villa_N2', 'La rue'], ['Facade_Rue', 'Côté rue'], ['Jardin_Villa_N2', 'Un jardin'], ['Aire_de_Jeux', 'L’aire de jeux']];
const PIECES = { Ch1: 'Chambre 1', Ch2: 'Chambre 2', Ch3: 'Chambre 3', Couloir: 'Dégagement', Couloir_Etage: 'Dégagement', Cuisine: 'Cuisine', Dressing: 'Dressing', Entree: 'Entrée', Escalier: 'Escalier', Palier: 'Palier', SAM: 'Salle à manger', SDB1: 'Salle de bain', SDB2: 'Salle de bain', SDB3: 'Salle de bain', SDB_Suite: 'Salle de bain', Salon: 'Salon', Suite: 'Suite parentale' };

const [P, A, S, V] = await Promise.all([lire('data/projet.json'), lire('data/avancement.json'), lire('data/scene.json'), lire('data/ville/ville.json').catch(() => null)]).catch((e) => {
  $('#etape').textContent = 'Les données du site n’ont pas pu être lues. Rechargez la page.';
  throw e;
});

// ------------------------------------------------------------------ avancement : fichier, puis API quand elle répond
let av = { lots: A.lots || {}, maj: {}, postes: A.postes, notes: {} };
let ventes = {};
const villas = P.villas.map((v) => ({ ...v, nom: `Villa ${v.lot}` }));
let scene = null, choisie = null, niveau = '';

function bilan(lot) {
  const vals = av.lots[lot] || {}, notes = (av.notes || {})[lot] || {}, postes = av.postes || A.postes;
  const lignes = postes.map((p) => {
    const v = vals[p.id], b = v == null ? null : p.quantite ? v / p.quantite * 100 : v;
    return { p, v, b, k: b == null ? null : Math.round(b), note: notes[p.id] };
  });
  const faits = lignes.filter((l) => l.k != null).length;
  // tous les postes comptent : un poste vide est à faire, pour qu'une fiche incomplète ne paraisse pas terminée
  return { lignes, faits, total: faits ? Math.round(lignes.reduce((a, l) => a + (l.b || 0), 0) / lignes.length) : null };
}
const dateFr = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
function rafraichir() {
  return Promise.all([api('api/avancement'), api('api/ventes')]).then(([a, v]) => {
    if (a && a.lots) av = a;
    if (v && v.lots) ventes = v.lots;
    majReperes();
    if (choisie) remplirFiche();
  });
}

// ------------------------------------------------------------------ repères des villas, posés sur la vue 3D
function majReperes() {
  for (const v of villas) {
    if (!v.bouton) continue;
    const t = bilan(v.lot).total;
    v.bouton.querySelector('small').textContent = t == null ? '' : `${t} %`;
    v.bouton.setAttribute('aria-label', `${v.nom}${t == null ? '' : `, avancement ${t} %`}`);
  }
}
function poserReperes() {
  for (const v of villas) {
    v.s = scene.villas.find((x) => x.repere === v.repere);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'repere'; b.innerHTML = `<span>Villa</span><b>${v.lot}</b><small></small>`;
    b.addEventListener('click', () => ouvrirVilla(v));
    b.addEventListener('pointerenter', () => { if (!choisie) scene.survoler(v.s); });
    b.addEventListener('pointerleave', () => { if (!choisie) scene.survoler(null); });
    $('#reperes').appendChild(b); v.bouton = b;
  }
  majReperes();
}
const etiquettes = [];
function poser(e, point) {
  const p = scene.ecran(point);
  e.style.visibility = p ? '' : 'hidden';
  if (p) e.style.transform = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px) translate(-50%, -100%)`;
}
let auSol = false, enHaut = false;
function chaqueImage() {
  // à hauteur d'homme, les repères des villas se chevauchent : on les range ; de loin, les noms des lieux les remplacent
  const bas = scene.altitude() < 11, haut = scene.recul() > 520;
  if (bas !== auSol) document.body.classList.toggle('au-sol', auSol = bas);
  if (haut !== enHaut) document.body.classList.toggle('haut', enHaut = haut);
  if (!bas && !haut && !document.body.classList.contains('coupe')) for (const v of villas) poser(v.bouton, v.s.repereHaut);
  for (const e of etiquettes) poser(e.e, e.p);
  if (haut) rangerLieux();
}

// ------------------------------------------------------------------ fiche d'une villa
const fiche = $('#fiche'), barre = $('#barre');
function ligneHtml(l, i, lot) {
  const { p, v, k, note } = l;
  const [cls, statut] = k == null ? ['nr', 'Non renseigné'] : k >= 100 ? ['fini', 'Terminé'] : k > 0 ? ['cours', 'En cours'] : ['avenir', 'À venir'];
  const val = v == null ? '—' : p.quantite ? `${v} / ${p.quantite}` : `${v} %`;
  const ph = note ? note.photos.length : 0, detail = note && (note.description || ph);
  const cellules = `<span class="n">${String(i + 1).padStart(2, '0')}</span><span class="nom">${esc(p.nom)}${detail ? `<small>${ph ? `${ph} photo${ph > 1 ? 's' : ''}` : 'Note'}</small>` : ''}</span>` +
    `<span class="val">${val}</span><span class="prog" aria-hidden="true"><i style="width:${Math.min(100, k || 0)}%"></i></span><span class="statut ${cls}">${statut}</span>`;
  if (!detail) return `<li><div class="ligne">${cellules}</div></li>`;
  return `<li><button type="button" class="ligne" aria-expanded="false">${cellules}</button><div class="detail" hidden>` +
    (note.description ? `<p>${esc(note.description)}</p>` : '') +
    (ph ? `<div class="vignettes">${note.photos.map((id, j) => `<button type="button" data-poste="${esc(p.id)}" data-j="${j}" aria-label="${esc(p.nom)} : photo ${j + 1} sur ${ph}"><img src="api/photos/${Number(id)}" alt="" loading="lazy"></button>`).join('')}</div>` : '') +
    '</div></li>';
}
function remplirFiche() {
  const v = choisie, b = bilan(v.lot), n = (av.postes || A.postes).length;
  $('#ficheTitre').textContent = v.nom;
  $('#ficheSur').textContent = `Lot ${v.lot} · ${P.projet.niveaux} avec piscine`;
  $('#ficheTotal').textContent = b.total == null ? 'Non renseigné' : `${b.total} %`;
  $('#ficheTotal').classList.toggle('vide', b.total == null);
  $('#ficheBarre').style.width = `${b.total || 0}%`;
  $('#ficheDetail').textContent = b.faits ? `${b.faits} poste${b.faits > 1 ? 's' : ''} renseigné${b.faits > 1 ? 's' : ''} sur ${n} · les postes vides comptent comme à faire` : 'Pas encore de saisie pour cette villa.';
  const vente = ventes[v.lot];
  $('#ficheVente').innerHTML = !vente ? '' : (vente.client ? `<dt>Propriétaire</dt><dd>${esc(vente.client)}</dd>` : '') +
    (vente.prix ? `<dt>Prix</dt><dd>${nf(vente.prix)} DH</dd><dt>Payé</dt><dd>${nf(vente.paye)} DH · ${Math.floor(vente.paye / vente.prix * 100)} %</dd>` : '');
  // les lignes ouvertes le restent quand l'API rafraîchit la fiche
  const ouvertes = new Set([...$('#postes').querySelectorAll('[aria-expanded="true"] .n')].map((e) => e.textContent));
  $('#postes').innerHTML = b.lignes.map((l, i) => ligneHtml(l, i, v.lot)).join('');
  for (const l of $('#postes').querySelectorAll('button.ligne')) if (ouvertes.has(l.querySelector('.n').textContent)) basculer(l, true);
  const quand = (av.maj || {})[v.lot] || A.miseAJour;
  $('#ficheNote').textContent = (b.faits && quand ? `Mis à jour le ${dateFr(quand)}. ` : '') + (P.numerotation.startsWith('Provisoire') ? 'Numérotation des lots provisoire.' : '');
}
function basculer(ligne, ouvert) {
  ligne.setAttribute('aria-expanded', String(ouvert));
  ligne.nextElementSibling.hidden = !ouvert;
}
$('#postes').addEventListener('click', (e) => {
  const vignette = e.target.closest('[data-j]');
  if (vignette) {
    const p = (av.postes || A.postes).find((x) => x.id === vignette.dataset.poste);
    const ids = av.notes[choisie.lot][p.id].photos;
    return ouvrirVisionneuse(ids.map((id, j) => ({ nom: `${choisie.nom} · ${p.nom} · photo ${j + 1}`, image: `api/photos/${Number(id)}` })), Number(vignette.dataset.j));
  }
  const ligne = e.target.closest('button.ligne');
  if (ligne) basculer(ligne, ligne.getAttribute('aria-expanded') !== 'true');
});

function montrerNiveau(n) {
  niveau = n;
  for (const b of fiche.querySelectorAll('[data-niveau]')) b.setAttribute('aria-pressed', String(b.dataset.niveau === n));
  document.body.classList.toggle('coupe', !!n);
  scene.niveauVilla(n || null);
  // les pièces du niveau : liste dans la fiche, noms posés sur la vue coupée
  const d = P.villa.niveaux.find((x) => x.id === n), boite = $('#ficheNiveau');
  boite.hidden = !d;
  boite.innerHTML = !d ? '' : `<p class="sur">${esc(d.nom)} · ${String(d.hsp).replace('.', ',')} m sous plafond</p><ul>${d.pieces.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` +
    `<button type="button" class="lien" id="voirPlan">Voir le plan de l’architecte</button>`;
  if (d) $('#voirPlan').addEventListener('click', () => { const i = P.villa.planches.findIndex((p) => p.image === d.plan); ouvrirVisionneuse(P.villa.planches, Math.max(0, i), true); });
  $('#pieces').innerHTML = ''; etiquettes.length = 0;
  if (!d) return;
  const haut = n === 'rdc';
  for (const p of S.pieces) {
    if ((p.plafond[1] < 5) !== haut) continue;
    const e = document.createElement('span');
    e.textContent = PIECES[p.nom] || p.nom;
    $('#pieces').appendChild(e);
    etiquettes.push({ e, p: choisie.s.local([p.plafond[0], p.plafond[1] - 2.2, p.plafond[2]]) });
  }
}
/** La vue 3D se décale du côté laissé libre par la fiche ou le volet d'accès (à droite sur grand écran, en bas sur téléphone). */
function degager() {
  const volet = !fiche.hidden ? fiche : !acces.hidden ? acces : null;
  if (!volet) return scene.marges(0, 0);
  const r = volet.getBoundingClientRect(), etroit = r.width > innerWidth * 0.8;
  scene.marges(etroit ? 0 : innerWidth - r.left, etroit ? innerHeight - r.top : 0, etroit ? barre.getBoundingClientRect().bottom + 24 : 0);
}
addEventListener('resize', () => { if (scene) degager(); });
for (const b of fiche.querySelectorAll('[data-niveau]')) b.addEventListener('click', () => montrerNiveau(b.dataset.niveau));

function ouvrirVilla(v) {
  if (!scene || !v.s) return;
  if (document.body.classList.contains('intro')) explorer();
  fermerAcces(false);
  if (choisie) montrerNiveau('');
  choisie = v;
  scene.choisir(v.s);
  document.body.classList.add('villa');
  for (const x of villas) x.bouton.classList.toggle('actif', x === v);
  remplirFiche();
  fiche.hidden = false; fiche.scrollTop = 0;
  degager();
  $('#ficheTitre').focus({ preventScroll: true });
  rafraichir();
}
/** Referme la fiche ; retour = revenir à la vue d'ensemble (sinon la caméra reste où elle est, pour partir vers un autre point de vue). */
function fermerVilla(retour = true) {
  if (!choisie) return;
  montrerNiveau('');
  const b = choisie.bouton;
  choisie = null;
  scene.choisir(null, retour);
  fiche.hidden = true;
  degager();
  document.body.classList.remove('villa');
  for (const x of villas) x.bouton.classList.remove('actif');
  if (retour) b.focus({ preventScroll: true });
}
$('#fermerFiche').addEventListener('click', () => fermerVilla());
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { fermerVilla(); fermerAcces(); } });

// ------------------------------------------------------------------ accès : Marrakech en 3D, les trajets depuis la gare et l'aéroport
const acces = $('#acces');
const ICI = { id: 'domaine', nom: 'Les Jardins d’Assiya', x: 62, z: 0 };
const GENRES = { domaine: 'ici', gare: 'porte', aeroport: 'porte', gueliz: 'quartier', hivernage: 'quartier', medina: 'quartier', palmeraie: 'quartier' };
const lieux = [];
let carte = null, trajetChoisi = V && V.trajets[0] ? V.trajets[0].id : null;
/** Charge Marrakech (une seule fois), pose les noms des lieux et ajoute la vue de la ville entière. */
function ouvrirCarte() {
  carte ||= scene.ville.ouvrir(V, P.geo.photo).then(() => {
    for (const r of [ICI, ...V.reperes]) {
      const e = document.createElement('span');
      e.className = `lieu ${GENRES[r.id] || ''}`; e.textContent = r.nom;
      $('#lieux').appendChild(e);
      lieux.push({ e, p: { x: r.x, y: 0, z: r.z }, l: e.offsetWidth, h: e.offsetHeight });
    }
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = 'Marrakech';
    b.addEventListener('click', () => { fermerVilla(false); scene.cadrer([ICI, ...V.reperes].map((r) => [r.x, r.z])); });
    $('#vues').appendChild(b);
    document.body.classList.add('carte');
  }).catch((e) => { carte = null; throw e; });
  return carte;
}
/** Les noms des lieux, du plus important au moins important : celui qui en recouvrirait un autre, ou la barre du haut, s'efface. */
function rangerLieux() {
  const pris = [], toit = barre.getBoundingClientRect().bottom + 2;
  for (const l of lieux) {
    const p = scene.ecran(l.p);
    // près d'un bord, l'étiquette glisse pour rester entière ; son trait reste sur le lieu
    const x = p && Math.max(l.l / 2 + 6, Math.min(innerWidth - l.l / 2 - 6, p[0]));
    const libre = p && Math.abs(x - p[0]) < l.l / 2 - 10 && p[1] - l.h > toit && !pris.some((q) => Math.abs(q.x - x) < (q.l + l.l) / 2 + 8 && p[1] - l.h < q.y + 4 && q.y - q.h < p[1] + 4);
    l.e.style.visibility = libre ? '' : 'hidden';
    if (!libre) continue;
    pris.push({ x, y: p[1], l: l.l, h: l.h });
    l.e.style.transform = `translate(${x.toFixed(1)}px, ${p[1].toFixed(1)}px) translate(-50%, -100%)`;
    l.e.style.setProperty('--d', `${(p[0] - x).toFixed(1)}px`);
  }
}
function choisirTrajet(id) {
  trajetChoisi = id;
  for (const b of acces.querySelectorAll('[data-trajet]')) b.setAttribute('aria-pressed', String(b.dataset.trajet === id));
  scene.ville.choisir(id);
  scene.cadrer(V.trajets.find((t) => t.id === id).points);
}
async function ouvrirAcces() {
  if (!scene || !V) return;
  if (document.body.classList.contains('intro')) explorer();
  fermerVilla(false);
  acces.hidden = false; acces.scrollTop = 0;
  degager();
  $('#accesTitre').focus({ preventScroll: true });
  try { await ouvrirCarte(); } catch (e) { console.error(e); $('#accesEtat').textContent = 'La carte de Marrakech n’a pas pu être chargée. Réessayez dans un instant.'; return; }
  $('#accesEtat').hidden = true; $('#suivre').disabled = false;
  if (!acces.hidden) choisirTrajet(trajetChoisi);
}
/** Referme le volet ; retour = revenir à la vue d'ensemble du domaine. */
function fermerAcces(retour = true) {
  if (acces.hidden) return;
  acces.hidden = true;
  degager();
  scene.ville.choisir(null);
  if (retour) scene.allerVue('Aerienne', 2.6);
}
if (V) {
  $('#ouvrirAcces').hidden = false;
  $('#ouvrirAcces').addEventListener('click', ouvrirAcces);
  $('#fermerAcces').addEventListener('click', () => fermerAcces());
  $('#trajets').innerHTML = V.trajets.map((t) => `<li><button type="button" class="trajet t-${esc(t.id)}" data-trajet="${esc(t.id)}" aria-pressed="false">
    <span class="nom">${esc(t.nom)}<small>${esc(t.depart)}</small></span><b>${t.km.toLocaleString('fr-FR', { minimumFractionDigits: 1 })} km</b><span class="duree">environ ${t.minutes} min</span></button></li>`).join('');
  $('#trajets').addEventListener('click', (e) => { const b = e.target.closest('[data-trajet]'); if (b && carte) choisirTrajet(b.dataset.trajet); });
  $('#suivre').addEventListener('click', () => { scene.ville.choisir(trajetChoisi); scene.suivre(V.trajets.find((t) => t.id === trajetChoisi).points); });
  $('#itineraire').href = `https://www.google.com/maps/dir/?api=1&destination=${P.geo.latitude},${P.geo.longitude}`;
  $('#credit').textContent = [V.attribution, P.geo.photo && P.geo.photo.mention].filter(Boolean).join(' · ');
  $('#mentionPhoto').textContent = P.geo.photo ? ` Photo aérienne : ${P.geo.photo.mention}.` : '';
}

// ------------------------------------------------------------------ rubriques : le projet, l'avancement, les plans, la galerie
const feuille = $('#feuille');
const liste = (l) => `<ul>${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
const vignettes = (images, cle) => `<div class="planches">${images.map((p, i) => `<button type="button" data-images="${cle}" data-i="${i}"><img src="${esc(p.image.replace('.webp', '-vignette.webp'))}" alt="" loading="lazy"><span>${esc(p.nom)}</span></button>`).join('')}</div>`;
const FEUILLES = {
  projet: { titre: 'Le projet', html: () => {
    const p = P.projet, v = P.villa;
    return `<p class="chapo">${esc(p.accroche)}, à ${esc(p.commune)}.</p>
      <dl class="faits">
        <dt>Programme</dt><dd>${p.villas} villas ${esc(p.niveaux)}, chacune avec piscine et jardin clos</dd>
        <dt>Situation</dt><dd>${esc(p.situation)}</dd>
        <dt>Maître d’ouvrage</dt><dd>${esc(p.maitreOuvrage)}</dd>
        <dt>Architecte</dt><dd>${esc(p.architecte)}<br>${esc(p.agence)}</dd>
        <dt>Hauteurs</dt><dd>${String(v.hauteurs.rdc).replace('.', ',')} m sous plafond au rez-de-chaussée, ${String(v.hauteurs.etage).replace('.', ',')} m à l’étage</dd>
      </dl>
      <div class="colonnes">
        ${v.niveaux.map((n) => `<section><h3>${esc(n.nom)}</h3>${liste(n.pieces)}</section>`).join('')}
        <section><h3>Extérieur</h3>${liste(v.exterieur)}</section>
        <section><h3>Matériaux</h3>${liste(v.materiaux)}</section>
      </div>
      <p class="note">${esc(v.note)} Source : ${esc(p.source)}</p>
      <p class="note"><a href="admin/">Espace chantier</a> — réservé à l’équipe du projet.</p>`;
  } },
  avancement: { titre: 'Avancement du chantier', html: () => {
    const lignes = villas.map((v) => ({ v, b: bilan(v.lot) }));
    const connus = lignes.filter((l) => l.b.total != null);
    const moyenne = connus.length ? Math.round(lignes.reduce((a, l) => a + (l.b.total || 0), 0) / lignes.length) : null;
    return `<p class="chapo">${moyenne == null ? 'Le suivi du chantier n’a pas encore été saisi.' : `Le domaine est réalisé à <b>${moyenne} %</b>, toutes villas confondues.`}</p>
      <ol class="suivi">${lignes.map(({ v, b }) => `<li><button type="button" data-villa="${v.lot}">
        <span class="nom">${esc(v.nom)}</span><span class="prog" aria-hidden="true"><i style="width:${b.total || 0}%"></i></span>
        <span class="val">${b.total == null ? 'Non renseigné' : `${b.total} %`}</span><span class="suite">${b.faits} poste${b.faits > 1 ? 's' : ''} sur ${b.lignes.length}</span></button></li>`).join('')}</ol>
      <p class="note">Choisir une villa pour voir le détail poste par poste, avec les photos du chantier. Une villa dont certains postes ne sont pas saisis compte ces postes comme à faire.</p>`;
  } },
  plans: { titre: 'Plans', html: () => `<p class="chapo">Les planches du book d’exécution de l’architecte. Chaque plan s’ouvre en grand et s’agrandit.</p>${vignettes(P.villa.planches, 'plans')}<p class="note">Source : ${esc(P.projet.source)}</p>` },
  galerie: { titre: 'Galerie', html: () => `<video controls preload="none" playsinline poster="${esc(P.film.affiche)}" src="${esc(P.film.video)}"></video>
      <p class="note">Le film de présentation de l’agence · ${esc(P.film.duree)}.</p>${vignettes(P.galerie, 'galerie')}<p class="note">${esc(P.villa.visuels)}</p>` },
};
let ouverte = null;
function ouvrirFeuille(nom) {
  const f = FEUILLES[nom];
  ouverte = nom;
  $('#feuilleTitre').textContent = f.titre;
  $('#feuilleCorps').innerHTML = f.html();
  $('#feuilleCorps').scrollTop = 0;
  feuille.showModal();
  if (scene) scene.pause(true);
  if (nom === 'avancement') rafraichir().then(() => { if (feuille.open && ouverte === nom) $('#feuilleCorps').innerHTML = f.html(); });
}
feuille.addEventListener('close', () => { if (feuille.open) return; $('#feuilleCorps').innerHTML = ''; ouverte = null; if (scene) scene.pause(false); });   // vider arrête aussi le film ; rouverte aussitôt, on la laisse
for (const b of document.querySelectorAll('[data-feuille]')) b.addEventListener('click', () => ouvrirFeuille(b.dataset.feuille));
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-fermer]')) d.close(); });
}
$('#feuilleCorps').addEventListener('click', (e) => {
  const v = e.target.closest('[data-villa]'), i = e.target.closest('[data-images]');
  if (v) { feuille.close(); ouvrirVilla(villas.find((x) => x.lot === Number(v.dataset.villa))); }
  if (i) ouvrirVisionneuse(i.dataset.images === 'plans' ? P.villa.planches : P.galerie, Number(i.dataset.i), i.dataset.images === 'plans');
});

// ------------------------------------------------------------------ visionneuse : une image en grand, qu'on agrandit sans perdre en netteté
const vis = $('#visionneuse'), cadre = $('#visCadre'), img = $('#visImage');
let serie = [], rang = 0, zoom = 1;
function cadrer(z, garderCentre = true) {
  if (!img.naturalWidth) return;
  const cx = (cadre.scrollLeft + cadre.clientWidth / 2) / (cadre.scrollWidth || 1), cy = (cadre.scrollTop + cadre.clientHeight / 2) / (cadre.scrollHeight || 1);
  zoom = Math.min(6, Math.max(1, z));
  const juste = Math.min(cadre.clientWidth, cadre.clientHeight * img.naturalWidth / img.naturalHeight);
  img.style.width = `${Math.round(juste * zoom)}px`;
  if (garderCentre) { cadre.scrollLeft = cx * cadre.scrollWidth - cadre.clientWidth / 2; cadre.scrollTop = cy * cadre.scrollHeight - cadre.clientHeight / 2; }
  $('#visMoins').disabled = zoom <= 1; $('#visPlus').disabled = zoom >= 6;
}
function montrer(i) {
  rang = (i + serie.length) % serie.length;
  const s = serie[rang];
  img.style.width = ''; img.alt = s.nom; img.src = s.image;
  $('#visTitre').textContent = s.nom;
  $('#visRang').textContent = serie.length > 1 ? `${rang + 1} / ${serie.length}` : '';
  for (const b of [$('#visAvant'), $('#visApres')]) b.style.visibility = serie.length > 1 ? '' : 'hidden';
}
img.addEventListener('load', () => cadrer(1, false));
function ouvrirVisionneuse(images, i) {
  serie = images;
  montrer(i);
  if (!vis.open) vis.showModal();
}
$('#visPlus').addEventListener('click', () => cadrer(zoom * 1.6));
$('#visMoins').addEventListener('click', () => cadrer(zoom / 1.6));
$('#visAvant').addEventListener('click', () => montrer(rang - 1));
$('#visApres').addEventListener('click', () => montrer(rang + 1));
img.addEventListener('dblclick', () => cadrer(zoom > 1 ? 1 : 2.6));
vis.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') montrer(rang - 1); else if (e.key === 'ArrowRight') montrer(rang + 1);
  else if (e.key === '+' || e.key === '=') cadrer(zoom * 1.6); else if (e.key === '-') cadrer(zoom / 1.6);
});
addEventListener('resize', () => { if (vis.open) cadrer(zoom); });

// ------------------------------------------------------------------ la vue 3D
function explorer() {
  document.body.classList.remove('intro');
  scene.explorer(true);
  setTimeout(() => document.body.classList.add('aide-vue'), 9000);
}
$('#explorer').addEventListener('click', () => { explorer(); $('#vues button').focus({ preventScroll: true }); });
$('#ambiance').addEventListener('click', (e) => {
  if (!scene) return;
  const soir = scene.ambianceActive() !== 'soir';
  scene.ambiance(soir ? 'soir' : 'jour');
  e.currentTarget.setAttribute('aria-pressed', String(soir));
  document.body.classList.toggle('soir', soir);
});

// The gauge eases towards the latest reported progress and never goes back, so it fills from 0 to 100 % without jumps.
const jauge = { cible: 0, affiche: 0, fini: null };
const finJauge = new Promise((r) => { jauge.fini = r; });
(function avancerJauge() {
  jauge.affiche += (jauge.cible - jauge.affiche) * 0.12;
  if (jauge.cible - jauge.affiche < 0.002) jauge.affiche = jauge.cible;
  $('#jauge').style.width = `${(jauge.affiche * 100).toFixed(1)}%`;
  if (jauge.affiche < 1) requestAnimationFrame(avancerJauge); else jauge.fini();
})();

try {
  scene = await creerScene($('#scene'), S, {
    progres: (k) => { jauge.cible = Math.max(jauge.cible, Math.min(k, 1)); },
    coupes: Object.fromEntries(P.villa.niveaux.map((n) => [n.id, n.coupe])),
    proches: V ? V.proches : {},
  });
  poserReperes();
  scene.sur('image', chaqueImage);
  scene.sur('villa', (s) => ouvrirVilla(villas.find((v) => v.s === s)));
  for (const [nom, titre] of VUES) {
    if (!scene.vues.includes(nom)) continue;
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = titre;
    b.addEventListener('click', () => { fermerVilla(false); fermerAcces(false); scene.allerVue(nom); });
    $('#vues').appendChild(b);
  }
  $('#explorer').disabled = false;
  jauge.cible = 1;
  await finJauge;
  document.body.classList.add('pret');
  $('#chargement').addEventListener('transitionend', () => $('#chargement').remove(), { once: true });
  rafraichir();
  // sur ordinateur, Marrakech se charge d'elle-même une fois le domaine affiché : on peut alors reculer jusqu'à la ville entière
  if (V && !matchMedia('(pointer: coarse)').matches) setTimeout(() => ouvrirCarte().catch(console.error), 2500);
  window.jardins = scene;   // pour examiner la scène depuis la console
} catch (e) {
  console.error(e);
  document.body.classList.add('sans-3d');
  $('#etape').textContent = 'La vue 3D n’a pas pu s’ouvrir sur cet appareil. Le projet, les plans et la galerie restent disponibles ci-dessus.';
}
