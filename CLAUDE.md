# Les Jardins d’Assiya — règles du dépôt

Site 3D du groupement de 8 villas (Tassoultant, Marrakech) avec suivi de chantier et admin. Voir `README.md` pour la
structure et les commandes.

## Règles

- **Français** partout : code, commentaires, textes du site et de l'admin, documentation.
- **Aucun chiffre inventé** : surfaces, dimensions et pièces viennent du book d'exécution. Ce qui n'y est pas reste
  « non renseigné » (les surfaces n'y figurent pas).
- **Aucun secret dans le dépôt** : `.env` et `.data/` sont ignorés par git. Ne jamais afficher ni commiter un mot de passe.
- **Mise en ligne par le propriétaire** (Heroku, Vercel) : ne pas créer d'app, de projet ni d'option payante.
- **Le site doit rester utilisable sans serveur** : il retombe sur `frontend/data/avancement.json`.
- **Commit et push seulement sur demande.**

## Technique

- Pas d'outil de construction : modules ES servis tels quels, Three.js copié dans `frontend/vendor/three` (`npm run three`).
- `frontend/modeles/*.glb` et `frontend/data/scene.json` sont **générés** par `npm run 3d` : modifier le fichier Blender
  ou `outils/exporter-blender.py`, jamais ces fichiers à la main.
- `frontend/data/ville/` (Marrakech : rues, sols, trajets) est **généré** par `npm run ville` depuis OpenStreetMap :
  modifier `outils/carte-marrakech.js`, jamais ces fichiers à la main. La mention « © les contributeurs
  d'OpenStreetMap » reste visible sur le site (licence ODbL).
- Autour du domaine, le sol est une photo aérienne en tuiles (`frontend/js/photo.js`), lue chez la source de
  `geo.photo` dans `projet.json`. Changer de source : y changer l'adresse et la mention, et autoriser l'hôte dans
  `connect-src` (`backend/serveur.js` et `frontend/vercel.json`). Ne pas créer de compte ni de clé : c'est au propriétaire.
- Pas de bâtiments en volumes autour du domaine : le propriétaire les a refusés (« Minecraft »), il veut le rendu
  d'une carte satellite.
- Le décor vivant (`frontend/js/decor.js`) reste léger et fidèle à la photo : les arbres sont plantés là où
  `frontend/js/reperer.js` les repère sur les tuiles (réglages vérifiés par `backend/test/reperer.test.js`), jamais au
  hasard ; les voitures suivent les rues d'OpenStreetMap. Arbres et voitures sont dans le groupe de la ville, caché
  pendant la passe d'occlusion : les arbres sont des instances à attributs propres, qu'une matière de remplacement ne
  sait pas placer.
- La netteté passe avant tout : la finesse de l'écran ne descend pas sous 1,5 sur un écran dense (`plancher` dans
  `scene3d.js`), et les tuiles de photo visent un point par pixel (`finesse` dans `photo.js`).
- Les calques de la ville (`frontend/js/ville.js` : rues, trajets) sont à plat et sans écriture de profondeur, dessinés
  dans la passe transparente : l'ordre vient de `renderOrder`. Le brouillard et les plans proche et lointain suivent
  l'altitude de la caméra.
- Les matières (`frontend/js/matieres.js`) sont choisies par le nom du matériau Blender.
- La coupe par niveau dessine l'intérieur des murs en sombre grâce aux faces tournées vers l'extérieur : l'export
  (`orienter`) doit le garantir.
- L'admin vient de Little Mountain : les villas de `projet.json` n'ont ici que `lot` et `repere`, tout autre champ
  (surface…) peut manquer.
- Variables du serveur préfixées `JA_`, port 3058. Détail en tête de `backend/serveur.js`.

## Vérifier

- `npm test` pour le serveur et le repérage des arbres.
- À l'œil : `npm run local`, puis le site et `/admin/`. Dans un onglet caché, les animations ne tournent pas :
  `window.jardins.allerVue(nom, 0)`, `window.jardins.ambiance('soir', 0)` et `window.jardins.interne.finesse(2)`
  placent la scène sans attendre, et `window.jardins.interne.image(0.05)` calcule une image à la demande (à répéter
  pour faire avancer un trajet ou le chargement de la ville).
- Tester l'admin sur une base jetable : `JA_DATA_DIR=<dossier temporaire> PORT=3059 JA_ADMIN_PASSWORD=<essai> node backend/serveur.js`.
