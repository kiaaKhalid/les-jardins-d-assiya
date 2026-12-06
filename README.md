# Les Jardins d’Assiya

Maquette 3D du groupement de 8 villas avec piscine à Tassoultant (Marrakech), avec le suivi de chantier villa par villa,
les plans de l'architecte, la galerie, l'accès depuis la gare et l'aéroport dans Marrakech en 3D, et la page admin de saisie. Même principe que le site Little Mountain, en 3D temps réel.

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
| `frontend/data/` | `projet.json` (fiche du projet), `avancement.json` (postes de départ, secours sans serveur), `scene.json` (généré), `ville/` (rues, sols et trajets de Marrakech, généré) |
| `frontend/modeles/` | Les modèles 3D `villa.glb`, `site.glb`, `modeles.glb` (générés) |
| `backend/` | Le serveur Express : site, API publique (`/api/avancement`, `/api/ventes`, `/api/photos/:id`) et API admin |
| `base-de-donnees/` | Schéma PostgreSQL, copie de la base locale vers une base en ligne (voir son README) |
| `outils/` | Export Blender vers le web, carte de Marrakech, copie de Three.js |
| `sources/` | La scène Blender d'origine |

## Commandes

| Commande | Effet |
|---|---|
| `npm run local` | Installe puis lance le serveur sur le port 3058 |
| `npm test` | Tests du serveur (API, comptes, suivi, copie de base) et du repérage des arbres sur la photo |
| `npm run 3d` | Réexporte `sources/jardins-assiya.blend` vers `frontend/modeles/` et `frontend/data/scene.json` (Blender installé dans `/Applications`) |
| `npm run ville` | Refait `frontend/data/ville/` depuis OpenStreetMap (`-- --frais` pour tout retélécharger ; sinon réutilise `.cache/osm/`) |
| `npm run three` | Recopie Three.js de `node_modules` vers `frontend/vendor/three` |
| `npm run base:copier` | Copie la base locale vers une base en ligne |

## La 3D

La scène vient du fichier Blender : une villa type posée 8 fois, le site (voie, murs, entrée, aire de jeux), les plantes
et les voitures en instances. `outils/exporter-blender.py` oriente les faces, lisse, pose les UV en mètres et compresse
en Draco. Les matières sont refaites dans `frontend/js/matieres.js` à partir du **nom du matériau Blender** : renommer
un matériau dans Blender demande de renommer sa clé dans ce fichier.

Dans le domaine, le sol, les matières et le ciel sont calculés : rien ne pixellise en approchant. Autour, le sol est une
photo aérienne (voir plus bas). Les plans du book sont en WebP 300 dpi, avec zoom.

Si l'écran est lent (moins de 26 images par seconde), l'image s'allège d'elle-même : l'occlusion ambiante d'abord, puis la
finesse, sans descendre sous 1,5 point par pixel sur un écran dense — en dessous, la photo du sol devient floue.

## Marrakech et l'accès

Le domaine est posé sur une photo aérienne de Marrakech, comme sur une carte en ligne : de la ville entière jusqu'aux
champs voisins, les tuiles s'affinent à mesure qu'on approche. Les arbres que la photo montre sont dressés en relief à
leur place, des voitures circulent sur les rues et l'ombre des nuages passe sur la plaine. La rubrique « Accès » trace
le trajet en voiture depuis la gare et depuis l'aéroport jusqu'au portail, et le survole. Le soir, les rues s'allument.

- **Photo aérienne** (`frontend/js/photo.js`) : tuiles lues en direct chez la source réglée dans `projet.json`
  (`geo.photo` : adresse, zooms, mention). Aujourd'hui Esri World Imagery, par son adresse sans clé. **Avant la mise en
  ligne**, le propriétaire vérifie les conditions d'Esri pour un site commercial et, s'il le faut, prend une clé (ou une
  autre source) : l'adresse se change dans `geo.photo`, et le nouvel hôte s'autorise dans `connect-src`
  (`backend/serveur.js` et `frontend/vercel.json`). La mention de la source reste affichée sur le site.
