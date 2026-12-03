-- Les Jardins d’Assiya — schéma de la base PostgreSQL (le serveur l'applique au démarrage ; sans effet si les tables existent).
-- Même schéma en local (base embarquée PGlite, dossier .data/) et en ligne (PostgreSQL gratuit, voir README.md ici).

-- Avancement des travaux : une valeur par villa et par poste (pourcentage, ou nombre d'éléments posés).
CREATE TABLE IF NOT EXISTS ja_avancement (
  lot INTEGER NOT NULL,
  poste TEXT NOT NULL,
  valeur INTEGER NOT NULL,
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (lot, poste)
);

-- Réglages publiés depuis l'admin (clé -> JSON) : la liste des postes du tableau d'avancement.
CREATE TABLE IF NOT EXISTS ja_reglages (
  cle TEXT PRIMARY KEY,
  valeur TEXT NOT NULL,
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Vente de chaque villa : client, prix (DH), échéancier en mois à partir du premier mois. Réservé à l'admin.
CREATE TABLE IF NOT EXISTS ja_ventes (
  lot INTEGER PRIMARY KEY,
  prenom TEXT NOT NULL DEFAULT '',
  nom TEXT NOT NULL DEFAULT '',
  prix BIGINT,
  mois INTEGER NOT NULL DEFAULT 12,
  debut DATE,
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Paiements reçus, villa par villa (DH). Réservé à l'admin.
CREATE TABLE IF NOT EXISTS ja_paiements (
  id SERIAL PRIMARY KEY,
  lot INTEGER NOT NULL,
  montant BIGINT NOT NULL,
  date DATE NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  cree_le TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Description de chaque poste, villa par villa (affichée sur le site).
CREATE TABLE IF NOT EXISTS ja_notes (
  lot INTEGER NOT NULL,
  poste TEXT NOT NULL,
  description TEXT NOT NULL,
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (lot, poste)
);

-- Photos de chaque poste (JPEG réduites à 1 600 px par l'admin, affichées sur le site).
-- shortcut: photos rangées dans la base ; passer à un stockage d'objets (S3…) si elles approchent la taille de la base
-- (0,5 Go sur l'offre gratuite de Neon).
CREATE TABLE IF NOT EXISTS ja_photos (
  id SERIAL PRIMARY KEY,
  lot INTEGER NOT NULL,
  poste TEXT NOT NULL,
  type TEXT NOT NULL,
  donnees BYTEA NOT NULL,
  cree_le TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Prochain paiement attendu du client (date et montant, DH). Réservé à l'admin.
ALTER TABLE ja_ventes ADD COLUMN IF NOT EXISTS prochain_date DATE;
ALTER TABLE ja_ventes ADD COLUMN IF NOT EXISTS prochain_montant BIGINT;

-- Planning et paiements du prestataire de chaque poste, villa par villa. Réservé à l'admin.
-- echeances : JSON de 3 échéances (50 %, 40 %, 10 %) { date, paye, payeLe }.
CREATE TABLE IF NOT EXISTS ja_suivi (
  lot INTEGER,
  poste TEXT,
  entreprise TEXT NOT NULL DEFAULT '',
  debut DATE,
  fin DATE,
  montant BIGINT,
  echeances TEXT NOT NULL DEFAULT '[]',
  modifie_le TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (lot, poste)
);

-- Historique des modifications faites dans l'admin : qui, quand, quoi.
CREATE TABLE IF NOT EXISTS ja_journal (
  id SERIAL PRIMARY KEY,
  quand TIMESTAMPTZ NOT NULL DEFAULT now(),
  auteur TEXT NOT NULL,
  lot INTEGER,
  quoi TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ja_journal_lot ON ja_journal (lot, quand);

-- Réserves (défauts de travail, modifications à faire) et leurs photos avant et après correction. Réservé à l'admin.
CREATE TABLE IF NOT EXISTS ja_reserves (
  id SERIAL PRIMARY KEY,
  lot INTEGER NOT NULL,
  poste TEXT,
  nature TEXT NOT NULL CHECK (nature IN ('defaut', 'modification')),
  description TEXT NOT NULL,
  statut TEXT NOT NULL DEFAULT 'ouverte' CHECK (statut IN ('ouverte', 'levee')),
  cree_le TIMESTAMPTZ NOT NULL DEFAULT now(),
  cree_par TEXT NOT NULL,
  leve_le TIMESTAMPTZ,
  leve_par TEXT
);
CREATE TABLE IF NOT EXISTS ja_reserve_photos (
  id SERIAL PRIMARY KEY,
  reserve INTEGER NOT NULL,
  moment TEXT NOT NULL CHECK (moment IN ('avant', 'apres')),
  type TEXT NOT NULL,
  donnees BYTEA NOT NULL,
  cree_le TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Documents de chaque villa (PV de réception : PDF ou photo). Réservé à l'admin.
CREATE TABLE IF NOT EXISTS ja_documents (
  id SERIAL PRIMARY KEY,
  lot INTEGER NOT NULL,
  nom TEXT NOT NULL,
  type TEXT NOT NULL,
  donnees BYTEA NOT NULL,
  cree_le TIMESTAMPTZ NOT NULL DEFAULT now(),
  cree_par TEXT NOT NULL
);

-- Comptes de l'admin : un nom d'utilisateur et un mot de passe par personne (empreinte scrypt, jamais le mot de passe).
-- Le premier compte se crée à la première connexion avec le mot de passe JA_ADMIN_PASSWORD ; les autres, dans Paramètres.
CREATE TABLE IF NOT EXISTS ja_comptes (
  identifiant TEXT PRIMARY KEY,
  empreinte TEXT NOT NULL,
  cree_le TIMESTAMPTZ NOT NULL DEFAULT now(),
  cree_par TEXT NOT NULL DEFAULT '',
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ja_comptes_minuscules ON ja_comptes (lower(identifiant));
-- rôle : 'acces' gère les comptes (le premier compte), 'equipe' saisit seulement ; s'il n'y a aucun gestionnaire, le plus ancien compte le devient
ALTER TABLE ja_comptes ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'equipe';
-- accès d'un compte de l'équipe, réglés par le gestionnaire : actif (sinon il ne peut plus se connecter) et sections permises
-- (JSON : travaux, planning, prestataires, reserves, vente, historique, postes) ; NULL = toutes les sections
ALTER TABLE ja_comptes ADD COLUMN IF NOT EXISTS actif BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE ja_comptes ADD COLUMN IF NOT EXISTS sections TEXT;
UPDATE ja_comptes SET role = 'acces' WHERE identifiant = (SELECT identifiant FROM ja_comptes ORDER BY cree_le, identifiant LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM ja_comptes WHERE role = 'acces');
