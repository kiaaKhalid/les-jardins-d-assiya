'use strict';

const fs = require('node:fs');

/**
 * Lit un fichier .env (lignes NOM=valeur) et complète l'environnement, sans jamais remplacer une variable déjà définie.
 * Sert en local ; en ligne, les variables viennent de la plateforme (Config Vars sur Heroku).
 */
function lireEnv(fichier, env = process.env) {
  let texte;
  try {
    texte = fs.readFileSync(fichier, 'utf8');
  } catch {
    return false;
  }
  for (const ligne of texte.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(ligne);
    if (!m) continue;
    let valeur = m[2];
    if (/^(".*"|'.*')$/.test(valeur)) valeur = valeur.slice(1, -1);
    if (env[m[1]] === undefined) env[m[1]] = valeur;
  }
  return true;
}

module.exports = { lireEnv };