- **Finesse** : celle de la source, environ 50 cm par pixel à Tassoultant, 25 cm en ville. C'est la limite : aucune
  source sans clé n'est plus fine ici, et une source plus fine demande un compte chez son fournisseur (au propriétaire
  de le décider). L'affichage en tire le maximum : un point de photo par pixel d'écran, un agrandissement doux sans
  grille de pixels, des contours renforcés, un grain de terre calculé de tout près, et un simple voile vers l'horizon.
  Si la source ne répond pas, une carte dessinée (sols et rues) la remplace.
- **Arbres et circulation** (`frontend/js/decor.js`) : du décor, léger. Près de la caméra, les arbres sont repérés sur
  la photo elle-même (`frontend/js/reperer.js` : les taches sombres dans la végétation) et dressés à leur place, avec
  la teinte de la photo ; leur hauteur est estimée d'après la couronne. Les voitures (le modèle du domaine) suivent les
  rues d'OpenStreetMap proches de ce qu'on regarde, à droite, phares allumés le soir ; elles ne viennent d'aucun
  comptage.
- **Rues, trajets, repères** : OpenStreetMap, licence ODbL. La mention « © les contributeurs d'OpenStreetMap » doit
  rester visible sur le site (elle l'est, en bas de la carte et dans le volet « Accès »).
- `outils/carte-marrakech.js` (`npm run ville`) écrit `frontend/data/ville/` : `ville.json` (repères, trajets,
  voisinage du domaine, passage des coordonnées à la scène) et deux fichiers binaires (rues, surfaces). Le dessin est
  dans `frontend/js/ville.js`.
- Le domaine est posé sur la carte par `geo.origine` de `projet.json` (latitude, longitude, cap de l'axe de la voie).
- **Estimé, pas mesuré** : les durées (vitesses moyennes par type de rue, hors circulation). Les distances sont
  mesurées sur le tracé.
- La carte se charge après le domaine sur ordinateur, et à l'ouverture de « Accès » sur téléphone. Sans elle, le site
  marche comme avant.

## Mise en ligne

Elle est faite par le propriétaire du projet, comme pour Little Mountain :

- **Serveur** (Heroku) : `Procfile` fourni. Config Vars : `JA_ADMIN_PASSWORD`, `JA_SESSION_SECRET`, `DATABASE_URL`,
  et `JA_ORIGINES` / `JA_PROXIES=2` si le site passe par Vercel. Détail en tête de `backend/serveur.js`.
- **Site** (Vercel, dossier `frontend/`, sans construction : Framework « Other », Output Directory `.`). Il part
  aujourd'hui seul, sans serveur. Quand le serveur sera en ligne, ajouter dans `frontend/vercel.json` la réécriture
  de `/api/:chemin*` vers `https://<app-heroku>.herokuapp.com/api/:chemin*` — jamais vers une adresse provisoire :
  quiconque créerait une app Heroku sous ce nom fournirait les données du site.
- **Base** : voir `base-de-donnees/README.md`.

Sans serveur, le site reste utilisable : il affiche `frontend/data/avancement.json`.

## À compléter

- **Numérotation des lots** : provisoire (1 à 4 au nord de la voie en entrant, 5 à 8 au sud), dans `frontend/data/projet.json`.
- **Surfaces** : absentes du book d'exécution, affichées « non renseigné ».
- **Alentours** : le voisinage est celui de la photo aérienne, ses arbres mis en relief ; les oliviers et palmiers
  isolés autour des murs restent du décor.
- **Fluidité** : la végétation du domaine pèse plusieurs millions de triangles ; sur un grand écran dense elle tient
  l'image autour de 25 à 30 par seconde. L'alléger (modèles simplifiés de loin) reste à faire.
- **Source de la photo aérienne** : conditions d'usage à vérifier par le propriétaire avant la mise en ligne (voir
  « Marrakech et l'accès »).
