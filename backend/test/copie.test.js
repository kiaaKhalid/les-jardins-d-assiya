'use strict';

/* Copie de la base locale vers une autre base PostgreSQL (ici deux bases embarquées) : tout passe, rien ne se perd. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ouvrirBase } = require('../lib/base');
const { creerApp, lireConfig, preparer } = require('../serveur');
const { copier, dejaRemplies } = require('../../base-de-donnees/copier');

const MDP = 'mot-de-passe-de-test';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lm-copie-'));
const json = (corps, cookie) => ({ headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(corps) });

test('copie : avancement, postes, ventes, paiements, descriptions, photos, planning, historique, réserves et documents arrivent intacts', async (t) => {
  // base source remplie par l'admin, comme en local
  const config = lireConfig({ JA_ADMIN_PASSWORD: MDP, JA_DATA_DIR: tmp() });
  const source = await ouvrirBase(config);
  await preparer(source);
  const server = await new Promise((ok) => { const s = creerApp({ pool: source, config }).listen(0, '127.0.0.1', () => ok(s)); });
  const cible = await ouvrirBase({ databaseUrl: '', production: false, dataDir: tmp() });
  t.after(() => new Promise((ok) => server.close(() => Promise.all([source.end(), cible.end()]).then(ok))));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = (await fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json({ motDePasse: MDP, nom: 'Testeur' }) })).headers.get('set-cookie').split(';')[0];
  const envoi = (m, url, corps) => fetch(`${base}/api/admin${url}`, { method: m, ...json(corps, cookie) });
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 3)]);

  await envoi('PUT', '/postes', { postes: [{ id: 'terrassement', nom: 'Terrassement' }, { nom: 'Escalier en marbre' }] });
  await envoi('PUT', '/avancement/4', { valeurs: { terrassement: 60, 'escalier-en-marbre': 10 } });
  await envoi('PUT', '/ventes/4', { prenom: '', nom: 'Client Test', prix: 5000000, mois: 12, debut: '2027-01', prochainDate: '2027-03-01', prochainMontant: 400000 });
  await envoi('POST', '/ventes/4/paiements', { montant: 250000, date: '2027-01-15', note: 'Virement' });
  await envoi('PUT', '/notes/4/terrassement', { description: 'Fouilles terminées.' });
  await fetch(`${base}/api/admin/photos/4/terrassement`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Cookie: cookie }, body: JPEG });
  const echeances = [{ date: '2027-01-02', paye: true, payeLe: '2027-01-03' }, { date: null, paye: false, payeLe: null }, { date: null, paye: false, payeLe: null }];
  await envoi('PUT', '/suivi/4', { postes: { terrassement: { entreprise: 'TP Atlas', debut: '2027-01-02', fin: '2027-01-31', montant: 90000, echeances } } });
  const reserve = (await (await envoi('POST', '/reserves/4', { poste: 'terrassement', nature: 'defaut', description: 'Talus à reprendre' })).json()).reserves[0];
  await fetch(`${base}/api/admin/reserves/item/${reserve.id}/photos/avant`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Cookie: cookie }, body: JPEG });
  const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
  await fetch(`${base}/api/admin/documents/4?nom=PV.pdf`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', Cookie: cookie }, body: PDF });

  const bilan = await copier(source, cible);
  assert.deepEqual(bilan, {
    ja_reglages: 1, ja_avancement: 2, ja_ventes: 1, ja_paiements: 1, ja_notes: 1, ja_photos: 1,
    ja_suivi: 1, ja_journal: 12, ja_reserves: 1, ja_reserve_photos: 1, ja_documents: 1, ja_comptes: 1,
  });

  const un = async (sql) => (await cible.query(sql)).rows[0];
  const pr = await un("SELECT to_char(prochain_date, 'YYYY-MM-DD') AS d, prochain_montant AS m FROM ja_ventes WHERE lot = 4");
  assert.deepEqual([pr.d, Number(pr.m)], ['2027-03-01', 400000]);
  const s = await un("SELECT entreprise, to_char(debut, 'YYYY-MM-DD') AS debut, to_char(fin, 'YYYY-MM-DD') AS fin, echeances FROM ja_suivi");
  assert.deepEqual([s.entreprise, s.debut, s.fin, JSON.parse(s.echeances)], ['TP Atlas', '2027-01-02', '2027-01-31', echeances]);
  assert.equal((await un('SELECT auteur FROM ja_journal ORDER BY id DESC LIMIT 1')).auteur, 'Testeur');
  assert.equal((await un('SELECT cree_par FROM ja_reserves')).cree_par, 'Testeur');
  assert.deepEqual(Buffer.from((await un('SELECT donnees FROM ja_reserve_photos')).donnees), JPEG);
  assert.deepEqual(Buffer.from((await un('SELECT donnees FROM ja_documents')).donnees), PDF);
  assert.ok((await un("INSERT INTO ja_journal (auteur, quoi) VALUES ('x', 'y') RETURNING id")).id > 10, 'numéros de l\'historique repartis après ceux copiés');

  assert.equal(JSON.parse((await un("SELECT valeur FROM ja_reglages WHERE cle = 'postes'")).valeur)[1].id, 'escalier-en-marbre');
  assert.equal(Number((await un("SELECT valeur FROM ja_avancement WHERE lot = 4 AND poste = 'terrassement'")).valeur), 60);
  const v = await un("SELECT nom, prix, to_char(debut, 'YYYY-MM-DD') AS debut FROM ja_ventes WHERE lot = 4");
  assert.deepEqual([v.nom, Number(v.prix), v.debut], ['Client Test', 5000000, '2027-01-01']);
  const p = await un("SELECT montant, to_char(date, 'YYYY-MM-DD') AS date, note FROM ja_paiements");
  assert.deepEqual([Number(p.montant), p.date, p.note], [250000, '2027-01-15', 'Virement'], 'la date ne glisse pas d\'un jour');
  assert.equal((await un('SELECT description FROM ja_notes')).description, 'Fouilles terminées.');
  assert.deepEqual(Buffer.from((await un('SELECT donnees FROM ja_photos')).donnees), JPEG, 'photo identique à l\'octet près');

  // les numéros suivants ne heurtent pas ceux copiés ; une seconde copie remplace sans doubler
  const nouveau = await un("INSERT INTO ja_paiements (lot, montant, date) VALUES (4, 1, '2027-02-01') RETURNING id");
  assert.ok(nouveau.id > 1);
  await copier(source, cible);
  assert.equal(Number((await un('SELECT count(*) AS n FROM ja_photos')).n), 1);
  // garde-fou de npm run base:copier : une base en ligne qui a déjà des lignes numérotées est signalée
  assert.ok((await dejaRemplies(cible)).numerotees.includes('ja_reserves'));
});
