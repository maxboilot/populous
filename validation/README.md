# Validation des posts d'actu par WhatsApp

Une tâche de rédaction (Claude) prépare un Reel sur une actu politique et l'envoie à ce Worker. Le Worker prévient Max sur WhatsApp ;
un bouton « Publier le Reel » ou « Reel + Story » dépose la vidéo dans `data/reels_prets/` et déclenche `publier_reseaux.yml` ;
« Ignorer », ou 3 h sans réponse : rien n'est publié. 3 propositions par jour au maximum (heure de Paris).

Fichiers : `logique.js` (tout le code, testé), `worker.js` (point d'entrée), `wrangler.toml`, `test.mjs` (16 tests : `node --test validation/test.mjs`).
Côté vidéo : `validation/video/` (`produire.py` fabrique le Reel, `proposer.py` l'envoie ici ; `proposer.py historique` liste les propositions des 3 derniers jours).
Tâche de rédaction : tâche planifiée cloud (claude.ai/code/routines), consignes dans `tache_redaction.md` ; variables d'environnement de l'environnement cloud : `CLE_API`, `INSTRU_CLE`.
Pièges Meta déjà réglés : numéro d'envoi enregistré (`/register`), compte WhatsApp abonné à l'app (`/abonnement` du Worker : GET lit, POST abonne).

## Mise en place (à faire une fois)

### 1. Meta (≈ 30 min) — à faire par Max
1. https://developers.facebook.com → **Mes apps → Créer une app** (type « Entreprise »), puis **ajouter le produit WhatsApp**.
2. **WhatsApp → Configuration de l'API** : noter l'**identifiant du numéro de téléphone** et l'**identifiant du compte WhatsApp Business** (ce ne sont pas des secrets).
   Ajouter le destinataire (le numéro de Max) et saisir le code reçu sur WhatsApp. Envoyer le message de test `hello_world` pour vérifier la réception.
3. **Jeton permanent** : https://business.facebook.com → Paramètres → **Utilisateurs système** → Ajouter (rôle Admin) → **Ajouter des actifs** (l'app et le compte WhatsApp, contrôle total)
   → **Générer un jeton**, expiration « jamais », permissions `whatsapp_business_messaging` et `whatsapp_business_management`. Le garder pour l'étape 3.
4. **Clé secrète de l'app** : Paramètres de l'app → Général → Clé secrète (afficher).
5. **Modèle de message** : WhatsApp Manager → Modèles de messages → Créer. Catégorie **Marketing** (Meta a refusé « Utilitaire » pour ce texte), nom `proposition_a_valider`, langue **Français**.
   Corps : `Une proposition de post Populous est prête (valable 3 heures). Touchez le bouton pour la voir.`
   Bouton de type **Réponse rapide** : `Voir la proposition`. Soumettre ; l'approbation prend en général quelques minutes.
   Si Meta refuse de créer des modèles avec le numéro de test, il faudra un numéro d'envoi dédié (un numéro qui n'est pas déjà sur WhatsApp et peut recevoir un SMS ou un appel).

### 2. GitHub — à faire par Max
Jeton fine-grained sur le seul dépôt `maxboilot/populous` : **Contents : lecture et écriture** et **Actions : lecture et écriture** (durée maximale ; à renouveler à l'échéance).

### 3. Cloudflare — fait avec Claude (Wrangler est déjà connecté sur le Mac)
```bash
cd ~/populous-app/validation
npx wrangler kv namespace create PROPS          # copier l'identifiant dans wrangler.toml (kv_namespaces.id)
# renseigner WHATSAPP_PHONE_ID dans wrangler.toml (identifiant du numéro d'envoi)
for s in WHATSAPP_TOKEN APP_SECRET GITHUB_TOKEN DESTINATAIRE VERIFY_TOKEN CLE_API; do npx wrangler secret put $s; done
npx wrangler deploy
```
`DESTINATAIRE` : le numéro de Max en chiffres, avec l'indicatif (33…). Il n'est jamais écrit dans le dépôt.
`VERIFY_TOKEN` : un mot de passe au choix. `CLE_API` : une longue chaîne aléatoire (`openssl rand -hex 32`), à recopier aussi dans `~/.populous/validation.env`.

### 4. Webhook (Meta) — après le déploiement
WhatsApp → Configuration → **Webhook** : URL `https://populous-validation.<sous-domaine>.workers.dev/webhook`, jeton de vérification = `VERIFY_TOKEN`,
puis s'abonner au champ **messages**.

### 5. Côté Mac
`~/.populous/validation.env` (droits 600) : `URL=https://populous-validation.<sous-domaine>.workers.dev` et `CLE_API=<la même clé>`.
Test : `python3 -I validation/video/proposer.py quota` doit répondre `{"http": 200, ... "restantes": 3}`.

## Garde-fous
- Signature Meta vérifiée ; seules les réponses venant du numéro de Max sont prises en compte.
- Aucune vidéo n'entre dans le dépôt avant validation. Chaque proposition ne peut être publiée qu'une fois.
- Les clés et jetons ne sont jamais écrits dans un fichier du dépôt.
- Le jeton GitHub expire : prévoir le renouvellement. En cas d'échec de publication, Max reçoit un message d'échec avec le lien du run.
