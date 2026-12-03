'use strict';

/*
 * Les Jardins d’Assiya — serveur : le site, l'API publique de l'avancement des travaux et la page admin.
 * Réglages (fichier .env en local, Config Vars sur Heroku) :
 *   JA_ADMIN_PASSWORD   mot de passe du premier compte de /admin (10 caractères minimum ; tiré au hasard au premier lancement local) :
 *                       la première connexion avec ce mot de passe crée le compte ; les autres comptes se créent dans Paramètres
 *   JA_SESSION_SECRET   clé des sessions (sinon les sessions tombent à chaque redémarrage)
 *   DATABASE_URL        base PostgreSQL (posée par Heroku Postgres) ; JA_DATABASE_URL passe avant si elle est définie
 *   PORT                port d'écoute (3058 par défaut)
 *   JA_ORIGINES         autres adresses du site, séparées par des virgules (le site sur Vercel : https://….vercel.app) ;
 *                       l'admin y accepte les modifications, comme depuis sa propre adresse
 *   JA_PROXIES          nombre de relais devant le serveur (1 : Heroku seul ; 2 : Vercel puis Heroku), pour l'adresse du visiteur
 * Sans base configurée, hors production : base embarquée dans .data/.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { lireEnv } = require('./lib/env');
const { ouvrirBase } = require('./lib/base');
const auth = require('./lib/auth');

const RACINE = path.join(__dirname, '..'); // dépôt : frontend/ (site, admin), backend/ (ce serveur), base-de-donnees/ (schéma)
const FRONT = path.join(RACINE, 'frontend');
const COOKIE = 'ja_admin';
const MIN_PASSWORD = 10;
const lireJson = (f) => JSON.parse(fs.readFileSync(path.join(FRONT, 'data', f), 'utf8'));
const POSTES_DEFAUT = lireJson('avancement.json').postes; // liste de départ, remplacée par celle publiée dans l'admin
const LOTS = new Set(lireJson('projet.json').villas.map((v) => v.lot));
const MAX_PHOTOS = 8; // par poste et par villa
// sections de l'admin qu'un compte de l'équipe peut ouvrir (réglées par le gestionnaire des accès, qui a toujours tout)
const SECTIONS = ['travaux', 'planning', 'prestataires', 'reserves', 'vente', 'historique', 'postes'];
const sectionsDe = (c) => { if (c.role === 'acces' || c.sections == null) return SECTIONS.slice(); try { const l = JSON.parse(c.sections); return SECTIONS.filter((s) => Array.isArray(l) && l.includes(s)); } catch { return []; } };
const MAX_PHOTOS_RESERVE = 6; // par réserve, avant et après correction
const MAX_DOCUMENTS = 20; // par villa
const IMAGES = ['image/jpeg', 'image/png', 'image/webp'];
// 'wasm-unsafe-eval' et worker-src blob: : le décodeur des modèles 3D (Draco) tourne en WebAssembly dans un worker
// connect-src : l'adresse des tuiles de la photo aérienne (geo.photo de frontend/data/projet.json)
const SITE_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; connect-src 'self' blob: https://server.arcgisonline.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const ADMIN_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function lireConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const adminPassword = env.JA_ADMIN_PASSWORD || '';
  return {
    production,
    port: Number(env.PORT) || 3058,
    adminPassword,
    adminActif: adminPassword.length >= MIN_PASSWORD,
    sessionSecret: env.JA_SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    sessionHeures: 12,
    databaseUrl: env.JA_DATABASE_URL || env.DATABASE_URL || '',
    dataDir: env.JA_DATA_DIR || path.join(RACINE, '.data'),
    origines: (env.JA_ORIGINES || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean),
    proxies: Math.max(1, Number(env.JA_PROXIES) || 1),
  };
}

/** Premier lancement en local : mot de passe admin et clé de session tirés au hasard, rangés dans .env. */
function preparerEnvLocal(fichier) {
  const env = {};
  lireEnv(fichier, env);
  if (env.JA_ADMIN_PASSWORD) return null;
  const motDePasse = crypto.randomBytes(8).toString('hex').match(/.{4}/g).join('-');
  fs.appendFileSync(fichier, `JA_ADMIN_PASSWORD=${motDePasse}\nJA_SESSION_SECRET=${crypto.randomBytes(32).toString('hex')}\n`);
  fs.chmodSync(fichier, 0o600);
  return motDePasse;
}

/** Tables de la base : le schéma de base-de-donnees/schema.sql (idempotent). */
async function preparer(pool) {
  await pool.query(fs.readFileSync(path.join(RACINE, 'base-de-donnees', 'schema.sql'), 'utf8'));
}

/** { lots: { lot: { poste: valeur } }, maj: { lot: date ISO de la dernière modification } } */
async function lireAvancement(pool) {
  const { rows } = await pool.query('SELECT lot, poste, valeur, modifie_le FROM ja_avancement ORDER BY lot, poste');
  const lots = {};
  const maj = {};
  for (const r of rows) {
    (lots[r.lot] = lots[r.lot] || {})[r.poste] = Number(r.valeur);
    const d = new Date(r.modifie_le).toISOString();
    if (!maj[r.lot] || d > maj[r.lot]) maj[r.lot] = d;
  }
  return { lots, maj };
}

/** Postes du tableau d'avancement : ceux publiés dans l'admin, sinon la liste de départ (data/avancement.json). */
async function lirePostes(pool) {
  const { rows } = await pool.query("SELECT valeur FROM ja_reglages WHERE cle = 'postes'");
  return rows[0] ? JSON.parse(rows[0].valeur) : POSTES_DEFAUT;
}

/** Valide { poste: entier | null } : postes connus, entiers de 0 au maximum du poste (100 %, ou la quantité). */
function valider(valeurs, postes = POSTES_DEFAUT) {
  if (!valeurs || typeof valeurs !== 'object' || Array.isArray(valeurs)) return { erreur: 'Valeurs attendues.' };
  const connus = new Map(postes.map((p) => [p.id, { nom: p.nom, max: p.quantite || 100 }]));
  const sortie = [];
  for (const [poste, v] of Object.entries(valeurs)) {
    const p = connus.get(poste);
    if (!p) return { erreur: `Poste inconnu : ${poste}.` };
    if (v !== null && !(Number.isInteger(v) && v >= 0 && v <= p.max)) return { erreur: `« ${p.nom} » : nombre entier de 0 à ${p.max} attendu.` };
    sortie.push([poste, v]);
  }
  return { valeurs: sortie };
}

// ------------------------------------------------------------------ ventes et paiements (admin seulement)
const venteVide = () => ({ prenom: '', nom: '', prix: null, mois: 12, debut: null, prochain: { date: null, montant: null }, paiements: [] });
const nombre = (v) => (v == null ? null : Number(v));

/** { lot: { prenom, nom, prix, mois, debut 'AAAA-MM', prochain: { date, montant }, paiements: [{ id, montant, date 'AAAA-MM-JJ', note }] } } */
async function lireVentes(pool) {
  const ventes = {};
  const v = await pool.query("SELECT lot, prenom, nom, prix, mois, to_char(debut, 'YYYY-MM') AS debut, to_char(prochain_date, 'YYYY-MM-DD') AS prochain_date, prochain_montant FROM ja_ventes");
  for (const r of v.rows) {
    ventes[r.lot] = { prenom: r.prenom, nom: r.nom, prix: nombre(r.prix), mois: r.mois, debut: r.debut, prochain: { date: r.prochain_date, montant: nombre(r.prochain_montant) }, paiements: [] };
  }
  const p = await pool.query("SELECT id, lot, montant, to_char(date, 'YYYY-MM-DD') AS date, note FROM ja_paiements ORDER BY date, id");
  for (const r of p.rows) (ventes[r.lot] = ventes[r.lot] || venteVide()).paiements.push({ id: r.id, montant: Number(r.montant), date: r.date, note: r.note });
  return ventes;
}

