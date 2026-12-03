'use strict';

/* Admin : auteur des modifications, historique, prochain paiement, planning, réserves et documents (base embarquée). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ouvrirBase } = require('../lib/base');
const { creerApp, lireConfig, preparer } = require('../serveur');

const MDP = 'mot-de-passe-de-test';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lm-suivi-'));
const json = (corps, cookie) => ({ headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(corps) });
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]);

// serveur sur base embarquée neuve, et session admin ouverte au nom de « Testeur »
async function demarrer(t) {
  const config = lireConfig({ JA_ADMIN_PASSWORD: MDP, JA_DATA_DIR: tmp() });
  const pool = await ouvrirBase(config);
  await preparer(pool);
  await preparer(pool); // le schéma s'applique à chaque démarrage, sans erreur
  const server = await new Promise((ok) => { const s = creerApp({ pool, config }).listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise((ok) => server.close(() => pool.end().then(ok))));
  const base = `http://127.0.0.1:${server.address().port}`;
  const bon = await fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json({ motDePasse: MDP, nom: 'Testeur' }) });
  const cookie = bon.headers.get('set-cookie').split(';')[0];
  const journal = async (q = '') => (await (await fetch(`${base}/api/admin/journal${q}`, { headers: { Cookie: cookie } })).json()).journal;
  return { base, cookie, journal };
}

test('comptes : un nom d\'utilisateur et un mot de passe par personne, gardés dans la session et l\'historique', async (t) => {
  const { base, cookie, journal } = await demarrer(t); // « Testeur » : premier compte, créé avec le mot de passe de départ
  const connexion = (corps) => fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json(corps) });
  const comptes = (m, url, corps, c = cookie) => fetch(`${base}/api/admin/comptes${url}`, { method: m, ...json(corps, c) });
  for (const [corps, pourquoi] of [
    [{ motDePasse: MDP }, 'sans nom'],
    [{ motDePasse: MDP, identifiant: ' a ' }, 'nom trop court'],
    [{ motDePasse: MDP, identifiant: 'x'.repeat(41) }, 'nom trop long'],
    [{ motDePasse: MDP, identifiant: 'Sa\u0007lma' }, 'caractère de contrôle'],
  ]) {
    const r = await connexion(corps);
    assert.equal(r.status, 400, pourquoi);
    assert.equal((await r.json()).erreur, "Nom d'utilisateur : 2 à 40 caractères.");
  }
  // un compte existe : le mot de passe de départ ne crée plus rien, un inconnu est refusé
  const inconnu = await connexion({ motDePasse: MDP, identifiant: 'Ali Ében' });
  assert.equal(inconnu.status, 401);
  assert.equal((await inconnu.json()).erreur, "Nom d'utilisateur ou mot de passe incorrect.");
  assert.equal((await connexion({ motDePasse: 'faux-faux', identifiant: 'testeur' })).status, 401, 'mauvais mot de passe');
  assert.equal((await connexion({ motDePasse: MDP, identifiant: 'TESTEUR' })).status, 200, 'nom sans tenir compte des majuscules');

  assert.equal((await comptes('POST', '', { identifiant: 'Ali Ében', motDePasse: 'court' })).status, 400, 'mot de passe trop court');
  assert.equal((await comptes('POST', '', { identifiant: 'Ali Ében', motDePasse: 'secret-ali' }, '')).status, 401, 'sans session');
  let r = await comptes('POST', '', { identifiant: '  Ali Ében ', motDePasse: 'secret-ali' });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).comptes.map((c) => [c.identifiant, c.creePar]), [['Ali Ében', 'Testeur'], ['Testeur', 'Testeur']]);
  assert.equal((await comptes('POST', '', { identifiant: 'ali ében', motDePasse: 'secret-ali' })).status, 409, 'déjà pris');
  assert.doesNotMatch(JSON.stringify(await (await comptes('GET', '', undefined)).json()), /secret-ali|scrypt/, 'ni mot de passe ni empreinte');

  const ali = await connexion({ motDePasse: 'secret-ali', identifiant: 'ali ében' });
  assert.deepEqual(await ali.json(), { connecte: true, nom: 'Ali Ében', role: 'equipe', sections: ['travaux', 'planning', 'prestataires', 'reserves', 'vente', 'historique', 'postes'] });
  const cAli = ali.headers.get('set-cookie').split(';')[0];
  assert.match(cAli, /^ja_admin=v3\.\d{13}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await (await fetch(`${base}/api/admin/session`, { headers: { Cookie: cAli } })).json(), { connecte: true, actif: true, nom: 'Ali Ében', role: 'equipe', sections: ['travaux', 'planning', 'prestataires', 'reserves', 'vente', 'historique', 'postes'] });
  assert.deepEqual(await (await fetch(`${base}/api/admin/session`)).json(), { connecte: false, actif: true, nom: null, role: null, sections: [] });
  assert.equal((await (await fetch(`${base}/api/admin/session`, { headers: { Cookie: cookie } })).json()).role, 'acces', 'le premier compte gère les accès');
  // l'équipe : ne voit que son compte, ne crée, ne réinitialise ni ne supprime les autres ; change son propre mot de passe
  assert.deepEqual((await (await comptes('GET', '', undefined, cAli)).json()).comptes.map((c) => c.identifiant), ['Ali Ében']);
  assert.equal((await comptes('POST', '', { identifiant: 'Intrus', motDePasse: 'secret-intrus' }, cAli)).status, 403);
  assert.equal((await comptes('PUT', '/Testeur/mot-de-passe', { motDePasse: 'pris-par-ali' }, cAli)).status, 403);
  assert.equal((await comptes('DELETE', '/Testeur', {}, cAli)).status, 403);
  assert.equal((await connexion({ motDePasse: MDP, identifiant: 'Testeur' })).status, 200, 'le gestionnaire garde son mot de passe');
  assert.equal((await connexion({ motDePasse: MDP, identifiant: 'Ali Ében' })).status, 401, 'JA_ADMIN_PASSWORD ne sert pas pour un compte de l\'équipe');
  for (const vieux of [`ja_admin=v1.${Date.now() + 3600e3}.${'A'.repeat(43)}`, `ja_admin=v2.${Date.now() + 3600e3}.QWxp.${'A'.repeat(43)}`]) {
    assert.equal((await fetch(`${base}/api/admin/ventes`, { headers: { Cookie: vieux } })).status, 401, 'anciens jetons refusés');
  }
  const [, exp, , tr, sig] = cAli.split('=')[1].split('.');
  const falsifie = `ja_admin=v3.${exp}.${Buffer.from('Testeur').toString('base64url')}.${tr}.${sig}`;
  assert.equal((await fetch(`${base}/api/admin/ventes`, { headers: { Cookie: falsifie } })).status, 401, 'compte changé : signature fausse');

  const saisir = (valeurs, c, lot = 5) => fetch(`${base}/api/admin/avancement/${lot}`, { method: 'PUT', ...json({ valeurs }, c) });
  assert.equal((await fetch(`${base}/api/admin/journal`)).status, 401);
  assert.equal((await saisir({ 'gros-oeuvre': 40, 'salles-de-bain': 1 }, cAli)).status, 200);
  let j = await journal('?lot=5');
  assert.equal(j.length, 1);
  assert.deepEqual([j[0].auteur, j[0].lot, j[0].quoi], ['Ali Ében', 5, 'Avancement']);
  assert.match(j[0].detail, /Gros .uvre : non renseigné → 40 %/);
  assert.match(j[0].detail, /non renseigné → 1 sur \d+/);
  assert.ok(!Number.isNaN(Date.parse(j[0].quand)));

  assert.equal((await saisir({ 'gros-oeuvre': 40 }, cookie)).status, 200);
  assert.equal((await journal('?lot=5')).length, 1, 'rien de changé : pas de ligne');
  await saisir({ 'gros-oeuvre': 60, 'salles-de-bain': null }, cookie);
  j = await journal('?lot=5');
  assert.deepEqual([j.length, j[0].auteur], [2, 'Testeur'], 'la plus récente en premier');
  assert.match(j[0].detail, /40 % → 60 %/);
  await saisir({ terrassement: 10 }, cookie, 6);
  assert.equal((await journal('?lot=5')).length, 2);
  assert.equal((await journal()).filter((l) => l.quoi !== 'Comptes').length, 3, 'sans villa : tout');
  assert.equal((await fetch(`${base}/api/admin/journal?lot=19`, { headers: { Cookie: cookie } })).status, 400);

  await fetch(`${base}/api/admin/postes`, { method: 'PUT', ...json({ postes: [{ id: 'terrassement', nom: 'Terrassement' }, { nom: 'Piscine' }] }, cookie) });
  j = await journal();
  assert.deepEqual([j[0].quoi, j[0].lot], ['Postes', null]);
  assert.match(j[0].detail, /Ajoutés : Piscine/);
  assert.equal((await journal('?lot=5'))[0].quoi, 'Postes', 'la liste des postes est dans l\'historique de chaque villa');

  // nouveau mot de passe : les sessions ouvertes du compte se ferment ; on ne supprime pas son propre compte
  assert.equal((await comptes('PUT', '/Ali%20%C3%89ben/mot-de-passe', { motDePasse: 'nouveau-ali' })).status, 200);
  assert.equal((await fetch(`${base}/api/admin/ventes`, { headers: { Cookie: cAli } })).status, 401, 'ancienne session fermée');
  assert.equal((await connexion({ motDePasse: 'nouveau-ali', identifiant: 'Ali Ében' })).status, 200);
  assert.equal((await comptes('DELETE', '/Testeur', {})).status, 400, 'pas son propre compte');
  assert.equal((await comptes('DELETE', '/ali%20%C3%A9ben', {})).status, 200);
  assert.equal((await connexion({ motDePasse: 'nouveau-ali', identifiant: 'Ali Ében' })).status, 401, 'compte supprimé');
  const c = (await journal()).filter((l) => l.quoi === 'Comptes').map((l) => l.detail);
  assert.deepEqual(c, ['Compte supprimé : Ali Ében', 'Mot de passe changé : Ali Ében', 'Compte créé : Ali Ében', 'Premier compte créé : Testeur']);

  // secours : le gestionnaire qui a changé (et oublié) son mot de passe revient avec JA_ADMIN_PASSWORD
  assert.equal((await comptes('PUT', '/Testeur/mot-de-passe', { motDePasse: 'oublie-depuis' })).status, 200);
  assert.equal((await connexion({ motDePasse: MDP, identifiant: 'Testeur' })).status, 200, 'JA_ADMIN_PASSWORD rétablit le gestionnaire');
  assert.equal((await connexion({ motDePasse: 'oublie-depuis', identifiant: 'Testeur' })).status, 401, 'ancien mot de passe remplacé');
});

test('ventes : prochain paiement du client, réservé à l\'admin', async (t) => {
  const { base, cookie, journal } = await demarrer(t);
  const mettre = (corps) => fetch(`${base}/api/admin/ventes/3`, { method: 'PUT', ...json(corps, cookie) });
  let r = await mettre({ nom: 'Client', prix: 4000000, prochainDate: '2027-01-05', prochainMontant: 300000 });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).vente.prochain, { date: '2027-01-05', montant: 300000 });
  assert.equal((await journal('?lot=3'))[0].quoi, 'Client et prix');
  r = await mettre({ nom: 'Client', prix: 4000000 });
  assert.deepEqual((await r.json()).vente.prochain, { date: '2027-01-05', montant: 300000 }, 'absent : inchangé');
  assert.equal((await journal('?lot=3')).length, 1, 'rien de changé');
  r = await mettre({ nom: 'Client', prix: 4000000, prochainDate: '2027-02-05', prochainMontant: null });
  assert.deepEqual((await r.json()).vente.prochain, { date: '2027-02-05', montant: null }, 'null : effacé');
  const j = await journal('?lot=3');
  assert.equal(j[0].quoi, 'Prochain paiement');
  assert.match(j[0].detail, /05\/01\/2027 → .*05\/02\/2027/);
  for (const [corps, pourquoi] of [
    [{ nom: 'Client', prix: 4000000, prochainDate: '2027-02-30' }, 'date impossible'],
    [{ nom: 'Client', prix: 4000000, prochainMontant: 0 }, 'montant nul'],
    [{ nom: 'Client', prix: 4000000, prochainMontant: '1000' }, 'texte'],
  ]) assert.equal((await mettre(corps)).status, 400, pourquoi);
  const tout = await (await fetch(`${base}/api/admin/ventes`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual(tout.ventes[3].prochain, { date: '2027-02-05', montant: null });
  assert.doesNotMatch(await (await fetch(`${base}/api/ventes`)).text(), /prochain|2027-02-05/, 'jamais dans l\'API publique');

  await fetch(`${base}/api/admin/ventes/3/paiements`, { method: 'POST', ...json({ montant: 300000, date: '2027-01-05', note: '' }, cookie) });
  const p = await journal('?lot=3');
  assert.equal(p[0].quoi, 'Paiement client');
  assert.match(p[0].detail, /^Paiement de 300.000 DH du 5 janvier 2027 ajouté$/);
});

test('suivi : planning et paiements du prestataire par poste, valeurs vérifiées', async (t) => {
  const { base, cookie, journal } = await demarrer(t);
  const mettre = (lot, postes, c = cookie) => fetch(`${base}/api/admin/suivi/${lot}`, { method: 'PUT', ...json({ postes }, c) });
  const vides = [0, 1, 2].map(() => ({ date: null, paye: false, payeLe: null }));
  const carrelage = {
    entreprise: 'SARL Eau', debut: '2027-01-02', fin: '2027-01-12', montant: 120000,
    echeances: [{ date: '2027-01-02', paye: true, payeLe: null }, { date: '2027-01-10', paye: false, payeLe: '2027-01-09' }, { date: null, paye: false, payeLe: null }],
  };
  assert.equal((await fetch(`${base}/api/admin/suivi`)).status, 401);
  assert.equal((await mettre(4, { carrelage }, '')).status, 401);

  let r = await mettre(4, { carrelage });
  assert.equal(r.status, 200);
  const corps = await r.json();
  assert.equal(corps.lot, 4);
  const lu = corps.suivi.carrelage;
  assert.match(lu.echeances[0].payeLe, /^\d{4}-\d{2}-\d{2}$/, 'payée sans date : payée aujourd\'hui');
  assert.equal(lu.echeances[1].payeLe, null, 'non payée : pas de date de paiement');
  assert.deepEqual({ ...lu, echeances: lu.echeances.map((e) => e.date) }, { ...carrelage, echeances: ['2027-01-02', '2027-01-10', null] });
  const tout = await (await fetch(`${base}/api/admin/suivi`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual(tout, { parts: [50, 40, 10], suivi: { 4: { carrelage: lu } } });

  assert.deepEqual((await journal('?lot=4')).map((l) => l.quoi), ['Prestataire', 'Planning'], 'planning et montants : deux lignes');
  await mettre(4, { carrelage: lu });
  assert.equal((await journal('?lot=4')).length, 2, 'rien de changé');
  await mettre(4, { carrelage: { ...lu, fin: '2027-01-20' } });
  assert.equal((await journal('?lot=4'))[0].detail, 'Fin de Carrelage : 12/01/2027 → 20/01/2027');
  await mettre(4, { carrelage: { ...lu, fin: '2027-01-20', montant: 130000 } });
  assert.equal((await journal('?lot=4'))[0].quoi, 'Prestataire');

  for (const [postes, pourquoi] of [
    [{ inconnu: { ...carrelage } }, 'poste inconnu'],
    [{ carrelage: { ...carrelage, fin: '2027-01-01' } }, 'fin avant le début'],
    [{ carrelage: { ...carrelage, debut: '2027-02-30' } }, 'date impossible'],
    [{ carrelage: { ...carrelage, entreprise: 'x'.repeat(81) } }, 'entreprise trop longue'],
    [{ carrelage: { ...carrelage, montant: 0 } }, 'montant nul'],
    [{ carrelage: { ...carrelage, echeances: vides.slice(0, 2) } }, 'deux échéances'],
    [{ carrelage: { ...carrelage, echeances: [{ date: null, paye: 'oui', payeLe: null }, ...vides.slice(1)] } }, 'payé pas booléen'],
    [{ carrelage: { ...carrelage, echeances: [{ date: '05/01/2027', paye: false, payeLe: null }, ...vides.slice(1)] } }, 'date mal écrite'],
    [{ carrelage: 'x' }, 'pas un objet'],
  ]) {
    const e = await mettre(4, postes);
    assert.equal(e.status, 400, pourquoi);
    if (pourquoi === 'fin avant le début') assert.match((await e.json()).erreur, /Carrelage/, 'le message nomme le poste');
  }
  assert.equal((await mettre(19, { carrelage })).status, 400, 'villa inexistante');

  r = await mettre(4, { carrelage: null });
  assert.deepEqual((await r.json()).suivi, {}, 'null efface');
  assert.match((await journal('?lot=4'))[0].detail, /effacés/);
});

test('réserves : défauts et modifications, levée, photos avant et après, suppression', async (t) => {
  const { base, cookie, journal } = await demarrer(t);
  const envoi = (m, url, corps, c = cookie) => fetch(`${base}/api/admin/reserves${url}`, { method: m, ...json(corps, c) });
  const photo = (url, corps = JPEG, type = 'image/jpeg', c = cookie) => fetch(`${base}/api/admin/reserves${url}`, { method: 'POST', headers: { 'Content-Type': type, ...(c ? { Cookie: c } : {}) }, body: corps });
  const de = async (r, id) => (await r.json()).reserves.find((x) => x.id === id);

  assert.equal((await fetch(`${base}/api/admin/reserves`)).status, 401);
  assert.equal((await envoi('POST', '/2', { poste: null, nature: 'defaut', description: 'x' }, '')).status, 401);
  for (const [corps, pourquoi] of [
    [{ poste: 'inconnu', nature: 'defaut', description: 'Fissure' }, 'poste inconnu'],
    [{ poste: null, nature: 'autre', description: 'Fissure' }, 'nature inconnue'],
    [{ poste: null, nature: 'defaut', description: '  ' }, 'description vide'],
    [{ poste: null, nature: 'defaut', description: 'x'.repeat(1001) }, 'description trop longue'],
  ]) assert.equal((await envoi('POST', '/2', corps)).status, 400, pourquoi);

  let r = await envoi('POST', '/2', { poste: 'carrelage', nature: 'defaut', description: 'Fuite sous l\'évier' });
  assert.equal(r.status, 200);
  const [fuite] = (await r.json()).reserves;
  assert.deepEqual({ ...fuite, creeLe: typeof fuite.creeLe }, {
    id: fuite.id, poste: 'carrelage', nature: 'defaut', description: 'Fuite sous l\'évier', statut: 'ouverte',
    creeLe: 'string', creePar: 'Testeur', leveLe: null, levePar: null, photos: { avant: [], apres: [] },
  });
  r = await envoi('POST', '/2', { nature: 'modification', description: 'Déplacer la prise' });
  const corps = await r.json();
  assert.deepEqual([corps.lot, corps.reserves.map((x) => x.description)], [2, ['Déplacer la prise', 'Fuite sous l\'évier']], 'les plus récentes en premier');

  r = await envoi('PUT', `/item/${fuite.id}`, { statut: 'levee' });
  const lues = (await r.json()).reserves;
  assert.deepEqual(lues.map((x) => x.statut), ['ouverte', 'levee'], 'ouvertes d\'abord');
  assert.equal(lues[1].levePar, 'Testeur');
  assert.ok(lues[1].leveLe);
  assert.equal((await envoi('PUT', `/item/${fuite.id}`, { statut: 'fermee' })).status, 400);
  const rouverte = await de(await envoi('PUT', `/item/${fuite.id}`, { statut: 'ouverte' }), fuite.id);
  assert.deepEqual([rouverte.statut, rouverte.leveLe, rouverte.levePar], ['ouverte', null, null], 'rouverte');

  r = await photo(`/item/${fuite.id}/photos/avant`);
  assert.equal(r.status, 200);
  const [idAvant] = (await de(r, fuite.id)).photos.avant;
  assert.equal((await de(await photo(`/item/${fuite.id}/photos/apres`), fuite.id)).photos.apres.length, 1);
  assert.equal((await photo(`/item/${fuite.id}/photos/pendant`)).status, 400, 'moment inconnu');
  assert.equal((await photo(`/item/${fuite.id}/photos/avant`, Buffer.from('<svg onload=alert(1)>'.padEnd(40)), 'image/png')).status, 400, 'pas une image');
  assert.equal((await photo(`/item/${fuite.id}/photos/avant`, JPEG, 'text/html')).status, 415);
  assert.equal((await photo('/item/99999/photos/avant')).status, 404);
  assert.equal((await photo(`/item/${fuite.id}/photos/avant`, JPEG, 'image/jpeg', '')).status, 401);
  for (let i = 1; i < 6; i++) assert.equal((await photo(`/item/${fuite.id}/photos/avant`)).status, 200);
  assert.equal((await photo(`/item/${fuite.id}/photos/avant`)).status, 400, '6 photos au plus');

  assert.equal((await fetch(`${base}/api/admin/reserves/photos/${idAvant}`)).status, 401, 'photo : session requise');
  const img = await fetch(`${base}/api/admin/reserves/photos/${idAvant}`, { headers: { Cookie: cookie } });
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.match(img.headers.get('cache-control'), /private/);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), JPEG);
  assert.equal((await de(await envoi('DELETE', `/photos/${idAvant}`, {}), fuite.id)).photos.avant.length, 5);

  r = await envoi('DELETE', `/item/${fuite.id}`, {});
  assert.deepEqual((await r.json()).reserves.map((x) => x.description), ['Déplacer la prise']);
  assert.equal((await (await fetch(`${base}/api/admin/reserves`, { headers: { Cookie: cookie } })).json()).reserves[2].length, 1);
  assert.equal((await fetch(`${base}/api/admin/reserves/photos/${idAvant + 1}`, { headers: { Cookie: cookie } })).status, 404, 'photos supprimées avec la réserve');
  const j = await journal('?lot=2');
  assert.ok(j.every((l) => l.quoi === 'Réserve' && l.auteur === 'Testeur'));
  assert.match(j[0].detail, /supprimée/);
});

test('documents : PV de réception en PDF ou photo, lus avec une session', async (t) => {
  const { base, cookie, journal } = await demarrer(t);
  const PDF = Buffer.from('%PDF-1.4\n% PV de réception\n%%EOF\n');
  const envoyer = (lot, nom, corps = PDF, type = 'application/pdf', c = cookie) => fetch(`${base}/api/admin/documents/${lot}?nom=${encodeURIComponent(nom)}`, { method: 'POST', headers: { 'Content-Type': type, ...(c ? { Cookie: c } : {}) }, body: corps });

  assert.equal((await envoyer(8, 'PV.pdf', PDF, 'application/pdf', '')).status, 401);
  const r = await envoyer(8, 'PV réception villa 8.pdf');
  assert.equal(r.status, 200);
  const { lot, documents } = await r.json();
  assert.equal(lot, 8);
  assert.deepEqual({ ...documents[0], creeLe: typeof documents[0].creeLe }, { id: documents[0].id, nom: 'PV réception villa 8.pdf', type: 'application/pdf', taille: PDF.length, creeLe: 'string', creePar: 'Testeur' });
  assert.equal((await envoyer(8, 'faux.pdf', Buffer.from('<html><script>alert(1)</script></html>'))).status, 400, 'pas un PDF');
  assert.equal((await envoyer(8, 'x.html', PDF, 'text/html')).status, 415, 'type refusé');
  assert.equal((await envoyer(8, '')).status, 400, 'sans nom');
  assert.equal((await envoyer(8, 'x'.repeat(121))).status, 400, 'nom trop long');
  assert.equal((await envoyer(19, 'PV.pdf')).status, 400, 'villa inexistante');
  assert.equal((await envoyer(8, 'photo.jpg', JPEG, 'image/jpeg')).status, 200, 'photo du PV');

  const id = documents[0].id;
  assert.equal((await fetch(`${base}/api/admin/documents/${id}`)).status, 401, 'lecture : session requise');
  const f = await fetch(`${base}/api/admin/documents/${id}`, { headers: { Cookie: cookie } });
  assert.equal(f.headers.get('content-type'), 'application/pdf');
  assert.equal(f.headers.get('content-disposition'), 'inline; filename="PV r_ception villa 8.pdf"; filename*=UTF-8\'\'PV%20r%C3%A9ception%20villa%208.pdf');
  assert.deepEqual(Buffer.from(await f.arrayBuffer()), PDF);
  const liste = await (await fetch(`${base}/api/admin/documents`, { headers: { Cookie: cookie } })).json();
  assert.equal(liste.documents[8].length, 2);

  const d = await fetch(`${base}/api/admin/documents/${id}`, { method: 'DELETE', ...json({}, cookie) });
  assert.equal((await d.json()).documents.length, 1);
  assert.equal((await fetch(`${base}/api/admin/documents/${id}`, { headers: { Cookie: cookie } })).status, 404);
  assert.deepEqual((await journal('?lot=8')).map((l) => l.quoi), ['Document', 'Document', 'Document']);
});

test('connexion : des essais envoyés en rafale sont tous comptés par le limiteur', async (t) => {
  const { base } = await demarrer(t);
  const essais = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(`${base}/api/admin/connexion`, { method: 'POST', ...json({ identifiant: 'Testeur', motDePasse: `faux-${i}-xxxx` }) })));
  const refuses = essais.filter((r) => r.status === 429).length;
  assert.ok(refuses >= 12, `${refuses} refus sur 20 : au plus 8 essais doivent passer`);
  assert.ok(essais.every((r) => r.status === 401 || r.status === 429));
});

test('accès : le gestionnaire active, désactive et choisit les sections de chaque compte ; le serveur les fait respecter', async (t) => {
  const { base, cookie } = await demarrer(t); // « Testeur » : gestionnaire des accès
  const appel = (m, url, corps, c) => fetch(`${base}/api/admin${url}`, { method: m, ...json(corps, c) });
  const lire = (url, c) => fetch(`${base}/api/admin${url}`, { headers: { Cookie: c } });
  assert.equal((await appel('POST', '/comptes', { identifiant: 'waka', motDePasse: 'waka1234' }, cookie)).status, 200);
  const entrer = async (motDePasse = 'waka1234') => { const r = await appel('POST', '/connexion', { identifiant: 'waka', motDePasse }); return [r.status, (r.headers.get('set-cookie') || '').split(';')[0], await r.json()]; };
  let [st, cWaka] = await entrer();
  assert.equal(st, 200);

  // réglages : réservés au gestionnaire, jamais sur lui-même, sections connues seulement
  assert.equal((await appel('PUT', '/comptes/waka/acces', { actif: true, sections: ['travaux'] }, cWaka)).status, 403);
  assert.equal((await appel('PUT', '/comptes/Testeur/acces', { actif: false, sections: [] }, cookie)).status, 400);
  assert.equal((await appel('PUT', '/comptes/waka/acces', { actif: true, sections: ['pirate'] }, cookie)).status, 400);
  let r = await appel('PUT', '/comptes/waka/acces', { actif: true, sections: ['planning', 'travaux'] }, cookie);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).comptes.find((c) => c.identifiant === 'waka').sections, ['travaux', 'planning']);
  assert.deepEqual((await (await lire('/session', cWaka)).json()).sections, ['travaux', 'planning'], 'la session suit tout de suite');

  // sections retirées : refusées par le serveur, lecture comme écriture
  assert.equal((await lire('/ventes', cWaka)).status, 403, 'client et paiements');
  assert.equal((await appel('PUT', '/ventes/3', { nom: 'x', prix: 1000000 }, cWaka)).status, 403);
  assert.equal((await lire('/reserves', cWaka)).status, 403, 'réserves');
  assert.equal((await lire('/documents', cWaka)).status, 403);
  assert.equal((await lire('/journal?lot=3', cWaka)).status, 403, 'historique');
  assert.equal((await appel('PUT', '/postes', { postes: [{ nom: 'Un seul' }] }, cWaka)).status, 403, 'liste des postes');
  assert.equal((await appel('PUT', '/avancement/3', { valeurs: { terrassement: 50 } }, cWaka)).status, 200, 'travaux permis');

  // planning sans prestataires : il ne voit pas les montants et ne peut pas les changer ; ses dates passent
  const presta = { entreprise: 'Atlas', debut: '2027-01-01', fin: '2027-02-01', montant: 500000, echeances: [{ date: '2027-01-01', paye: true, payeLe: '2027-01-02' }, { date: null, paye: false, payeLe: null }, { date: null, paye: false, payeLe: null }] };
  assert.equal((await appel('PUT', '/suivi/3', { postes: { terrassement: presta } }, cookie)).status, 200);
  const vu = (await (await lire('/suivi', cWaka)).json()).suivi[3].terrassement;
  assert.deepEqual([vu.entreprise, vu.debut, vu.montant, vu.echeances[0].paye], ['Atlas', '2027-01-01', null, false], 'montants cachés');
  r = await appel('PUT', '/suivi/3', { postes: { terrassement: { ...presta, fin: '2027-03-01', montant: 1, echeances: [{ date: null, paye: false, payeLe: null }, { date: null, paye: false, payeLe: null }, { date: null, paye: false, payeLe: null }] } } }, cWaka);
  assert.equal(r.status, 200);
  const enBase = (await (await lire('/suivi', cookie)).json()).suivi[3].terrassement;
  assert.deepEqual([enBase.fin, enBase.montant, enBase.echeances[0].paye], ['2027-03-01', 500000, true], 'dates changées, montants gardés');
  assert.equal((await appel('PUT', '/suivi/3', { postes: { terrassement: { ...presta, debut: '2027-04-01', fin: '2027-03-15' } } }, cWaka)).status, 400, 'fin avant début');

  // historique : sans « prestataires » ni « client et paiements », ni montants ni paiements ; les accès des comptes non plus
  assert.equal((await appel('PUT', '/ventes/3', { prenom: 'Sara', nom: 'Alami', prix: 2000000 }, cookie)).status, 200);
  assert.equal((await appel('PUT', '/comptes/waka/acces', { actif: true, sections: ['planning', 'travaux', 'historique'] }, cookie)).status, 200);
  const hist = (await (await lire('/journal?lot=3', cWaka)).json()).journal;
  assert.ok(hist.some((l) => l.quoi === 'Planning' && l.detail.includes('Fin de')), 'planning visible');
  assert.ok(!hist.some((l) => /Prestataire|Client|paiement|Comptes/.test(l.quoi)), 'montants cachés dans l\'historique');
  assert.ok(!hist.some((l) => /Montant|Échéance/.test(l.detail)));
  assert.ok(!(await (await lire('/journal', cWaka)).json()).journal.some((l) => l.quoi === 'Comptes'));
  assert.ok((await (await lire('/journal?lot=3', cookie)).json()).journal.some((l) => l.quoi === 'Prestataire'), 'le gestionnaire voit tout');

  // compte désactivé : sa session tombe tout de suite, il ne peut plus se connecter ; réactivé, il revient
  assert.equal((await appel('PUT', '/comptes/waka/acces', { actif: false, sections: ['planning', 'travaux'] }, cookie)).status, 200);
  assert.equal((await lire('/session', cWaka).then((x) => x.json())).connecte, false);
  [st] = await entrer();
  assert.equal(st, 403, 'compte désactivé');
  assert.equal((await appel('PUT', '/comptes/waka/acces', { actif: true, sections: ['planning', 'travaux'] }, cookie)).status, 200);
  [st] = await entrer();
  assert.equal(st, 200);
  const j = await (await lire('/journal', cookie)).json();
  assert.ok(j.journal.some((l) => l.detail.startsWith('Accès de waka : compte désactivé')));
});
