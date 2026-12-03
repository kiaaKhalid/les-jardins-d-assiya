# Les Jardins d’Assiya

Maquette 3D du groupement de 8 villas avec piscine à Tassoultant (Marrakech), avec le suivi de chantier villa par villa,
les plans de l'architecte, la galerie et la page admin de saisie. Même principe que le site Little Mountain, en 3D temps réel.

## Lancer en local

```bash
npm run local
```

- Site : http://localhost:3058
- Admin : http://localhost:3058/admin/

Au premier lancement, le serveur tire un mot de passe admin au hasard, l'affiche une seule fois dans le terminal et le
range dans `.env` (jamais dans git). La première connexion avec ce mot de passe crée le premier compte ; les autres
comptes se créent dans Paramètres. Sans base configurée, tout est rangé dans une base embarquée, dossier `.data/`.

## Ce que contient le dépôt

| Dossier | Rôle |
|---|---|
| `frontend/` | Le site (HTML, CSS, modules JS, Three.js copié dans `vendor/`) : aucun outil de construction |
| `frontend/admin/` | La page admin : travaux, planning, prestataires, réserves, clients et paiements, historique |
| `frontend/data/` | `projet.json` (fiche du projet), `avancement.json` (postes de départ, secours sans serveur), `scene.json` (généré) |
| `frontend/modeles/` | Les modèles 3D `villa.glb`, `site.glb`, `modeles.glb` (générés) |
| `backend/` | Le serveur Express : site, API publique (`/api/avancement`, `/api/ventes`, `/api/photos/:id`) et API admin |
| `base-de-donnees/` | Schéma PostgreSQL, copie de la base locale vers une base en ligne (voir son README) |
| `outils/` | Export Blender vers le web, copie de Three.js |
| `sources/` | La scène Blender d'origine |

## Commandes

| Commande | Effet |
|---|---|
| `npm run local` | Installe puis lance le serveur sur le port 3058 |
| `npm test` | Tests du serveur (API, comptes, suivi, copie de base) |
| `npm run 3d` | Réexporte `sources/jardins-assiya.blend` vers `frontend/modeles/` et `frontend/data/scene.json` (Blender installé dans `/Applications`) |
| `npm run three` | Recopie Three.js de `node_modules` vers `frontend/vendor/three` |
| `npm run base:copier` | Copie la base locale vers une base en ligne |

## La 3D

La scène vient du fichier Blender : une villa type posée 8 fois, le site (voie, murs, entrée, aire de jeux), les plantes
et les voitures en instances. `outils/exporter-blender.py` oriente les faces, lisse, pose les UV en mètres et compresse
en Draco. Les matières sont refaites dans `frontend/js/matieres.js` à partir du **nom du matériau Blender** : renommer
un matériau dans Blender demande de renommer sa clé dans ce fichier.

Le sol, les matières et le ciel sont calculés, sans image satellite : rien ne pixellise en approchant. Les plans du book
sont en WebP 300 dpi, avec zoom.

## Mise en ligne

Elle est faite par le propriétaire du projet, comme pour Little Mountain :

- **Serveur** (Heroku) : `Procfile` fourni. Config Vars : `JA_ADMIN_PASSWORD`, `JA_SESSION_SECRET`, `DATABASE_URL`,
  et `JA_ORIGINES` / `JA_PROXIES=2` si le site passe par Vercel. Détail en tête de `backend/serveur.js`.
- **Site** (Vercel, dossier `frontend/`) : dans `frontend/vercel.json`, remplacer `ADRESSE-DE-L-APP-HEROKU` par
  l'adresse de l'app.
- **Base** : voir `base-de-donnees/README.md`.

Sans serveur, le site reste utilisable : il affiche `frontend/data/avancement.json`.

## À compléter

- **Numérotation des lots** : provisoire (1 à 4 au nord de la voie en entrant, 5 à 8 au sud), dans `frontend/data/projet.json`.
- **Surfaces** : absentes du book d'exécution, affichées « non renseigné ».
- **Emplacement** : latitude et longitude vides dans `projet.json` (`geo`).
- **Alentours** hors des murs (terre, oliviers, palmiers) : décor, pas le voisinage réel.
