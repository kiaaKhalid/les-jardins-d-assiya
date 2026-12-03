'use strict';

/*
 * Connexion à la base : PostgreSQL quand une adresse est donnée (Heroku Postgres impose le SSL), sinon, hors production,
 * base embarquée PGlite (PostgreSQL en WebAssembly) rangée dans un dossier. Les deux s'utilisent comme un pool de « pg ».
 */

const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

function hoteDe(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function ouvrirPostgres(url) {
  const h = hoteDe(url);
  const local = h === '' || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.startsWith('/');
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });
  pool.on('error', (e) => console.error('[base] connexion inactive perdue :', e.message));
  return pool;
}

/** Base embarquée : une seule connexion, chaque requête et chaque transaction entière attendent la fin de la précédente. */
async function ouvrirEmbarquee(dossier) {
  let PGlite;
  try {
    ({ PGlite } = require('@electric-sql/pglite'));
  } catch {
    throw new Error("la base embarquée n'est pas installée. Lancez « npm install », ou configurez une base (JA_DATABASE_URL).");
  }
  fs.mkdirSync(dossier, { recursive: true });
  const lite = await PGlite.create(dossier);
  let file = Promise.resolve();
  const verrou = () => {
    let liberer;
    const porte = new Promise((resolve) => { liberer = resolve; });
    const pret = file.then(() => liberer);
    file = file.then(() => porte);
    return pret;
  };
  const executer = async (texte, params) => {
    const res = params && params.length ? await lite.query(texte, params) : (await lite.exec(texte)).pop();
    const rows = (res && res.rows) || [];
    return { rows, rowCount: rows.length || (res && res.affectedRows) || 0 };
  };
  return {
    embedded: true,
    async query(texte, params) {
      const liberer = await verrou();
      try {
        return await executer(texte, params);
      } finally {
        liberer();
      }
    },
    async connect() {
      const liberer = await verrou();
      let libere = false;
      return { query: executer, release() { if (!libere) { libere = true; liberer(); } } };
    },
    end() {
      return lite.close();
    },
  };
}

/** { databaseUrl, production, dataDir } : PostgreSQL si une adresse est donnée ; sinon, hors production, la base embarquée. */
async function ouvrirBase(config) {
  if (config.databaseUrl) return ouvrirPostgres(config.databaseUrl);
  if (config.production) throw new Error('aucune base de données configurée : définissez DATABASE_URL (ou JA_DATABASE_URL).');
  return ouvrirEmbarquee(path.join(config.dataDir, 'pglite'));
}

module.exports = { ouvrirBase };
