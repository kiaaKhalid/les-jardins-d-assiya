# Base de données

Tout ce qui se saisit dans l'admin est rangé dans une base PostgreSQL : avancement des travaux, liste des postes
publiée, clients, prix de vente, paiements, descriptions et photos des postes.

- `schema.sql` : les tables ; le serveur l'applique à chaque démarrage (sans effet si elles existent).
- `copier.js` : copie la base locale vers une base en ligne (`npm run base:copier`).

## En local

Sans réglage, le serveur range tout dans une base embarquée (PGlite) dans le dossier `.data/` à la racine du dépôt.
Ce dossier ne part pas dans git : les clients et les prix n'y sont jamais publiés.

## En ligne, gratuitement : Neon

[Neon](https://neon.tech) offre une base PostgreSQL gratuite (0,5 Go, sans carte bancaire), suffisante pour le domaine :
quelques milliers de photos de chantier à 200-300 Ko. La base se met en veille après 5 minutes sans visite et se
réveille en une seconde environ à la visite suivante.

1. Créer un compte sur neon.tech (avec Google ou GitHub), puis un projet `jardins-assiya`, région
   **AWS Europe Central (Frankfurt)**, la plus proche du Maroc et de Heroku Europe.
2. Dans le projet : **Connect**, copier l'adresse de connexion (`postgresql://…?sslmode=require`).
3. La mettre dans le fichier `.env` à la racine du dépôt (jamais dans git) :

   ```
   JA_DATABASE_URL=postgresql://…
   ```

4. Copier les données locales une fois :

   ```bash
   npm run base:copier
   ```

   Le script refuse d'écrire dans une base qui a déjà des données ; `npm run base:copier -- --remplacer` écrase alors
   les lignes de même clé.
5. Relancer `npm run local` : le site et l'admin lisent et écrivent maintenant dans la base Neon.
6. Sur Heroku, la même adresse en Config Var (aucun add-on payant) :

   ```bash
   heroku config:set JA_DATABASE_URL='postgresql://…' -a jardins-assiya
   ```