// texte d'une ligne (ou de plusieurs), sans caractères de contrôle, au plus `max` caractères ; null s'il ne convient pas
const texte = (v, max, lignes = false) => (typeof v === 'string' && v.trim().length <= max && !(lignes ? /[\u0000-\u0008\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(v) ? v.trim() : null);
const montantOk = (v) => Number.isSafeInteger(v) && v > 0 && v <= 1e10;
const jourOk = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const dh = (n) => `${n.toLocaleString('fr-FR')} DH`;
const dhOu = (n) => (n == null ? 'non renseigné' : dh(n));
const court = (d) => (d ? d.split('-').reverse().join('/') : 'non renseignée'); // 2027-01-12 -> 12/01/2027
const long = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const extrait = (s) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);
const aujourdhui = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Casablanca' }); // AAAA-MM-JJ au Maroc
const iso = (d) => (d == null ? null : new Date(d).toISOString());

/** Exécute fn(client) dans une transaction. */
async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Ligne de l'historique ; rien si le détail est vide (écriture sans changement). */
const noter = (q, auteur, lot, quoi, detail) => (detail ? q.query('INSERT INTO ja_journal (auteur, lot, quoi, detail) VALUES ($1, $2, $3, $4)', [auteur, lot, quoi, detail]) : null);

function validerVente(b) {
  if (!b || typeof b !== 'object') return { erreur: 'Données attendues.' };
  const prenom = texte(b.prenom ?? '', 80), nom = texte(b.nom ?? '', 80);
  if (prenom === null || nom === null) return { erreur: 'Prénom et nom : 80 caractères au plus.' };
  if (b.prix != null && !montantOk(b.prix)) return { erreur: 'Prix de vente : nombre entier de dirhams attendu.' };
  const mois = b.mois, debut = b.debut; // échéancier facultatif (l'admin ne l'envoie plus) : absent = inchangé
  if (mois !== undefined && !(Number.isInteger(mois) && mois >= 1 && mois <= 120)) return { erreur: 'Échéancier : de 1 à 120 mois.' };
  if (debut != null && !(typeof debut === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(debut))) return { erreur: 'Premier mois : AAAA-MM attendu.' };
  // prochain paiement : absent = inchangé, null = effacé
  if (b.prochainDate != null && !jourOk(b.prochainDate)) return { erreur: 'Date du prochain paiement : AAAA-MM-JJ attendu.' };
  if (b.prochainMontant != null && !montantOk(b.prochainMontant)) return { erreur: 'Montant du prochain paiement : nombre entier de dirhams attendu.' };
  return { vente: { prenom, nom, prix: b.prix ?? null, mois, debut, prochainDate: b.prochainDate, prochainMontant: b.prochainMontant } };
}

// ------------------------------------------------------------------ planning et paiements du prestataire, par poste
const PARTS = [50, 40, 10];
const echeancesVides = () => PARTS.map(() => ({ date: null, paye: false, payeLe: null }));
const suiviVide = () => ({ entreprise: '', debut: null, fin: null, montant: null, echeances: echeancesVides() });

/** { lot: { poste: { entreprise, debut, fin, montant, echeances } } } (une seule villa si `lot` est donné) */
async function lireSuivi(q, lot = null) {
  const { rows } = await q.query(
    `SELECT lot, poste, entreprise, to_char(debut, 'YYYY-MM-DD') AS debut, to_char(fin, 'YYYY-MM-DD') AS fin, montant, echeances
     FROM ja_suivi${lot === null ? '' : ' WHERE lot = $1'} ORDER BY lot, poste`, lot === null ? [] : [lot]);
  const suivi = {};
  for (const r of rows) (suivi[r.lot] = suivi[r.lot] || {})[r.poste] = { entreprise: r.entreprise, debut: r.debut, fin: r.fin, montant: nombre(r.montant), echeances: JSON.parse(r.echeances) };
  return suivi;
}

/** Valide { poste: { entreprise, debut, fin, montant, echeances } | null } ; une échéance payée sans date est payée `jour`. */
function validerSuivi(entree, postes, jour) {
  if (!entree || typeof entree !== 'object' || Array.isArray(entree)) return { erreur: 'Postes attendus.' };
  const connus = new Map(postes.map((p) => [p.id, p.nom]));
  const sortie = [];
  for (const [poste, s] of Object.entries(entree)) {
    const nom = connus.get(poste);
    if (!nom) return { erreur: `Poste inconnu : ${poste}.` };
    if (s === null) { sortie.push([poste, null]); continue; }
    const err = (m) => ({ erreur: `« ${nom} » : ${m}` });
    if (typeof s !== 'object' || Array.isArray(s)) return err('données attendues.');
    const entreprise = texte(s.entreprise ?? '', 80);
    if (entreprise === null) return err('entreprise, 80 caractères au plus.');
    const debut = s.debut ?? null, fin = s.fin ?? null, montant = s.montant ?? null;
    if ((debut !== null && !jourOk(debut)) || (fin !== null && !jourOk(fin))) return err('dates AAAA-MM-JJ attendues.');
    if (debut && fin && fin < debut) return err('la date de fin précède la date de début.');
    if (montant !== null && !montantOk(montant)) return err('montant, nombre entier de dirhams attendu.');
    const e = s.echeances ?? echeancesVides();
    if (!Array.isArray(e) || e.length !== PARTS.length) return err('trois échéances attendues (50 %, 40 %, 10 %).');
    const echeances = [];
    for (const [i, x] of e.entries()) {
      const date = x && (x.date ?? null), payeLe = x && (x.payeLe ?? null);
      if (!x || typeof x !== 'object' || typeof x.paye !== 'boolean' || (date !== null && !jourOk(date)) || (payeLe !== null && !jourOk(payeLe))) {
        return err(`échéance de ${PARTS[i]} % illisible (date, payée, payée le).`);
      }
      echeances.push({ date, paye: x.paye, payeLe: x.paye ? payeLe || jour : null });
    }
    sortie.push([poste, { entreprise, debut, fin, montant, echeances }]);
  }
  return { suivi: sortie };
}

/** Changements de planning (`plan`) et de paiements du prestataire (`presta`) d'un poste, en phrases. */
function ecartsSuivi(nom, a, b, plan, presta) {
  if (a.entreprise !== b.entreprise) plan.push(`Entreprise de ${nom} : ${a.entreprise || 'non renseignée'} → ${b.entreprise || 'non renseignée'}`);
  if (a.debut !== b.debut) plan.push(`Début de ${nom} : ${court(a.debut)} → ${court(b.debut)}`);
  if (a.fin !== b.fin) plan.push(`Fin de ${nom} : ${court(a.fin)} → ${court(b.fin)}`);
  if (a.montant !== b.montant) presta.push(`Montant de ${nom} : ${dhOu(a.montant)} → ${dhOu(b.montant)}`);
  b.echeances.forEach((e, i) => {
    const o = a.echeances[i] || echeancesVides()[i], part = `Échéance ${PARTS[i]} % de ${nom}`;
    if (o.date !== e.date) presta.push(`${part} : ${court(o.date)} → ${court(e.date)}`);
    if (o.paye !== e.paye || o.payeLe !== e.payeLe) presta.push(`${part} : ${e.paye ? `payée le ${court(e.payeLe)}` : 'non payée'}`);
  });
}

// ------------------------------------------------------------------ réserves et documents (PV de réception)
/** { lot: [réserve] } : ouvertes d'abord, puis les plus récentes */
async function lireReserves(q, lot = null) {
  const filtre = lot === null ? '' : ' WHERE r.lot = $1', params = lot === null ? [] : [lot];
  const { rows } = await q.query(
    `SELECT id, lot, poste, nature, description, statut, cree_le, cree_par, leve_le, leve_par FROM ja_reserves r${filtre}
     ORDER BY statut = 'levee', cree_le DESC, id DESC`, params);
  const photos = await q.query(`SELECT p.id, p.reserve, p.moment FROM ja_reserve_photos p JOIN ja_reserves r ON r.id = p.reserve${filtre} ORDER BY p.id`, params);
  const reserves = {}, parId = new Map();
  for (const r of rows) {
    const o = { id: r.id, poste: r.poste, nature: r.nature, description: r.description, statut: r.statut, creeLe: iso(r.cree_le), creePar: r.cree_par, leveLe: iso(r.leve_le), levePar: r.leve_par, photos: { avant: [], apres: [] } };
    parId.set(r.id, o);
    (reserves[r.lot] = reserves[r.lot] || []).push(o);
  }
  for (const p of photos.rows) parId.get(p.reserve).photos[p.moment].push(p.id);
  return reserves;
}

/** { lot: [{ id, nom, type, taille, creeLe, creePar }] } (sans le contenu) */
async function lireDocuments(q, lot = null) {
  const { rows } = await q.query(
    `SELECT id, lot, nom, type, octet_length(donnees) AS taille, cree_le, cree_par FROM ja_documents${lot === null ? '' : ' WHERE lot = $1'}
     ORDER BY cree_le DESC, id DESC`, lot === null ? [] : [lot]);
  const documents = {};
  for (const r of rows) (documents[r.lot] = documents[r.lot] || []).push({ id: r.id, nom: r.nom, type: r.type, taille: Number(r.taille), creeLe: iso(r.cree_le), creePar: r.cree_par });
  return documents;
}

// fichier servi tel quel, avec son nom (RFC 5987 pour les accents)
const disposition = (nom) => `inline; filename="${nom.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(nom).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

// identifiant d'un nouveau poste, tiré de son nom : « Électricité — finition » -> electricite-finition
const slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/œ/g, 'oe').replace(/æ/g, 'ae').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'poste';

/** Liste des postes publiée par l'admin : 1 à 60 postes, un nom, un pourcentage ou un nombre d'éléments (1 à 99). */
function validerPostes(liste) {
  if (!Array.isArray(liste) || liste.length < 1 || liste.length > 60) return { erreur: 'De 1 à 60 postes.' };
  const donnes = new Set(liste.map((p) => p && p.id).filter(Boolean)), vus = new Set(), postes = [];
  for (const p of liste) {
    if (!p || typeof p !== 'object') return { erreur: 'Poste illisible.' };
    const nom = texte(p.nom, 80);
    if (!nom) return { erreur: 'Chaque poste a un nom (80 caractères au plus).' };
    const q = p.quantite ?? null;
    if (q !== null && !(Number.isInteger(q) && q >= 1 && q <= 99)) return { erreur: `« ${nom} » : nombre d'éléments de 1 à 99.` };
    let id = p.id ?? null;
    if (id !== null && !(typeof id === 'string' && /^[a-z0-9-]{1,60}$/.test(id))) return { erreur: 'Identifiant de poste invalide.' };
    if (id !== null && vus.has(id)) return { erreur: 'Deux postes portent le même identifiant.' };
    if (id === null) { const base = slug(nom); id = base; for (let k = 2; vus.has(id) || donnes.has(id); k++) id = `${base}-${k}`; }
    vus.add(id);
    postes.push(q === null ? { id, nom } : { id, nom, quantite: q });
  }
  return { postes };
}

