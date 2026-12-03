'use strict';

const crypto = require('node:crypto');

function sha(s) {
  return crypto.createHash('sha256').update(String(s)).digest();
}

/** Comparaison à temps constant : le temps de réponse ne dit rien sur le mot de passe. */
function samePassword(given, expected) {
  return crypto.timingSafeEqual(sha(given), sha(expected));
}

/** Clé de signature des sessions. Elle dépend du mot de passe : le changer ferme toutes les sessions ouvertes. */
function sessionKey(secret, password) {
  return crypto.createHmac('sha256', String(secret)).update(String(password)).digest();
}

// ---------------------------------------------------------------- mots de passe des comptes : empreinte scrypt salée
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scrypt = (motDePasse, sel) => new Promise((ok, ko) => crypto.scrypt(String(motDePasse), sel, 32, SCRYPT, (e, k) => (e ? ko(e) : ok(k))));

/** « scrypt$sel$empreinte » (base64url) */
async function empreinte(motDePasse) {
  const sel = crypto.randomBytes(16);
  return `scrypt$${sel.toString('base64url')}$${(await scrypt(motDePasse, sel)).toString('base64url')}`;
}

// empreinte de remplacement : un compte inconnu coûte le même temps qu'un compte connu
const FACTICE = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** true si le mot de passe correspond à l'empreinte (null : compte inconnu, toujours false, même durée). */
async function bonMotDePasse(motDePasse, stockee) {
  const [, sel, attendu] = /^scrypt\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(stockee || FACTICE) || /^scrypt\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(FACTICE);
  const calcule = await scrypt(motDePasse, Buffer.from(sel, 'base64url'));
  const a = Buffer.from(attendu, 'base64url');
  return Boolean(stockee) && a.length === calcule.length && crypto.timingSafeEqual(a, calcule);
}

/** Trace courte de l'empreinte d'un compte, portée par le jeton : changer le mot de passe ou supprimer le compte ferme ses sessions. */
const trace = (stockee) => crypto.createHash('sha256').update(String(stockee)).digest('base64url').slice(0, 16);

// jeton v3 : expiration, identifiant du compte (base64url), trace de son mot de passe, signature ; v1 et v2 sont refusés
function sign(key, corps) {
  return crypto.createHmac('sha256', key).update(corps).digest('base64url');
}

function issue(key, hours, identifiant, stockee) {
  const exp = Date.now() + Math.round(hours * 3600e3);
  const corps = `v3.${exp}.${Buffer.from(String(identifiant), 'utf8').toString('base64url')}.${trace(stockee)}`;
  return { token: `${corps}.${sign(key, corps)}`, exp };
}

/** { identifiant, trace } si le jeton est bien signé et non expiré, sinon null (le compte est vérifié ensuite dans la base). */
function verify(key, token) {
  const m = /^(v3\.(\d{13})\.([A-Za-z0-9_-]{1,200})\.([A-Za-z0-9_-]{16}))\.([A-Za-z0-9_-]{43})$/.exec(token || '');
  if (!m) return null;
  if (!(Number(m[2]) > Date.now())) return null;
  const a = Buffer.from(m[5]);
  const b = Buffer.from(sign(key, m[1]));
  if (!(a.length === b.length && crypto.timingSafeEqual(a, b))) return null;
  return { identifiant: Buffer.from(m[3], 'base64url').toString('utf8'), trace: m[4] };
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

/** Compte les échecs de connexion par adresse IP et bloque au-delà de `max` dans la fenêtre. */
function createLimiter({ max, windowMs }) {
  const hits = new Map();
  const live = (key) => {
    const h = hits.get(key);
    if (h && h.until <= Date.now()) {
      hits.delete(key);
      return null;
    }
    return h || null;
  };
  return {
    retryAfter(key) {
      const h = live(key);
      return h && h.count >= max ? Math.ceil((h.until - Date.now()) / 1000) : 0;
    },
    fail(key) {
      const h = live(key) || { count: 0, until: Date.now() + windowMs };
      h.count += 1;
      hits.set(key, h);
      if (hits.size > 5000) for (const k of hits.keys()) live(k);
    },
    reset(key) {
      hits.delete(key);
    },
  };
}

module.exports = { samePassword, sessionKey, empreinte, bonMotDePasse, trace, issue, verify, readCookie, createLimiter };
