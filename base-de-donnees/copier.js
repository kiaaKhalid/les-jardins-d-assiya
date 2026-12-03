'use strict';

/*
 * Copie la base locale (base embarquée, dossier .data/) vers une base PostgreSQL en ligne, par exemple une base
 * gratuite Neon : avancement, postes publiés, clients, prix, paiements, descriptions, photos, planning, historique,
 * réserves, documents et comptes de l'admin (avec leurs mots de passe, en empreinte).
 *   npm run base:copier
 * L'adresse de la base cible vient de JA_DATABASE_URL (ou DATABASE_URL), lue dans le fichier .env.
 * Sans effet de bord sur la base locale ; dans la base cible, chaque ligne est créée ou remplacée (même clé), le tout
 * dans une seule transaction : une erreur ne laisse pas de copie à moitié faite. Les tables numérotées (paiements,
 * photos, historique, réserves, documents) ne se copient que vers une base qui n'en a pas : leurs numéros n'ont pas
 * de sens d'une base à l'autre.
 */

const path = require('node:path');
const { lireEnv } = require('../backend/lib/env');
const { ouvrirBase } = require('../backend/lib/base');
const { preparer, transaction } = require('../backend/serveur');

const RACINE = path.join(__dirname, '..');
// table, colonnes (lues telles quelles, dates en texte), clé primaire, colonne auto-incrémentée
const TABLES = [
  ['ja_reglages', ['cle', 'valeur', 'modifie_le'], ['cle']],
  ['ja_avancement', ['lot', 'poste', 'valeur', 'modifie_le'], ['lot', 'poste']],
  ['ja_ventes', ['lot', 'prenom', 'nom', 'prix', 'mois', "to_char(debut, 'YYYY-MM-DD') AS debut",
    "to_char(prochain_date, 'YYYY-MM-DD') AS prochain_date", 'prochain_montant', 'modifie_le'], ['lot']],
  ['ja_paiements', ['id', 'lot', 'montant', "to_char(date, 'YYYY-MM-DD') AS date", 'note', 'cree_le'], ['id'], 'id'],
  ['ja_notes', ['lot', 'poste', 'description', 'modifie_le'], ['lot', 'poste']],
  ['ja_photos', ['id', 'lot', 'poste', 'type', 'donnees', 'cree_le'], ['id'], 'id'],
  ['ja_suivi', ['lot', 'poste', 'entreprise', "to_char(debut, 'YYYY-MM-DD') AS debut", "to_char(fin, 'YYYY-MM-DD') AS fin", 'montant', 'echeances', 'modifie_le'], ['lot', 'poste']],
  ['ja_journal', ['id', 'quand', 'auteur', 'lot', 'quoi', 'detail'], ['id'], 'id'],
  ['ja_reserves', ['id', 'lot', 'poste', 'nature', 'description', 'statut', 'cree_le', 'cree_par', 'leve_le', 'leve_par'], ['id'], 'id'],
  ['ja_reserve_photos', ['id', 'reserve', 'moment', 'type', 'donnees', 'cree_le'], ['id'], 'id'],
  ['ja_documents', ['id', 'lot', 'nom', 'type', 'donnees', 'cree_le', 'cree_par'], ['id'], 'id'],
  ['ja_comptes', ['identifiant', 'empreinte', 'cree_le', 'cree_par', 'modifie_le', 'role', 'actif', 'sections'], ['identifiant']],
];
const nomDe = (c) => c.split(' AS ').pop();

/** Copie toutes les tables de `source` vers `cible` ; renvoie { table: nombre de lignes }. */
async function copier(source, cible) {
  await preparer(source); // base locale pas encore ouverte par le nouveau serveur : elle reçoit ses nouvelles tables (sans effet sur les données)
  await preparer(cible);
  const bilan = {};
  await transaction(cible, async (c) => {
    for (const [table, colonnes, cle, serie] of TABLES) {
      const noms = colonnes.map(nomDe), { rows } = await source.query(`SELECT ${colonnes.join(', ')} FROM ${table}`);
      const maj = noms.filter((x) => !cle.includes(x)).map((x) => `${x} = EXCLUDED.${x}`).join(', ');
      const sql = `INSERT INTO ${table} (${noms.join(', ')}) VALUES (${noms.map((_, i) => `$${i + 1}`).join(', ')})
        ON CONFLICT (${cle.join(', ')}) DO UPDATE SET ${maj}`;
      for (const r of rows) {
        if (table === 'ja_comptes') await c.query('DELETE FROM ja_comptes WHERE lower(identifiant) = lower($1) AND identifiant <> $1', [r.identifiant]); // même nom, autre casse
        await c.query(sql, noms.map((x) => (r[x] instanceof Uint8Array ? Buffer.from(r[x]) : r[x])));
      }
      // les prochains numéros (paiements, photos, réserves…) partent après ceux copiés
      if (serie && rows.length) await c.query(`SELECT setval(pg_get_serial_sequence('${table}', '${serie}'), (SELECT max(${serie}) FROM ${table}))`);
      bilan[table] = rows.length;
    }
  });
  return bilan;
}

/** Tables de la cible qui ont déjà des lignes : { toutes: nombre, numerotees: [tables à numéros auto] } */
async function dejaRemplies(cible) {
  const pleines = [];
  for (const [table, , , serie] of TABLES) if (Number((await cible.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n) > 0) pleines.push({ table, serie });
  return { toutes: pleines.length, numerotees: pleines.filter((t) => t.serie).map((t) => t.table) };
}

async function main() {
  lireEnv(path.join(RACINE, '.env'));
  const adresse = process.env.JA_DATABASE_URL || process.env.DATABASE_URL;
  if (!adresse) throw new Error("pas de base cible : ajoutez JA_DATABASE_URL=postgres://… dans le fichier .env (voir base-de-donnees/README.md).");
  const source = await ouvrirBase({ databaseUrl: '', production: false, dataDir: process.env.JA_DATA_DIR || path.join(RACINE, '.data') });
  const cible = await ouvrirBase({ databaseUrl: adresse, production: true });
  try {
    // garde-fou : la copie est faite une fois ; ensuite la base en ligne est la référence (l'admin y écrit)
    await preparer(cible);
    const deja = await dejaRemplies(cible);
    if (deja.numerotees.length) {
      throw new Error(`la base cible a déjà des lignes numérotées (${deja.numerotees.join(', ')}) : leurs numéros ne correspondent pas à ceux de la base locale, la copie les mélangerait. La copie ne se fait que vers une base qui n'en a pas.`);
    }
    if (deja.toutes && !process.argv.includes('--remplacer')) {
      throw new Error('la base cible contient déjà des données. Pour écraser les lignes de même clé par celles de la base locale : npm run base:copier -- --remplacer');
    }
    const bilan = await copier(source, cible);
    for (const [t, n] of Object.entries(bilan)) console.log(`[base] ${t} : ${n} ligne${n > 1 ? 's' : ''} copiée${n > 1 ? 's' : ''}`);
  } finally {
    await Promise.allSettled([source.end(), cible.end()]);
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error('[base] copie impossible :', e.message || e);
    process.exit(1);
  });
}

module.exports = { copier, dejaRemplies };