// ------------------------------------------------------------------ description et photos des postes (saisies dans l'admin, montrées sur le site)
/** { lot: { poste: { description, photos: [id] } } } */
async function lireNotes(pool) {
  const notes = {};
  const entree = (lot, poste) => { const l = (notes[lot] = notes[lot] || {}); return (l[poste] = l[poste] || { description: '', photos: [] }); };
  for (const r of (await pool.query('SELECT lot, poste, description FROM ja_notes')).rows) entree(r.lot, r.poste).description = r.description;
  for (const r of (await pool.query('SELECT id, lot, poste FROM ja_photos ORDER BY id')).rows) entree(r.lot, r.poste).photos.push(r.id);
  return notes;
}
const noteDe = async (pool, lot, poste) => ((await lireNotes(pool))[lot] || {})[poste] || { description: '', photos: [] };

/** Type réel d'une image d'après ses premiers octets (le type annoncé ne suffit pas). */
function typeImage(b) {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
const typeDocument = (b) => (b.length > 5 && b.toString('latin1', 0, 5) === '%PDF-' ? 'application/pdf' : typeImage(b));

const lotDe =(s) => (/^\d{1,2}$/.test(s) && LOTS.has(Number(s)) ? Number(s) : null);
const idDe = (s) => (/^\d{1,9}$/.test(s) ? Number(s) : null);

function creerApp({ pool, config }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.proxies); // le limiteur de connexions compte par visiteur, même derrière Vercel
  const cle = auth.sessionKey(config.sessionSecret, 'comptes'); // les sessions sont liées au compte (jeton v3), plus au mot de passe partagé
  const limiteur = auth.createLimiter({ max: 8, windowMs: 15 * 60 * 1000 });

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    if (!config.production || req.secure) return next();
    if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(308, `https://${req.get('host')}${req.originalUrl}`);
    return res.status(403).json({ erreur: 'HTTPS requis.' });
  });

  // ------------------------------------------------------------------ API publique : lue par le site
  // avancement, description et photos de chaque poste (jamais le client ni les paiements)
  app.get('/api/avancement', async (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json({ ...(await lireAvancement(pool)), postes: await lirePostes(pool), notes: await lireNotes(pool) });
  });

  // propriétaire, prix et total payé de chaque villa, montrés sur le site (choix de l'utilisateur, 2 décembre 2026) ;
  // le détail des paiements (dates, notes) reste dans l'admin
  app.get('/api/ventes', async (req, res) => {
    res.set('Cache-Control', 'no-cache');
    const lots = {};
    for (const [lot, v] of Object.entries(await lireVentes(pool))) {
      const client = [v.prenom, v.nom].filter(Boolean).join(' ');
      if (client || v.prix) lots[lot] = { client, prix: v.prix, paye: v.paiements.reduce((a, p) => a + p.montant, 0) };
    }
    res.json({ lots });
  });

  app.get('/api/photos/:id', async (req, res) => {
    const id = idDe(req.params.id);
    const { rows } = id === null ? { rows: [] } : await pool.query('SELECT type, donnees FROM ja_photos WHERE id = $1', [id]);
    if (!rows[0]) return res.status(404).json({ erreur: 'Photo introuvable.' });
    res.set('Cache-Control', 'public, max-age=86400'); // une photo ne change jamais : une nouvelle a un nouveau numéro
    return res.type(rows[0].type).send(Buffer.from(rows[0].donnees));
  });

  // ------------------------------------------------------------------ admin (même origine, JSON, mot de passe partagé)
  const admin = express.Router();
  admin.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origine = req.get('origin');
    if (origine && origine !== `${req.protocol}://${req.get('host')}` && !(config.origines || []).includes(origine)) return res.status(403).json({ erreur: 'Origine refusée.' }); // sa propre adresse, ou le site sur Vercel (JA_ORIGINES)
    const type = req.get('content-type') || '';
    // corps bruts : photos (des postes, des réserves) et documents (PDF ou photo)
    const image = /^image\/(jpeg|png|webp)$/i.test(type);
    const brut = req.method === 'POST' && (
      (/^\/(photos\/|reserves\/item\/\d+\/photos\/)/.test(req.path) && image)
      || (/^\/documents\/\d+$/.test(req.path) && (image || /^application\/pdf$/i.test(type))));
    if (!brut && !/^application\/json\b/i.test(type)) return res.status(415).json({ erreur: 'Corps JSON attendu.' });
    return next();
  });
  admin.use(express.json({ limit: '64kb' }));
  // ---------------------------------------------------------------- comptes : un nom d'utilisateur et un mot de passe par personne
  const compteDe = async (identifiant) => (await pool.query('SELECT identifiant, empreinte, role, actif, sections FROM ja_comptes WHERE lower(identifiant) = lower($1)', [identifiant])).rows[0] || null;
  const nbComptes = async () => Number((await pool.query('SELECT count(*) AS n FROM ja_comptes')).rows[0].n);
  // ouvert s'il y a des comptes, ou un mot de passe de départ pour créer le premier
  const actif = async () => config.adminActif || (await nbComptes()) > 0;
  /** Le compte de la session, s'il existe toujours avec le même mot de passe ; sinon null. */
  async function estAdmin(req) {
    const s = auth.verify(cle, auth.readCookie(req, COOKIE));
    if (!s) return null;
    const c = await compteDe(s.identifiant);
    // compte supprimé, mot de passe changé ou compte désactivé : la session ne vaut plus
    return c && c.actif && c.identifiant === s.identifiant && auth.trace(c.empreinte) === s.trace ? { nom: c.identifiant, role: c.role, sections: sectionsDe(c) } : null;
  }
  // req.auteur : le compte connecté, inscrit dans l'historique
  const exigerAdmin = async (req, res, next) => {
    const s = await estAdmin(req);
    if (!s) return res.status(401).json({ erreur: 'Connexion requise.' });
    req.auteur = s.nom; req.role = s.role; req.sections = s.sections;
    return next();
  };
  const identifiantOk = (v) => { const t = texte(v, 40); return t && t.length >= 2 ? t : null; };
  const MIN_COMPTE = 8;
  // scrypt prend de la mémoire et du temps : quelques vérifications à la fois, pas plus (un petit dyno reste disponible)
  const MAX_VERIFICATIONS = 4;
  let verificationsEnCours = 0;

  admin.get('/session', async (req, res) => {
    const s = await estAdmin(req);
    res.json({ connecte: Boolean(s), actif: await actif(), nom: s ? s.nom : null, role: s ? s.role : null, sections: s ? s.sections : [] });
  });

  admin.post('/connexion', async (req, res) => {
    if (!(await actif())) return res.status(503).json({ erreur: `Admin fermé : aucun compte, et JA_ADMIN_PASSWORD n'est pas défini (${MIN_PASSWORD} caractères minimum).` });
    const ip = req.ip || 'inconnue';
    const attente = limiteur.retryAfter(ip);
    if (attente) {
      res.set('Retry-After', String(attente));
      return res.status(429).json({ erreur: 'Trop de tentatives. Réessayez dans quelques minutes.' });
    }
    // la tentative compte tout de suite (avant les accès à la base et le scrypt) : des essais envoyés en rafale sont tous comptés
    limiteur.fail(ip);
    if (verificationsEnCours >= MAX_VERIFICATIONS) return res.status(429).json({ erreur: 'Trop de connexions en même temps. Réessayez dans un instant.' });
    const b = req.body || {};
    const identifiant = identifiantOk(b.identifiant ?? b.nom);
    if (!identifiant) return res.status(400).json({ erreur: "Nom d'utilisateur : 2 à 40 caractères." });
    const donne = typeof b.motDePasse === 'string' ? b.motDePasse : '';
    verificationsEnCours++;
    let compte;
    try {
      compte = await compteDe(identifiant);
      // premier compte : le mot de passe de départ (JA_ADMIN_PASSWORD) le crée, si la table est encore vide ;
      // le nombre de comptes n'est lu que dans ce cas : un nom inconnu coûte le même temps qu'un nom connu
      if (!compte && donne && config.adminActif && auth.samePassword(donne, config.adminPassword) && (await nbComptes()) === 0) {
        const e = await auth.empreinte(donne);
        const cree = await transaction(pool, async (c) => {
          await c.query('SELECT pg_advisory_xact_lock(4857)'); // deux premières connexions en même temps : une seule crée le compte
          const r = await c.query("INSERT INTO ja_comptes (identifiant, empreinte, cree_par, role) SELECT $1, $2, $1, 'acces' WHERE NOT EXISTS (SELECT 1 FROM ja_comptes) ON CONFLICT DO NOTHING RETURNING identifiant", [identifiant, e]); // le premier compte gère les accès
          if (r.rows[0]) await noter(c, identifiant, null, 'Comptes', `Premier compte créé : ${identifiant}`);
          return Boolean(r.rows[0]);
        });
        if (!cree) return res.status(401).json({ erreur: "Nom d'utilisateur ou mot de passe incorrect." });
        compte = await compteDe(identifiant);
      } else if (!(await auth.bonMotDePasse(donne, compte && compte.empreinte))) {
        // secours : le gestionnaire des accès qui a perdu son mot de passe se reconnecte avec JA_ADMIN_PASSWORD
        // (réglé sur Heroku), qui devient son mot de passe ; personne d'autre ne peut le rétablir
        if (!(compte && compte.role === 'acces' && donne && config.adminActif && auth.samePassword(donne, config.adminPassword))) {
          return res.status(401).json({ erreur: "Nom d'utilisateur ou mot de passe incorrect." });
        }
        const e = await auth.empreinte(donne);
        await transaction(pool, async (c) => {
          await c.query('UPDATE ja_comptes SET empreinte = $2, modifie_le = now() WHERE identifiant = $1', [compte.identifiant, e]);
          await noter(c, compte.identifiant, null, 'Comptes', `Mot de passe du gestionnaire des accès rétabli avec JA_ADMIN_PASSWORD : ${compte.identifiant}`);
        });
        compte = await compteDe(compte.identifiant);
      }
    } finally {
      verificationsEnCours--;
    }
    if (!compte.actif) return res.status(403).json({ erreur: 'Ce compte est désactivé : voyez avec le gestionnaire des accès.' });
    limiteur.reset(ip);
    const { token, exp } = auth.issue(cle, config.sessionHeures, compte.identifiant, compte.empreinte);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', expires: new Date(exp) });
    return res.json({ connecte: true, nom: compte.identifiant, role: compte.role, sections: sectionsDe(compte) });
  });

  // gestionnaire des accès (le premier compte) : lui seul crée, réinitialise et supprime les comptes ; l'équipe ne voit que le sien
  const exigerAcces = (req, res, next) => (req.role === 'acces' ? next() : res.status(403).json({ erreur: 'Réservé au gestionnaire des accès.' }));
  // section exigée par une route (le gestionnaire des accès les a toutes)
  const exigerSection = (...noms) => (req, res, next) => (noms.some((n) => req.sections.includes(n)) ? next() : res.status(403).json({ erreur: 'Section non autorisée pour ce compte.' }));
  const listeComptes = async (req) => (await pool.query('SELECT identifiant, cree_le, cree_par, role, actif, sections FROM ja_comptes ORDER BY lower(identifiant)')).rows
    .filter((r) => req.role === 'acces' || r.identifiant === req.auteur)
    .map((r) => ({ identifiant: r.identifiant, creeLe: new Date(r.cree_le).toISOString(), creePar: r.cree_par, role: r.role, actif: r.actif, sections: sectionsDe(r) }));
  admin.get('/comptes', exigerAdmin, async (req, res) => res.json({ comptes: await listeComptes(req) }));

  admin.post('/comptes', exigerAdmin, exigerAcces, async (req, res) => {
    const b = req.body || {}, identifiant = identifiantOk(b.identifiant);
    if (!identifiant) return res.status(400).json({ erreur: "Nom d'utilisateur : 2 à 40 caractères." });
    if (!(typeof b.motDePasse === 'string' && b.motDePasse.length >= MIN_COMPTE && b.motDePasse.length <= 200)) return res.status(400).json({ erreur: `Mot de passe : ${MIN_COMPTE} caractères au moins.` });
    if (await compteDe(identifiant)) return res.status(409).json({ erreur: `Le compte « ${identifiant} » existe déjà.` });
    const e = await auth.empreinte(b.motDePasse);
    await transaction(pool, async (c) => {
      await c.query('INSERT INTO ja_comptes (identifiant, empreinte, cree_par) VALUES ($1, $2, $3)', [identifiant, e, req.auteur]);
      await noter(c, req.auteur, null, 'Comptes', `Compte créé : ${identifiant}`);
    });
    return res.json({ comptes: await listeComptes(req) });
  });

  // nouveau mot de passe d'un compte : ses sessions ouvertes se ferment (la trace du jeton ne correspond plus)
  admin.put('/comptes/:identifiant/mot-de-passe', exigerAdmin, async (req, res) => {
    const compte = await compteDe(req.params.identifiant);
    if (!compte) return res.status(404).json({ erreur: 'Compte introuvable.' });
    if (req.role !== 'acces' && compte.identifiant !== req.auteur) return res.status(403).json({ erreur: 'Réservé au gestionnaire des accès : changez seulement votre propre mot de passe.' });
    const m = req.body && req.body.motDePasse;
    if (!(typeof m === 'string' && m.length >= MIN_COMPTE && m.length <= 200)) return res.status(400).json({ erreur: `Mot de passe : ${MIN_COMPTE} caractères au moins.` });
    const e = await auth.empreinte(m);
    await transaction(pool, async (c) => {
      await c.query('UPDATE ja_comptes SET empreinte = $2, modifie_le = now() WHERE identifiant = $1', [compte.identifiant, e]);
      await noter(c, req.auteur, null, 'Comptes', `Mot de passe changé : ${compte.identifiant}`);
    });
    if (compte.identifiant === req.auteur) { // son propre mot de passe : on garde la session ouverte avec le nouveau
      const { token, exp } = auth.issue(cle, config.sessionHeures, compte.identifiant, e);
      res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', expires: new Date(exp) });
    }
    return res.json({ comptes: await listeComptes(req) });
  });

  // accès d'un compte de l'équipe : actif ou non, sections permises (le gestionnaire ne se règle pas lui-même)
  admin.put('/comptes/:identifiant/acces', exigerAdmin, exigerAcces, async (req, res) => {
    const compte = await compteDe(req.params.identifiant);
    if (!compte) return res.status(404).json({ erreur: 'Compte introuvable.' });
    if (compte.role === 'acces') return res.status(400).json({ erreur: 'Le gestionnaire des accès garde tous ses accès.' });
    const b = req.body || {};
    if (typeof b.actif !== 'boolean') return res.status(400).json({ erreur: 'Actif : oui ou non attendu.' });
    if (!Array.isArray(b.sections) || b.sections.some((s) => !SECTIONS.includes(s))) return res.status(400).json({ erreur: 'Sections inconnues.' });
    const sections = SECTIONS.filter((s) => b.sections.includes(s)), avant = sectionsDe(compte);
    const changes = [];
    if (compte.actif !== b.actif) changes.push(b.actif ? 'compte activé' : 'compte désactivé');
    const ajout = sections.filter((s) => !avant.includes(s)), retrait = avant.filter((s) => !sections.includes(s));
    if (ajout.length) changes.push(`sections ajoutées : ${ajout.join(', ')}`);
    if (retrait.length) changes.push(`sections retirées : ${retrait.join(', ')}`);
    await transaction(pool, async (c) => {
      await c.query('UPDATE ja_comptes SET actif = $2, sections = $3, modifie_le = now() WHERE identifiant = $1', [compte.identifiant, b.actif, JSON.stringify(sections)]);
      if (changes.length) await noter(c, req.auteur, null, 'Comptes', `Accès de ${compte.identifiant} : ${changes.join(' ; ')}`);
    });
    return res.json({ comptes: await listeComptes(req) });
  });

  admin.delete('/comptes/:identifiant', exigerAdmin, exigerAcces, async (req, res) => {
    const compte = await compteDe(req.params.identifiant);
    if (!compte) return res.status(404).json({ erreur: 'Compte introuvable.' });
    if (compte.identifiant === req.auteur) return res.status(400).json({ erreur: 'Vous ne pouvez pas supprimer votre propre compte.' });
    const fait = await transaction(pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(4857)'); // deux suppressions croisées en même temps : l'une après l'autre
      const r = await c.query(
        `DELETE FROM ja_comptes WHERE identifiant = $1 AND EXISTS (SELECT 1 FROM ja_comptes WHERE identifiant = $2)
           AND (SELECT count(*) FROM ja_comptes) > 1 RETURNING identifiant`, [compte.identifiant, req.auteur]);
      if (r.rows[0]) await noter(c, req.auteur, null, 'Comptes', `Compte supprimé : ${compte.identifiant}`);
      return Boolean(r.rows[0]);
    });
    if (!fait) return res.status(409).json({ erreur: 'Suppression impossible : il doit rester au moins un compte, et le vôtre doit exister.' });
    return res.json({ comptes: await listeComptes(req) });
  });

  admin.post('/deconnexion', (req, res) => {
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });
    res.json({ connecte: false });
  });

  // Remplace les valeurs envoyées pour une villa ; null efface le poste (« non renseigné »).
  admin.put('/avancement/:lot', exigerAdmin, exigerSection('travaux'), async (req, res) => {
    const lot = lotDe(req.params.lot);
    if (lot === null) return res.status(400).json({ erreur: 'Numéro de villa invalide.' });
    const postes = await lirePostes(pool);
    const v = valider(req.body && req.body.valeurs, postes);
    if (v.erreur) return res.status(400).json({ erreur: v.erreur });
    const parId = new Map(postes.map((p) => [p.id, p]));
    const valeur = (p, x) => (x === null ? 'non renseigné' : p.quantite ? `${x} sur ${p.quantite}` : `${x} %`);
    await transaction(pool, async (client) => {
      const avant = new Map((await client.query('SELECT poste, valeur FROM ja_avancement WHERE lot = $1', [lot])).rows.map((r) => [r.poste, Number(r.valeur)]));
      const changes = [];
      for (const [poste, x] of v.valeurs) {
        const ancien = avant.has(poste) ? avant.get(poste) : null;
        if (ancien === x) continue;
        if (x === null) await client.query('DELETE FROM ja_avancement WHERE lot = $1 AND poste = $2', [lot, poste]);
        else {
          await client.query(
            `INSERT INTO ja_avancement (lot, poste, valeur) VALUES ($1, $2, $3)
             ON CONFLICT (lot, poste) DO UPDATE SET valeur = EXCLUDED.valeur, modifie_le = now()`,
            [lot, poste, x],
          );
        }
        const p = parId.get(poste);
        changes.push(`${p.nom} : ${valeur(p, ancien)} → ${valeur(p, x)}`);
      }
      await noter(client, req.auteur, lot, 'Avancement', changes.join(' ; '));
    });
    const { lots, maj } = await lireAvancement(pool);
    return res.json({ lot, valeurs: lots[lot] || {}, maj: maj[lot] || null });
  });

  // ---------------------------------------------------------------- ventes : client, prix, échéancier, paiements
  const villaInvalide = (res) => res.status(400).json({ erreur: 'Numéro de villa invalide.' });
  const totalPaye = async (lot) => Number((await pool.query('SELECT COALESCE(SUM(montant), 0) AS t FROM ja_paiements WHERE lot = $1', [lot])).rows[0].t);

  admin.get('/ventes', exigerAdmin, exigerSection('vente'), async (req, res) => res.json({ ventes: await lireVentes(pool) }));

  admin.put('/ventes/:lot', exigerAdmin, exigerSection('vente'), async (req, res) => {
    const lot = lotDe(req.params.lot);
    if (lot === null) return villaInvalide(res);
    const { vente: v, erreur } = validerVente(req.body);
    if (erreur) return res.status(400).json({ erreur });
    const paye = await totalPaye(lot);
    if (paye > 0 && (v.prix === null || v.prix < paye)) return res.status(400).json({ erreur: `Le prix ne peut pas être inférieur aux ${dh(paye)} déjà payés.` });
    const avant = (await lireVentes(pool))[lot] || venteVide();
    v.mois = v.mois === undefined ? avant.mois : v.mois; v.debut = v.debut === undefined ? avant.debut : v.debut;
    const prochain = {
      date: v.prochainDate === undefined ? avant.prochain.date : v.prochainDate,
      montant: v.prochainMontant === undefined ? avant.prochain.montant : v.prochainMontant,
    };
    const client = (x) => [x.prenom, x.nom].filter(Boolean).join(' ') || 'non renseigné';
    const echeance = (p) => (p.date || p.montant ? `${p.montant ? dh(p.montant) : 'montant non renseigné'} le ${court(p.date)}` : 'non renseigné');
    const changes = [];
    if (avant.prenom !== v.prenom || avant.nom !== v.nom) changes.push(`Client : ${client(avant)} → ${client(v)}`);
    if (avant.prix !== v.prix) changes.push(`Prix : ${dhOu(avant.prix)} → ${dhOu(v.prix)}`);
    if (avant.mois !== v.mois || avant.debut !== v.debut) changes.push(`Échéancier : ${avant.mois} mois → ${v.mois} mois`);
    const autres = changes.length;
    if (avant.prochain.date !== prochain.date || avant.prochain.montant !== prochain.montant) changes.push(`Prochain paiement : ${echeance(avant.prochain)} → ${echeance(prochain)}`);
    await transaction(pool, async (c) => {
      await c.query(
        `INSERT INTO ja_ventes (lot, prenom, nom, prix, mois, debut, prochain_date, prochain_montant) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (lot) DO UPDATE SET prenom = EXCLUDED.prenom, nom = EXCLUDED.nom, prix = EXCLUDED.prix,
           mois = EXCLUDED.mois, debut = EXCLUDED.debut, prochain_date = EXCLUDED.prochain_date,
           prochain_montant = EXCLUDED.prochain_montant, modifie_le = now()`,
        [lot, v.prenom, v.nom, v.prix, v.mois, v.debut && `${v.debut}-01`, prochain.date, prochain.montant],
      );
      await noter(c, req.auteur, lot, autres ? 'Client et prix' : 'Prochain paiement', changes.join(' ; '));
    });
    return res.json({ lot, vente: (await lireVentes(pool))[lot] });
  });

  admin.post('/ventes/:lot/paiements', exigerAdmin, exigerSection('vente'), async (req, res) => {
    const lot = lotDe(req.params.lot);
    if (lot === null) return villaInvalide(res);
    const b = req.body || {};
    if (!montantOk(b.montant)) return res.status(400).json({ erreur: 'Montant : nombre entier de dirhams attendu.' });
    if (!jourOk(b.date)) return res.status(400).json({ erreur: 'Date du paiement : AAAA-MM-JJ attendu.' });
    const note = texte(b.note ?? '', 200);
    if (note === null) return res.status(400).json({ erreur: 'Note : 200 caractères au plus.' });
    const { rows } = await pool.query('SELECT prix FROM ja_ventes WHERE lot = $1', [lot]);
    if (!rows[0] || rows[0].prix == null) return res.status(400).json({ erreur: "Fixez d'abord le prix de vente." });
    const reste = Number(rows[0].prix) - (await totalPaye(lot));
    if (b.montant > reste) return res.status(400).json({ erreur: `Ce paiement dépasse le reste à payer (${dh(reste)}).` });
    await transaction(pool, async (c) => {
      await c.query('INSERT INTO ja_paiements (lot, montant, date, note) VALUES ($1, $2, $3, $4)', [lot, b.montant, b.date, note]);
      await noter(c, req.auteur, lot, 'Paiement client', `Paiement de ${dh(b.montant)} du ${long(b.date)} ajouté`);
    });
    return res.json({ lot, vente: (await lireVentes(pool))[lot] });
  });

  admin.delete('/paiements/:id', exigerAdmin, exigerSection('vente'), async (req, res) => {
    const id = idDe(req.params.id);
    const rows = id === null ? [] : await transaction(pool, async (c) => {
      const r = (await c.query("DELETE FROM ja_paiements WHERE id = $1 RETURNING lot, montant, to_char(date, 'YYYY-MM-DD') AS date", [id])).rows;
      if (r[0]) await noter(c, req.auteur, r[0].lot, 'Paiement client', `Paiement de ${dh(Number(r[0].montant))} du ${long(r[0].date)} supprimé`);
      return r;
    });
    if (!rows[0]) return res.status(404).json({ erreur: 'Paiement introuvable.' });
    const lot = rows[0].lot;
    return res.json({ lot, vente: (await lireVentes(pool))[lot] || venteVide() });
  });

  // ---------------------------------------------------------------- description et photos de chaque poste
  const posteInvalide = async (req, res) => {
    if (lotDe(req.params.lot) === null) return villaInvalide(res);
    if (!(await lirePostes(pool)).some((p) => p.id === req.params.poste)) return res.status(400).json({ erreur: 'Poste inconnu.' });
    return null;
  };
  const nomDuPoste = async (id) => ((await lirePostes(pool)).find((p) => p.id === id) || { nom: id }).nom;

  admin.get('/notes', exigerAdmin, exigerSection('travaux'), async (req, res) => res.json({ notes: await lireNotes(pool) }));

  admin.put('/notes/:lot/:poste', exigerAdmin, exigerSection('travaux'), async (req, res) => {
    if (await posteInvalide(req, res)) return undefined;
    const lot = Number(req.params.lot), { poste } = req.params;
    const description = texte(req.body && req.body.description, 2000, true);
    if (description === null) return res.status(400).json({ erreur: 'Description : 2 000 caractères au plus.' });
    const avant = (await noteDe(pool, lot, poste)).description;
    if (avant !== description) {
      const nom = await nomDuPoste(poste);
      await transaction(pool, async (c) => {
        if (description === '') await c.query('DELETE FROM ja_notes WHERE lot = $1 AND poste = $2', [lot, poste]);
        else {
          await c.query(
            `INSERT INTO ja_notes (lot, poste, description) VALUES ($1, $2, $3)
             ON CONFLICT (lot, poste) DO UPDATE SET description = EXCLUDED.description, modifie_le = now()`,
            [lot, poste, description],
          );
        }
        await noter(c, req.auteur, lot, 'Description', `Description de ${nom} ${!avant ? 'ajoutée' : description ? 'modifiée' : 'effacée'}`);
      });
    }
    return res.json({ lot, poste, note: await noteDe(pool, lot, poste) });
  });

  // corps brut : la photo, déjà réduite par la page admin
  admin.post('/photos/:lot/:poste', exigerAdmin, exigerSection('travaux'), express.raw({ type: IMAGES, limit: '4mb' }), async (req, res) => {
    if (await posteInvalide(req, res)) return undefined;
    const lot = Number(req.params.lot), { poste } = req.params;
    const type = Buffer.isBuffer(req.body) ? typeImage(req.body) : null;
    if (!type) return res.status(400).json({ erreur: 'Photo JPEG, PNG ou WebP attendue.' });
    const n = Number((await pool.query('SELECT count(*) AS n FROM ja_photos WHERE lot = $1 AND poste = $2', [lot, poste])).rows[0].n);
    if (n >= MAX_PHOTOS) return res.status(400).json({ erreur: `${MAX_PHOTOS} photos au plus par poste.` });
    const nom = await nomDuPoste(poste);
    await transaction(pool, async (c) => {
      await c.query('INSERT INTO ja_photos (lot, poste, type, donnees) VALUES ($1, $2, $3, $4)', [lot, poste, type, req.body]);
      await noter(c, req.auteur, lot, 'Photo', `Photo ajoutée à ${nom}`);
    });
    return res.json({ lot, poste, note: await noteDe(pool, lot, poste) });
  });

  admin.delete('/photos/:id', exigerAdmin, exigerSection('travaux'), async (req, res) => {
    const id = idDe(req.params.id);
    const postes = await lirePostes(pool);
    const rows = id === null ? [] : await transaction(pool, async (c) => {
      const r = (await c.query('DELETE FROM ja_photos WHERE id = $1 RETURNING lot, poste', [id])).rows;
      if (r[0]) await noter(c, req.auteur, r[0].lot, 'Photo', `Photo supprimée de ${(postes.find((p) => p.id === r[0].poste) || { nom: r[0].poste }).nom}`);
      return r;
    });
    if (!rows[0]) return res.status(404).json({ erreur: 'Photo introuvable.' });
    const { lot, poste } = rows[0];
    return res.json({ lot, poste, note: await noteDe(pool, lot, poste) });
  });

  // ---------------------------------------------------------------- réglages : postes du tableau d'avancement
  admin.get('/postes', exigerAdmin, async (req, res) => res.json({ postes: await lirePostes(pool), depart: POSTES_DEFAUT }));

  // publie la liste : ordre, noms, façon de compter ; un poste retiré garde ses chiffres (ils reviennent s'il est remis)
  admin.put('/postes', exigerAdmin, exigerSection('postes'), async (req, res) => {
    const { postes, erreur } = validerPostes(req.body && req.body.postes);
    if (erreur) return res.status(400).json({ erreur });
    const avant = await lirePostes(pool);
    if (JSON.stringify(avant) === JSON.stringify(postes)) return res.json({ postes });
    const anciens = new Map(avant.map((p) => [p.id, p])), ids = new Set(postes.map((p) => p.id));
    const gardes = postes.filter((p) => anciens.has(p.id));
    const changes = [
      ['Ajoutés', postes.filter((p) => !anciens.has(p.id)).map((p) => p.nom)],
      ['Retirés', avant.filter((p) => !ids.has(p.id)).map((p) => p.nom)],
      ['Renommés', gardes.filter((p) => anciens.get(p.id).nom !== p.nom).map((p) => `${anciens.get(p.id).nom} → ${p.nom}`)],
      ['Façon de compter', gardes.filter((p) => (anciens.get(p.id).quantite || null) !== (p.quantite || null)).map((p) => `${p.nom} : ${p.quantite ? `${p.quantite} éléments` : 'pourcentage'}`)],
    ].filter(([, l]) => l.length).map(([t, l]) => `${t} : ${l.join(', ')}`);
    await transaction(pool, async (client) => {
      await client.query(
        `INSERT INTO ja_reglages (cle, valeur) VALUES ('postes', $1)
         ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur, modifie_le = now()`,
        [JSON.stringify(postes)],
      );
      // un poste passé en nombre d'éléments : les chiffres au-delà du nouveau maximum sont ramenés au maximum
      for (const p of postes) await client.query('UPDATE ja_avancement SET valeur = $1, modifie_le = now() WHERE poste = $2 AND valeur > $1', [p.quantite || 100, p.id]);
      await noter(client, req.auteur, null, 'Postes', changes.join(' ; ') || 'Ordre des postes modifié');
    });
    return res.json({ postes });
  });

  // ---------------------------------------------------------------- planning et paiements du prestataire, par poste
  // planning (dates) et prestataires (marché, échéances) partagent les lignes de ja_suivi : chacun ne voit que ses champs
  const masquerSuivi = (req, parLot) => {
    const plan = req.sections.includes('planning'), presta = req.sections.includes('prestataires');
    for (const lignes of Object.values(parLot)) for (const s of Object.values(lignes)) {
      if (!plan) { s.debut = null; s.fin = null; }
      if (!presta) { s.montant = null; s.echeances = echeancesVides(); }
    }
    return parLot;
  };
  admin.get('/suivi', exigerAdmin, exigerSection('planning', 'prestataires'), async (req, res) => res.json({ parts: PARTS, suivi: masquerSuivi(req, await lireSuivi(pool)) }));

  // remplace les postes donnés ; null efface la ligne du poste
  admin.put('/suivi/:lot', exigerAdmin, exigerSection('planning', 'prestataires'), async (req, res) => {
    const lot = lotDe(req.params.lot);
    if (lot === null) return villaInvalide(res);
    const postes = await lirePostes(pool);
    const v = validerSuivi(req.body && req.body.postes, postes, aujourdhui());
    if (v.erreur) return res.status(400).json({ erreur: v.erreur });
    const noms = new Map(postes.map((p) => [p.id, p.nom]));
    let suivi;
    try {
    suivi = await transaction(pool, async (c) => {
      const avant = (await lireSuivi(c, lot))[lot] || {};
      const ecritsPlan = [], ecritsPresta = [];
      const plan = req.sections.includes('planning'), presta = req.sections.includes('prestataires');
      for (const [poste, donne] of v.suivi) {
        const nom = noms.get(poste), a = avant[poste];
        let s = donne;
        if (!(plan && presta)) { // champs d'une section non permise : on garde ce qui est en base
          const base = a || suiviVide(), n = donne || suiviVide();
          s = { entreprise: plan ? n.entreprise : base.entreprise, debut: plan ? n.debut : base.debut, fin: plan ? n.fin : base.fin,
            montant: presta ? n.montant : base.montant, echeances: presta ? n.echeances : base.echeances };
          if (s.debut && s.fin && s.fin < s.debut) throw Object.assign(new Error(`${nom} : la fin précède le début.`), { statut: 400 }); // annule toute la transaction
          const vide = !s.entreprise && !s.debut && !s.fin && s.montant == null && s.echeances.every((e) => !e.date && !e.paye);
          if (vide) s = null;
        }
        if (s === null) {
          if (a) ecritsPlan.push(`${nom} : planning et paiements effacés`);
          await c.query('DELETE FROM ja_suivi WHERE lot = $1 AND poste = $2', [lot, poste]);
          continue;
        }
        await c.query(
          `INSERT INTO ja_suivi (lot, poste, entreprise, debut, fin, montant, echeances) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (lot, poste) DO UPDATE SET entreprise = EXCLUDED.entreprise, debut = EXCLUDED.debut, fin = EXCLUDED.fin,
             montant = EXCLUDED.montant, echeances = EXCLUDED.echeances, modifie_le = now()`,
          [lot, poste, s.entreprise, s.debut, s.fin, s.montant, JSON.stringify(s.echeances)],
        );
        ecartsSuivi(nom, a || suiviVide(), s, ecritsPlan, ecritsPresta);
      }
      // deux lignes : l'historique se filtre par section (planning d'un côté, montants des prestataires de l'autre)
      await noter(c, req.auteur, lot, 'Planning', ecritsPlan.join(' ; '));
      await noter(c, req.auteur, lot, 'Prestataire', ecritsPresta.join(' ; '));
      return { suivi: (await lireSuivi(c, lot))[lot] || {} };
    });
    } catch (e) {
      if (e.statut === 400) return res.status(400).json({ erreur: e.message });
      throw e;
    }
    return res.json({ lot, suivi: masquerSuivi(req, { [lot]: suivi.suivi })[lot] });
  });

  // ---------------------------------------------------------------- historique des modifications
  // lignes de l'historique qu'un compte ne voit qu'avec la section correspondante (les montants restent cachés ailleurs aussi)
  const QUOI_SECTION = { 'Paiement client': 'vente', 'Client et prix': 'vente', 'Prochain paiement': 'vente', Prestataire: 'prestataires', Planning: 'planning', Réserve: 'reserves', Document: 'reserves' };
  admin.get('/journal', exigerAdmin, exigerSection('historique'), async (req, res) => {
    const donne = req.query.lot !== undefined, lot = donne ? lotDe(String(req.query.lot)) : null;
    if (donne && lot === null) return villaInvalide(res);
    const caches = Object.keys(QUOI_SECTION).filter((q) => !req.sections.includes(QUOI_SECTION[q]));
    if (req.role !== 'acces') caches.push('Comptes'); // les accès des comptes : le gestionnaire seulement
    const { rows } = await pool.query(
      `SELECT id, quand, auteur, lot, quoi, detail FROM ja_journal WHERE NOT (quoi = ANY($1::text[]))${donne ? " AND (lot = $2 OR (lot IS NULL AND quoi = 'Postes'))" : ''} ORDER BY quand DESC, id DESC LIMIT 300`,
      donne ? [caches, lot] : [caches],
    );
    res.json({ journal: rows.map((r) => ({ id: r.id, quand: iso(r.quand), auteur: r.auteur, lot: r.lot, quoi: r.quoi, detail: r.detail })) });
  });

  // ---------------------------------------------------------------- réserves : défauts, modifications, photos avant et après
  const envoyerReserves = async (res, lot) => res.json({ lot, reserves: (await lireReserves(pool, lot))[lot] || [] });
  const reserveDe = async (id) => (id === null ? null : (await pool.query('SELECT id, lot, statut, description FROM ja_reserves WHERE id = $1', [id])).rows[0] || null);
  const reserveIntrouvable = (res) => res.status(404).json({ erreur: 'Réserve introuvable.' });

  admin.get('/reserves', exigerAdmin, exigerSection('reserves'), async (req, res) => res.json({ reserves: await lireReserves(pool) }));

  admin.post('/reserves/:lot', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const lot = lotDe(req.params.lot);
    if (lot === null) return villaInvalide(res);
    const b = req.body || {}, poste = b.poste ?? null;
    const postes = await lirePostes(pool), p = postes.find((x) => x.id === poste);
    if (poste !== null && !p) return res.status(400).json({ erreur: 'Poste inconnu.' });
    if (b.nature !== 'defaut' && b.nature !== 'modification') return res.status(400).json({ erreur: 'Nature : défaut ou modification.' });
    const description = texte(b.description, 1000, true);
    if (!description) return res.status(400).json({ erreur: 'Description : 1 à 1 000 caractères.' });
    await transaction(pool, async (c) => {
      await c.query('INSERT INTO ja_reserves (lot, poste, nature, description, cree_par) VALUES ($1, $2, $3, $4, $5)', [lot, poste, b.nature, description, req.auteur]);
      const genre = b.nature === 'defaut' ? 'Défaut' : 'Modification à faire';
      await noter(c, req.auteur, lot, 'Réserve', `${genre} ajouté${b.nature === 'defaut' ? '' : 'e'}${p ? ` (${p.nom})` : ''} : « ${extrait(description)} »`);
    });
    return envoyerReserves(res, lot);
  });

  // lever (corrigée) ou rouvrir une réserve
  admin.put('/reserves/item/:id', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const r = await reserveDe(idDe(req.params.id));
    if (!r) return reserveIntrouvable(res);
    const statut = req.body && req.body.statut;
    if (statut !== 'ouverte' && statut !== 'levee') return res.status(400).json({ erreur: 'Statut : ouverte ou levee.' });
    if (statut !== r.statut) {
      await transaction(pool, async (c) => {
        if (statut === 'levee') await c.query("UPDATE ja_reserves SET statut = 'levee', leve_le = now(), leve_par = $2 WHERE id = $1", [r.id, req.auteur]);
        else await c.query("UPDATE ja_reserves SET statut = 'ouverte', leve_le = NULL, leve_par = NULL WHERE id = $1", [r.id]);
        await noter(c, req.auteur, r.lot, 'Réserve', `Réserve « ${extrait(r.description)} » ${statut === 'levee' ? 'levée' : 'rouverte'}`);
      });
    }
    return envoyerReserves(res, r.lot);
  });

  admin.delete('/reserves/item/:id', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const r = await reserveDe(idDe(req.params.id));
    if (!r) return reserveIntrouvable(res);
    await transaction(pool, async (c) => {
      await c.query('DELETE FROM ja_reserve_photos WHERE reserve = $1', [r.id]);
      await c.query('DELETE FROM ja_reserves WHERE id = $1', [r.id]);
      await noter(c, req.auteur, r.lot, 'Réserve', `Réserve « ${extrait(r.description)} » supprimée`);
    });
    return envoyerReserves(res, r.lot);
  });

  // corps brut : la photo, déjà réduite par la page admin
  admin.post('/reserves/item/:id/photos/:moment', exigerAdmin, exigerSection('reserves'), express.raw({ type: IMAGES, limit: '4mb' }), async (req, res) => {
    const r = await reserveDe(idDe(req.params.id));
    if (!r) return reserveIntrouvable(res);
    const { moment } = req.params;
    if (moment !== 'avant' && moment !== 'apres') return res.status(400).json({ erreur: 'Photo avant ou après correction.' });
    const type = Buffer.isBuffer(req.body) ? typeImage(req.body) : null;
    if (!type) return res.status(400).json({ erreur: 'Photo JPEG, PNG ou WebP attendue.' });
    const quand = moment === 'avant' ? 'avant' : 'après';
    const n = Number((await pool.query('SELECT count(*) AS n FROM ja_reserve_photos WHERE reserve = $1 AND moment = $2', [r.id, moment])).rows[0].n);
    if (n >= MAX_PHOTOS_RESERVE) return res.status(400).json({ erreur: `${MAX_PHOTOS_RESERVE} photos au plus ${quand} correction.` });
    await transaction(pool, async (c) => {
      await c.query('INSERT INTO ja_reserve_photos (reserve, moment, type, donnees) VALUES ($1, $2, $3, $4)', [r.id, moment, type, req.body]);
      await noter(c, req.auteur, r.lot, 'Réserve', `Photo ${quand} correction ajoutée à la réserve « ${extrait(r.description)} »`);
    });
    return envoyerReserves(res, r.lot);
  });

  admin.get('/reserves/photos/:id', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const id = idDe(req.params.id);
    const { rows } = id === null ? { rows: [] } : await pool.query('SELECT type, donnees FROM ja_reserve_photos WHERE id = $1', [id]);
    if (!rows[0]) return res.status(404).json({ erreur: 'Photo introuvable.' });
    res.set('Cache-Control', 'private, no-cache'); // revalidée à chaque fois : plus visible après la déconnexion
    return res.type(rows[0].type).send(Buffer.from(rows[0].donnees));
  });

  admin.delete('/reserves/photos/:id', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const id = idDe(req.params.id);
    const rows = id === null ? [] : await transaction(pool, async (c) => {
      const d = (await c.query(
        `DELETE FROM ja_reserve_photos p USING ja_reserves r WHERE p.id = $1 AND r.id = p.reserve
         RETURNING r.lot, r.description, p.moment`, [id])).rows;
      if (d[0]) await noter(c, req.auteur, d[0].lot, 'Réserve', `Photo ${d[0].moment === 'avant' ? 'avant' : 'après'} correction supprimée de la réserve « ${extrait(d[0].description)} »`);
      return d;
    });
    if (!rows[0]) return res.status(404).json({ erreur: 'Photo introuvable.' });
    return envoyerReserves(res, rows[0].lot);
  });

  // ---------------------------------------------------------------- documents : PV de réception (PDF ou photo)
  const envoyerDocuments = async (res, lot) => res.json({ lot, documents: (await lireDocuments(pool, lot))[lot] || [] });

  admin.get('/documents', exigerAdmin, exigerSection('reserves'), async (req, res) => res.json({ documents: await lireDocuments(pool) }));

  admin.post('/documents/:lot', exigerAdmin, exigerSection('reserves'), express.raw({ type: ['application/pdf', ...IMAGES], limit: '4mb' }), async (req, res) => {
    const lot = lotDe(req.params.lot);
    if (lot === null) return villaInvalide(res);
    const nom = texte(req.query.nom, 120);
    if (!nom) return res.status(400).json({ erreur: 'Nom du fichier : 1 à 120 caractères.' });
    const type = Buffer.isBuffer(req.body) ? typeDocument(req.body) : null;
    if (!type) return res.status(400).json({ erreur: 'PDF, JPEG, PNG ou WebP attendu.' });
    const n = Number((await pool.query('SELECT count(*) AS n FROM ja_documents WHERE lot = $1', [lot])).rows[0].n);
    if (n >= MAX_DOCUMENTS) return res.status(400).json({ erreur: `${MAX_DOCUMENTS} documents au plus par villa.` });
    await transaction(pool, async (c) => {
      await c.query('INSERT INTO ja_documents (lot, nom, type, donnees, cree_par) VALUES ($1, $2, $3, $4, $5)', [lot, nom, type, req.body, req.auteur]);
      await noter(c, req.auteur, lot, 'Document', `Document ajouté : ${nom}`);
    });
    return envoyerDocuments(res, lot);
  });

  admin.get('/documents/:id', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const id = idDe(req.params.id);
    const { rows } = id === null ? { rows: [] } : await pool.query('SELECT nom, type, donnees FROM ja_documents WHERE id = $1', [id]);
    if (!rows[0]) return res.status(404).json({ erreur: 'Document introuvable.' });
    res.set('Content-Disposition', disposition(rows[0].nom));
    return res.type(rows[0].type).send(Buffer.from(rows[0].donnees));
  });

  admin.delete('/documents/:id', exigerAdmin, exigerSection('reserves'), async (req, res) => {
    const id = idDe(req.params.id);
    const rows = id === null ? [] : await transaction(pool, async (c) => {
      const d = (await c.query('DELETE FROM ja_documents WHERE id = $1 RETURNING lot, nom', [id])).rows;
      if (d[0]) await noter(c, req.auteur, d[0].lot, 'Document', `Document supprimé : ${d[0].nom}`);
      return d;
    });
    if (!rows[0]) return res.status(404).json({ erreur: 'Document introuvable.' });
    return envoyerDocuments(res, rows[0].lot);
  });

  admin.use((req, res) => res.status(404).json({ erreur: 'Introuvable.' }));
  app.use('/api/admin', admin);
  app.use('/api', (req, res) => res.status(404).json({ erreur: 'Introuvable.' }));

  // ------------------------------------------------------------------ page admin et site (pas le code du serveur)
  app.use('/admin', (req, res, next) => {
    res.set('Content-Security-Policy', ADMIN_CSP);
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Cache-Control', 'no-cache');
    next();
  }, express.static(path.join(FRONT, 'admin')));
  app.use((req, res, next) => {
    res.set('Content-Security-Policy', SITE_CSP);
    next();
  });
  for (const d of ['js', 'css', 'data', 'img', 'fonts', 'modeles', 'vendor', 'video']) app.use(`/${d}`, express.static(path.join(FRONT, d)));
  app.get('/', (req, res) => res.sendFile(path.join(FRONT, 'index.html')));

  app.use((req, res) => res.status(404).json({ erreur: 'Introuvable.' }));
  // Quatre arguments : c'est ce qui en fait le gestionnaire d'erreurs d'Express.
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ erreur: 'JSON illisible.' });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ erreur: 'Requête trop lourde.' });
    console.error('[ja]', req.method, req.originalUrl, err);
    return res.status(500).json({ erreur: 'Erreur interne.' });
  });
  return app;
}

