'use strict';

/* Serveur des Jardins d’Assiya : avancement des travaux (API publique, admin par mot de passe) sur base embarquée. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ouvrirBase } = require('../lib/base');
const { creerApp, lireConfig, preparer, preparerEnvLocal } = require('../serveur');

const MDP = 'mot-de-passe-de-test';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lm-'));
const json = (corps, cookie) => ({ headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(corps) });

test('avancement : lecture publique, écriture réservée à l\'admin, valeurs vérifiées', async (t) => {
  const config = lireConfig({ JA_ADMIN_PASSWORD: MDP, JA_DATA_DIR: tmp() });
  const pool = await ouvrirBase(config);
  await preparer(pool);
  const server = await new Promise((ok) => { const s = creerApp({ pool, config }).listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise((ok) => server.close(() => pool.end().then(ok))));
  const base = `http://127.0.0.1:${server.address().port}`;
  const put = (lot, valeurs, cookie, extra = {}) => fetch(`${base}/api/admin/avancement/${lot}`, { method: 'PUT', ...json({ valeurs }, cookie), ...extra });

  const vide = await (await fetch(`${base}/api/avancement`)).json();
  assert.deepEqual({ lots: vide.lots, maj: vide.maj, notes: vide.notes }, { lots: {}, maj: {}, notes: {} });
  assert.equal(vide.postes.length, 32, 'liste de départ des postes');
  assert.equal((await put(8, { terrassement: 100 })).status, 401, 'sans session : refusé');

  const mauvais = await fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json({ motDePasse: 'faux', nom: 'Testeur' }) });
  assert.equal(mauvais.status, 401);
  const bon = await fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json({ motDePasse: MDP, nom: 'Testeur' }) });
  assert.equal(bon.status, 200);
  const cookie = bon.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^ja_admin=v3\./);
  assert.match(bon.headers.get('set-cookie'), /HttpOnly/i);

  const r = await put(8, { terrassement: 100, 'gros-oeuvre': 80, 'salles-de-bain': 1 }, cookie);
  assert.equal(r.status, 200);
  const corps = await r.json();
  assert.deepEqual(corps.valeurs, { terrassement: 100, 'gros-oeuvre': 80, 'salles-de-bain': 1 });
  assert.ok(corps.maj, 'date de mise à jour renvoyée');

  assert.equal((await put(8, { terrassement: null }, cookie)).status, 200, 'null efface le poste');
  const lu = await (await fetch(`${base}/api/avancement`)).json();
  assert.deepEqual(lu.lots, { 8: { 'gros-oeuvre': 80, 'salles-de-bain': 1 } });
  assert.ok(lu.maj[8]);

  for (const [lot, valeurs, pourquoi] of [
    [19, { terrassement: 10 }, 'villa inexistante'],
    [10, { inconnu: 10 }, 'poste inconnu'],
    [10, { terrassement: 101 }, 'plus de 100 %'],
    [10, { 'salles-de-bain': 5 }, 'plus que la quantité'],
    [10, { terrassement: 12.5 }, 'pas un entier'],
    [10, { terrassement: '50' }, 'texte'],
    [10, { ['__proto__']: 1 }, 'clé piégée'],
  ]) assert.equal((await put(lot, valeurs, cookie)).status, 400, pourquoi);
  assert.deepEqual((await (await fetch(`${base}/api/avancement`)).json()).lots, lu.lots, 'les refus ne changent rien');

  assert.equal((await put(10, { terrassement: 5 }, cookie, { headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'https://ailleurs.example' } })).status, 403, 'autre origine');
  assert.equal((await put(10, { terrassement: 5 }, cookie, { headers: { 'Content-Type': 'text/plain', Cookie: cookie } })).status, 415, 'pas du JSON');
});

// serveur sur base embarquée neuve, et session admin ouverte
async function demarrer(t) {
  const config = lireConfig({ JA_ADMIN_PASSWORD: MDP, JA_DATA_DIR: tmp() });
  const pool = await ouvrirBase(config);
  await preparer(pool);
  const server = await new Promise((ok) => { const s = creerApp({ pool, config }).listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise((ok) => server.close(() => pool.end().then(ok))));
  const base = `http://127.0.0.1:${server.address().port}`;
  const bon = await fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json({ motDePasse: MDP, nom: 'Testeur' }) });
  return { base, cookie: bon.headers.get('set-cookie').split(';')[0] };
}

test('ventes : client, prix et paiements réservés à l\'admin, montants vérifiés, absents de l\'API publique', async (t) => {
  const { base, cookie } = await demarrer(t);
  const envoi = (methode, url, corps, c = cookie) => fetch(`${base}/api/admin${url}`, { method: methode, ...json(corps, c) });
  const vente = { prenom: 'Salma', nom: 'Bennani', prix: 3600000, mois: 12, debut: '2027-01' };

  assert.equal((await fetch(`${base}/api/admin/ventes`)).status, 401, 'lecture sans session : refusée');
  assert.equal((await envoi('PUT', '/ventes/6', vente, '')).status, 401, 'écriture sans session : refusée');
  assert.equal((await envoi('POST', '/ventes/6/paiements', { montant: 1000, date: '2027-01-05', note: '' })).status, 400, 'pas de paiement sans prix');

  let r = await envoi('PUT', '/ventes/6', vente);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).vente, { ...vente, prochain: { date: null, montant: null }, paiements: [] });

  r = await envoi('PUT', '/ventes/7', { prenom: '', nom: 'Sans échéancier', prix: 3800000 });
  assert.equal(r.status, 200, 'client et prix seuls, comme les envoie l\'admin');
  assert.deepEqual([(await r.json()).vente.mois, (await envoi('PUT', '/ventes/7', { nom: 'x' })).status], [12, 200]);
  r = await envoi('PUT', '/ventes/6', { prenom: 'Salma', nom: 'Bennani', prix: 3600000 }); // l'admin n'envoie plus l'échéancier
  assert.deepEqual([(await r.json()).vente.debut], ['2027-01'], "un enregistrement sans échéancier garde celui qui existe");

  r = await envoi('POST', '/ventes/6/paiements', { montant: 300000, date: '2027-01-05', note: 'Virement' });
  assert.equal(r.status, 200);
  r = await envoi('POST', '/ventes/6/paiements', { montant: 200000, date: '2026-12-20', note: '' });
  const v = (await r.json()).vente;
  assert.deepEqual(v.paiements.map((p) => [p.montant, p.date, p.note]), [[200000, '2026-12-20', ''], [300000, '2027-01-05', 'Virement']], 'triés par date');

  for (const [corps, pourquoi] of [
    [{ montant: 3200000, date: '2027-02-01', note: '' }, 'au-delà du reste à payer'],
    [{ montant: 0, date: '2027-02-01', note: '' }, 'montant nul'],
    [{ montant: 10.5, date: '2027-02-01', note: '' }, 'pas un entier'],
    [{ montant: '1000', date: '2027-02-01', note: '' }, 'texte'],
    [{ montant: 1000, date: '2027-02-30', note: '' }, 'date impossible'],
    [{ montant: 1000, date: '01/02/2027', note: '' }, 'date mal écrite'],
    [{ montant: 1000, date: '2027-02-01', note: 'x'.repeat(201) }, 'note trop longue'],
  ]) assert.equal((await envoi('POST', '/ventes/6/paiements', corps)).status, 400, pourquoi);
  assert.equal((await envoi('POST', '/ventes/19/paiements', { montant: 1000, date: '2027-02-01', note: '' })).status, 400, 'villa inexistante');

  for (const [corps, pourquoi] of [
    [{ ...vente, prix: 400000 }, 'prix sous le total payé'],
    [{ ...vente, prix: null }, 'prix retiré alors que des paiements existent'],
    [{ ...vente, mois: 0 }, 'échéancier vide'],
    [{ ...vente, debut: '2027-13' }, 'mois impossible'],
    [{ ...vente, nom: 'x'.repeat(81) }, 'nom trop long'],
    [{ ...vente, prenom: 'a\u0007b' }, 'caractère de contrôle'],
  ]) assert.equal((await envoi('PUT', '/ventes/6', corps)).status, 400, pourquoi);

  r = await envoi('DELETE', `/paiements/${v.paiements[0].id}`, {});
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).vente.paiements.map((p) => p.montant), [300000]);
  assert.equal((await envoi('DELETE', `/paiements/${v.paiements[0].id}`, {})).status, 404, 'déjà supprimé');

  const tout = await (await fetch(`${base}/api/admin/ventes`, { headers: { Cookie: cookie } })).json();
  assert.equal(tout.ventes[6].prenom, 'Salma');
  const publique = await (await fetch(`${base}/api/avancement`)).text();
  assert.doesNotMatch(publique, /Salma|Bennani|3600000|prix|paiement/i, "rien de la vente dans l'avancement");
  const ventes = await (await fetch(`${base}/api/ventes`)).json(); // le site montre propriétaire, prix et total payé
  assert.deepEqual(ventes.lots[6], { client: 'Salma Bennani', prix: 3600000, paye: 300000 });
  assert.deepEqual(ventes.lots[7], { client: 'x', prix: null, paye: 0 });
  assert.doesNotMatch(JSON.stringify(ventes), /Virement|2027-01-05/, 'ni les dates ni les notes des paiements');
});

test('postes : description et photos saisies par l\'admin, lues par le site, images vérifiées', async (t) => {
  const { base, cookie } = await demarrer(t);
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]);
  const photo = (url, corps, type = 'image/jpeg', c = cookie) => fetch(`${base}/api/admin/photos${url}`, { method: 'POST', headers: { 'Content-Type': type, ...(c ? { Cookie: c } : {}) }, body: corps });
  const notes = (url, corps) => fetch(`${base}/api/admin/notes${url}`, { method: 'PUT', ...json(corps, cookie) });

  assert.equal((await photo('/6/gros-oeuvre', JPEG, 'image/jpeg', '')).status, 401, 'sans session : refusé');
  assert.equal((await fetch(`${base}/api/admin/notes`)).status, 401);

  let r = await notes('/6/gros-oeuvre', { description: 'Dalle du premier coulée.\nReste : acrotères.' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).note.description, 'Dalle du premier coulée.\nReste : acrotères.');
  assert.equal((await notes('/6/inconnu', { description: 'x' })).status, 400, 'poste inconnu');
  assert.equal((await notes('/19/gros-oeuvre', { description: 'x' })).status, 400, 'villa inexistante');
  assert.equal((await notes('/6/gros-oeuvre', { description: 'x'.repeat(2001) })).status, 400, 'trop long');

  r = await photo('/6/gros-oeuvre', JPEG);
  assert.equal(r.status, 200);
  const [id] = (await r.json()).note.photos;
  assert.equal((await photo('/6/gros-oeuvre', Buffer.from('<svg onload=alert(1)>'.padEnd(40)), 'image/png')).status, 400, 'pas une image');
  assert.equal((await photo('/6/gros-oeuvre', JPEG, 'text/html')).status, 415, 'type refusé');
  assert.equal((await photo('/6/gros-oeuvre', Buffer.alloc(5 * 1024 * 1024))).status, 413, 'trop lourde');

  const lue = await fetch(`${base}/api/photos/${id}`);
  assert.equal(lue.headers.get('content-type'), 'image/jpeg', 'photo lue par le site, sans session');
  assert.deepEqual(Buffer.from(await lue.arrayBuffer()), JPEG);
  const publique = await (await fetch(`${base}/api/avancement`)).json();
  assert.deepEqual(publique.notes[6]['gros-oeuvre'], { description: 'Dalle du premier coulée.\nReste : acrotères.', photos: [id] }, 'description et photos montrées sur le site');

  for (let i = 1; i < 8; i++) assert.equal((await photo('/6/gros-oeuvre', JPEG)).status, 200);
  assert.equal((await photo('/6/gros-oeuvre', JPEG)).status, 400, '8 photos au plus');

  const tout = await (await fetch(`${base}/api/admin/notes`, { headers: { Cookie: cookie } })).json();
  assert.equal(tout.notes[6]['gros-oeuvre'].photos.length, 8);
  r = await fetch(`${base}/api/admin/photos/${id}`, { method: 'DELETE', ...json({}, cookie) });
  assert.equal((await r.json()).note.photos.length, 7);
  assert.equal((await notes('/6/gros-oeuvre', { description: '' })).status, 200, 'description vide : effacée');
  assert.equal((await fetch(`${base}/api/photos/${id}`)).status, 404, 'photo supprimée : plus servie');
  assert.equal((await (await fetch(`${base}/api/avancement`)).json()).notes[6]['gros-oeuvre'].description, '');
});

test('réglages : postes du tableau publiés par l\'admin, chiffres gardés, valeurs vérifiées', async (t) => {
  const { base, cookie } = await demarrer(t);
  const publier = (postes, c = cookie) => fetch(`${base}/api/admin/postes`, { method: 'PUT', ...json({ postes }, c) });
  const saisir = (valeurs) => fetch(`${base}/api/admin/avancement/3`, { method: 'PUT', ...json({ valeurs }, cookie) });

  assert.equal((await fetch(`${base}/api/admin/postes`)).status, 401, 'lecture sans session : refusée');
  assert.equal((await publier([{ nom: 'Terrassement' }], '')).status, 401, 'publication sans session : refusée');
  assert.equal((await saisir({ terrassement: 100, 'salles-de-bain': 3 })).status, 200);

  // renommer garde l'identifiant et les chiffres ; un nouveau poste reçoit un identifiant tiré de son nom ;
  // un poste passé en nombre d'éléments voit ses chiffres ramenés au maximum
  let r = await publier([
    { id: 'terrassement', nom: 'Terrassement général', quantite: 2 },
    { id: 'salles-de-bain', nom: 'Salles de bain', quantite: 4 },
    { nom: 'Clôture & portail' },
    { nom: 'Clôture & portail' },
  ]);
  assert.equal(r.status, 200);
  const { postes } = await r.json();
  assert.deepEqual(postes.map((p) => p.id), ['terrassement', 'salles-de-bain', 'cloture-portail', 'cloture-portail-2']);
  const lu = await (await fetch(`${base}/api/avancement`)).json();
  assert.deepEqual(lu.postes, postes, 'le site lit la liste publiée');
  assert.deepEqual(lu.lots[3], { terrassement: 2, 'salles-de-bain': 3 }, '100 % devient 2 sur 2, le reste ne bouge pas');

  assert.equal((await saisir({ 'cloture-portail': 40 })).status, 200, 'nouveau poste : saisie acceptée');
  assert.equal((await saisir({ fondations: 10 })).status, 400, 'poste retiré : saisie refusée');
  assert.equal((await fetch(`${base}/api/admin/notes/3/fondations`, { method: 'PUT', ...json({ description: 'x' }, cookie) })).status, 400, 'poste retiré : pas de description');

  for (const [liste, pourquoi] of [
    [[], 'liste vide'],
    [Array.from({ length: 61 }, (_, i) => ({ nom: `Poste ${i}` })), 'trop de postes'],
    [[{ nom: '' }], 'sans nom'],
    [[{ nom: 'x'.repeat(81) }], 'nom trop long'],
    [[{ nom: 'A', quantite: 0 }], 'quantité nulle'],
    [[{ nom: 'A', quantite: 2.5 }], 'quantité non entière'],
    [[{ id: 'a', nom: 'A' }, { id: 'a', nom: 'B' }], 'identifiants en double'],
    [[{ id: 'Mauvais id', nom: 'A' }], 'identifiant mal formé'],
    ['terrassement', 'pas une liste'],
  ]) assert.equal((await publier(liste)).status, 400, pourquoi);
  assert.deepEqual((await (await fetch(`${base}/api/avancement`)).json()).postes, postes, 'les refus ne changent rien');
});

test('le serveur ne livre que le site et la page admin, pas son code ni ses secrets', async (t) => {
  const config = lireConfig({ JA_ADMIN_PASSWORD: MDP, JA_DATA_DIR: tmp() });
  const pool = await ouvrirBase(config);
  await preparer(pool);
  const server = await new Promise((ok) => { const s = creerApp({ pool, config }).listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise((ok) => server.close(() => pool.end().then(ok))));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const p of ['/', '/admin/', '/data/avancement.json', '/js/app.js', '/modeles/villa.glb', '/vendor/three/three.module.min.js']) assert.equal((await fetch(base + p)).status, 200, p);
  for (const p of ['/serveur.js', '/backend/serveur.js', '/.env', '/backend/test/serveur.test.js', '/.data/pglite', '/backend/lib/auth.js', '/lib/auth.js', '/package.json', '/base-de-donnees/schema.sql', '/frontend/index.html']) assert.equal((await fetch(base + p)).status, 404, p);
  assert.match((await fetch(`${base}/admin/`)).headers.get('content-security-policy'), /script-src 'self'/);
});

test('premier lancement local : mot de passe tiré au hasard, gardé, jamais remplacé', () => {
  const fichier = path.join(tmp(), '.env');
  const mdp = preparerEnvLocal(fichier);
  assert.match(mdp, /^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
  assert.equal(fs.statSync(fichier).mode & 0o777, 0o600, 'lisible par son seul propriétaire');
  assert.equal(preparerEnvLocal(fichier), null, 'un second lancement ne change rien');
  assert.equal(lireConfig({ JA_ADMIN_PASSWORD: mdp }).adminActif, true);
  assert.equal(lireConfig({ DATABASE_URL: 'postgres://a/b', JA_DATABASE_URL: 'postgres://c/d' }).databaseUrl, 'postgres://c/d', 'JA_DATABASE_URL passe avant');
});

test('site sur Vercel : l\'admin accepte les modifications venues de JA_ORIGINES, refuse les autres', async (t) => {
  const config = lireConfig({ JA_ADMIN_PASSWORD: MDP, JA_DATA_DIR: tmp(), JA_ORIGINES: ' https://jardins-assiya.vercel.app/ , https://www.exemple.ma' });
  assert.deepEqual(config.origines, ['https://jardins-assiya.vercel.app', 'https://www.exemple.ma']);
  const pool = await ouvrirBase(config);
  await preparer(pool);
  const server = await new Promise((ok) => { const s = creerApp({ pool, config }).listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise((ok) => server.close(() => pool.end().then(ok))));
  const base = `http://127.0.0.1:${server.address().port}`;
  const connexion = (origine) => fetch(`${base}/api/admin/connexion`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origine }, body: JSON.stringify({ motDePasse: MDP, nom: 'Testeur' }) });
  assert.equal((await connexion('https://jardins-assiya.vercel.app')).status, 200, 'le site sur Vercel');
  assert.equal((await connexion(base)).status, 200, 'sa propre adresse');
  assert.equal((await connexion('https://pirate.example')).status, 403, 'une autre adresse');
});