async function main() {
  let nouveau = null;
  if (process.env.NODE_ENV !== 'production') {
    const fichier = path.join(RACINE, '.env');
    nouveau = preparerEnvLocal(fichier);
    lireEnv(fichier);
  }
  const config = lireConfig();
  const pool = await ouvrirBase(config);
  await preparer(pool);
  if (!config.adminActif && Number((await pool.query('SELECT count(*) AS n FROM ja_comptes')).rows[0].n) === 0) console.warn(`[ja] admin fermé : aucun compte ; définissez JA_ADMIN_PASSWORD (${MIN_PASSWORD} caractères minimum) pour créer le premier.`);
  const server = creerApp({ pool, config }).listen(config.port, function () {
    const url = `http://localhost:${this.address().port}`;
    console.log(`[ja] Les Jardins d’Assiya sur ${url}${pool.embedded ? ' (base embarquée, dossier .data/)' : ''} ; admin : ${url}/admin`);
    if (nouveau) console.log(`[ja] mot de passe admin, affiché cette fois seulement (il reste dans le fichier .env) : ${nouveau}`);
  });
  const arreter = () => {
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', arreter);
  process.on('SIGINT', arreter);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('[ja] démarrage impossible :', e.message || e);
    process.exit(1);
  });
}

module.exports = { creerApp, lireConfig, preparer, preparerEnvLocal, transaction, valider, validerPostes };
