const express = require('express');
const path    = require('path');
const fs      = require('fs');

const crypto  = require('crypto');

const app  = express();
const PORT = parseInt(process.env.PORT_BORNE || '3000', 10);
app.use(express.json({ limit: '10mb' }));

// ── Mode de la borne ────────────────────────────────────────────────────────
// • Autonome (par défaut, démo) : catalogue wines-data.js, données dans data/,
//   clé Mistral sur la borne (api-key.txt). Fonctionnement d'avant 2026-10.
// • Connecté : si borne-config.json (adresse du serveur central) ET
//   borne-jeton.txt (jeton de cette borne, créé dans l'espace super admin)
//   sont présents. Le catalogue, la stratégie et le sommelier viennent alors du
//   serveur central ; la borne en garde une copie (cache-central/) et continue
//   de proposer 3 vins sans Internet. Plus aucune clé Mistral sur la borne.
//   (Variables WINESELECT_SERVEUR et WINESELECT_JETON : même effet, pour les tests.)
// Empreinte du code réellement installé (26 nov. 2026) : visible dans le back office
// (version de chaque borne) pour vérifier qu'une mise à jour de nuit est bien passée.
const EMPREINTE_CODE = (() => {
  const h = crypto.createHash('sha256');
  for (const f of ['WineSelect.html', 'serveur.js', 'sommelier.js', 'accords.js', 'profils-reference.js']) {
    try { h.update(fs.readFileSync(path.join(__dirname, f))); } catch (e) { /* fichier absent */ }
  }
  return h.digest('hex').slice(0, 8);
})();
const VERSION_BORNE = '2026.10+' + EMPREINTE_CODE;
// Dossier de borne-config.json et borne-jeton.txt (celui de la borne ; autre dossier pour les tests).
const DOSSIER_BORNE = path.resolve(process.env.WINESELECT_DOSSIER_BORNE || __dirname);
const FICHIER_CONFIG_BORNE = path.join(DOSSIER_BORNE, 'borne-config.json');
const FICHIER_JETON_BORNE = path.join(DOSSIER_BORNE, 'borne-jeton.txt');
function lireConnexion() {
  let serveur = process.env.WINESELECT_SERVEUR || '';
  let jeton = process.env.WINESELECT_JETON || '';
  try {
    if (!serveur) serveur = JSON.parse(fs.readFileSync(FICHIER_CONFIG_BORNE, 'utf-8')).serveur || '';
  } catch (e) { /* pas de fichier : mode autonome */ }
  try {
    if (!jeton) jeton = fs.readFileSync(FICHIER_JETON_BORNE, 'utf-8').trim();
  } catch (e) { /* pas de jeton : mode autonome */ }
  if (!serveur || !jeton) return null;
  if (typeof fetch !== 'function') {
    console.error('❌ Mode connecté impossible : Node.js est trop ancien (version 18 ou plus récente requise). La borne reste en mode autonome.');
    return null;
  }
  return { serveur: String(serveur).trim().replace(/\/+$/, ''), jeton };
}
// Modifiable sans redémarrer : l'écran de dépannage installe la borne (adresse + jeton).
let CONNEXION = lireConnexion();

// ── Clé API Mistral ────────────────────────────────────────────────────────────
// Plus AUCUNE clé en dur dans le code source. Deux façons de la fournir :
//   1. Variable d'environnement MISTRAL_API_KEY (prioritaire)
//   2. Fichier "api-key.txt" à côté de ce fichier, contenant uniquement la clé
// Le fichier api-key.txt ne doit JAMAIS être partagé, envoyé par email, ou
// mis dans un dossier synchronisé/partagé publiquement.
function loadApiKey() {
  if (process.env.MISTRAL_API_KEY) return process.env.MISTRAL_API_KEY.trim();
  const keyFile = path.join(__dirname, 'api-key.txt');
  if (fs.existsSync(keyFile)) {
    const key = fs.readFileSync(keyFile, 'utf-8').trim();
    if (key) return key;
  }
  return null;
}

const CONFIG = {
  apiKey : loadApiKey(),
  model  : 'mistral-large-2512', // version figée, comme MISTRAL_MODELE du serveur central
};

// En mode connecté, la clé Mistral est sur le serveur central : aucune ici.
// Sans clé ni jeton (borne neuve, pas encore installée), la borne démarre quand
// même : elle conseille sans IA et son écran de dépannage permet de l'installer.
if (!CONFIG.apiKey && !CONNEXION) {
  console.warn('\n⚠️  Ni clé Mistral ni jeton de borne : la borne conseille sans IA.');
  console.warn('   Pour l\'installer : appui long sur le logo de l\'écran, puis le code (PIN de la borne).\n');
}

// ── PIN admin ────────────────────────────────────────────────────────────────
// Avant : le PIN était une constante en clair dans WineSelect.html, lisible
// par n'importe qui via F12 (Inspecter / Sources). Il est maintenant vérifié
// uniquement côté serveur, sur le même principe que la clé API Mistral.
function loadAdminPin() {
  if (process.env.ADMIN_PIN) return process.env.ADMIN_PIN.trim();
  const pinFile = path.join(__dirname, 'admin-pin.txt');
  if (fs.existsSync(pinFile)) {
    const pin = fs.readFileSync(pinFile, 'utf-8').trim();
    if (pin) return pin;
  }
  return null;
}
const DEFAULT_ADMIN_PIN = '2024';
const ADMIN_PIN = loadAdminPin() || DEFAULT_ADMIN_PIN;
if (ADMIN_PIN === DEFAULT_ADMIN_PIN) {
  console.warn('\n⚠️  PIN admin par défaut (' + DEFAULT_ADMIN_PIN + ') encore utilisé.');
  console.warn('   À changer avant tout déploiement en magasin : crée un fichier');
  console.warn('   "admin-pin.txt" à côté de serveur.js avec ton propre code dedans.\n');
}

// Limite le nombre d'essais de PIN pour empêcher un essai automatisé de
// toutes les combinaisons à 4 chiffres (10 000 possibilités, testables en
// quelques secondes sans cette limite). Compteur en mémoire, réinitialisé
// au redémarrage du serveur — suffisant pour une borne à usage local.
const pinAttempts = new Map(); // ip -> { count, lockedUntil }
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 60 * 1000;

// ── Session admin (token) ───────────────────────────────────────────────────
// Avant : le PIN protégeait l'écran Admin côté React, mais les routes REST
// d'écriture (/api/stock-overrides...)
// acceptaient n'importe quel POST sans aucune vérification — quelqu'un avec
// un accès réseau à la borne pouvait écraser ces fichiers sans jamais taper
// le PIN. On délivre maintenant un token à la validation du PIN, à fournir
// en header X-Admin-Token sur les routes qui doivent rester admin-only.
// (Les anciennes routes /api/profiles et /api/global-ratings, profils et notes
// des clients, sont supprimées depuis novembre 2026 : plus de comptes clients.)
const adminTokens = new Map(); // token -> expiresAt
const ADMIN_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2h, large pour une session gérant

function issueAdminToken() {
  const token = crypto.randomBytes(24).toString('hex');
  adminTokens.set(token, Date.now() + ADMIN_TOKEN_TTL_MS);
  return token;
}

function requireAdminToken(req, res, next) {
  const token = req.get('X-Admin-Token') || '';
  const expiresAt = adminTokens.get(token);
  if (!expiresAt || expiresAt < Date.now()) {
    adminTokens.delete(token);
    return res.status(401).json({ ok: false, error: 'Session admin expirée ou invalide — reconnecte-toi.' });
  }
  next();
}

// Nettoyage périodique des tokens expirés (mémoire, remise à zéro au redémarrage).
setInterval(() => {
  const now = Date.now();
  for (const [token, expiresAt] of adminTokens) {
    if (expiresAt < now) adminTokens.delete(token);
  }
}, 10 * 60 * 1000).unref();

app.post('/api/admin-auth', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = pinAttempts.get(ip) || { count: 0, lockedUntil: 0 };

  if (entry.lockedUntil > now) {
    const waitSec = Math.ceil((entry.lockedUntil - now) / 1000);
    return res.status(429).json({ ok: false, error: 'Trop d\'essais. Réessaie dans ' + waitSec + 's.' });
  }

  const pin = (req.body && req.body.pin) ? String(req.body.pin) : '';
  if (pin === ADMIN_PIN) {
    pinAttempts.delete(ip);
    return res.json({ ok: true, token: issueAdminToken() });
  }

  entry.count += 1;
  if (entry.count >= PIN_MAX_ATTEMPTS) {
    entry.lockedUntil = now + PIN_LOCKOUT_MS;
    entry.count = 0;
  }
  pinAttempts.set(ip, entry);
  res.json({ ok: false });
});

// Le dossier de la borne est servi tel quel (WineSelect.html, wines-data.js...), mais
// jamais ses secrets ni ses données : la clé API, le PIN admin, data/,
// les sauvegardes et les outils. Sans ce filtre, n'importe
// quel appareil du réseau du magasin pouvait lire http://<borne>:3000/api-key.txt.
// Mode connecté (2026-10) : aussi le jeton de la borne, sa copie du catalogue
// central, et le serveur central lui-même (sa configuration .env contient la clé
// Mistral) quand les deux tournent sur le même PC.
const CHEMINS_INTERDITS = /^\/(data|node_modules|tests|site-vitrine|central|central-data|central-emails|cache-central)(\/|$)|^\/(api-key|admin-pin|borne-jeton)\.txt$|^\/borne-config[\w.-]*\.json$|\.(bak|tmp|log|bat|md|env)$|\.bak-|(^|\/)\./i;
app.use((req, res, next) => {
  let chemin = '/';
  try { chemin = decodeURIComponent(req.path); } catch (e) { return res.status(400).end(); }
  if (CHEMINS_INTERDITS.test(chemin.replace(/\\/g, '/'))) return res.status(404).end();
  next();
});
// Dernière demande de l'écran (hors /version, appelé chaque minute en veille) :
// la borne ne se relance jamais pendant qu'un client s'en sert (voir surveillance).
let derniereActiviteEcran = 0;
app.use((req, res, next) => { if (req.path !== '/version') derniereActiviteEcran = Date.now(); next(); });
// Mode connecté : le catalogue servi à l'écran est celui du serveur central
// (copie en mémoire), à la place du fichier wines-data.js de la borne.
// (Routes toujours déclarées, actives seulement en mode connecté : la borne
// peut être installée depuis l'écran de dépannage sans redémarrer.)
{
  app.get('/wines-data.js', (req, res, next) => {
    if (!CONNEXION) return next();
    res.type('application/javascript');
    res.set('Cache-Control', 'no-store');
    res.send('// Catalogue du magasin, reçu du serveur central (version ' + ETAT_CENTRAL.versionCatalogue + ')\n' +
      'window.WS_MODE_CONNECTE = true;\n' +
      'window.WS_VERSION_CATALOGUE = ' + JSON.stringify(versionEcran()) + ';\n' +
      'window.WINES_DATA = ' + JSON.stringify(BASE_CATALOG) + ';\n');
  });
  // L'administration se fait désormais dans l'espace de gestion en ligne :
  // la borne ne garde plus de stocks ni de stratégie à elle.
  const LECTURE_VIDE = { '/api/stock-overrides': [], '/api/config-reco': { strategie: 'neutre' } };
  app.use(Object.keys(LECTURE_VIDE), (req, res, next) => {
    if (!CONNEXION) return next();
    if (req.method === 'GET') return res.json(LECTURE_VIDE[req.baseUrl]);
    res.status(409).json({ ok: false, error: 'Cette borne est gérée depuis l\'espace de gestion en ligne.' });
  });
}
app.use(express.static(path.join(__dirname), { dotfiles: 'deny' }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'WineSelect.html')));

// ── Limitation de débit sur les routes qui appellent l'API Mistral ─────────
// Chaque appel à /sommelier ou /selection-accord consomme du budget API,
// sans frein jusqu'ici. Une boucle de requêtes (bug client, page qui se
// recharge en boucle, borne exposée au-delà du réseau local) pouvait donc
// consommer le budget sans qu'on s'en aperçoive. Fenêtre glissante simple,
// en mémoire — remise à zéro au redémarrage, suffisant pour une borne à
// usage local. 30/min est large pour un usage normal (quelques messages
// par session de chat) tout en bloquant un emballement.
const rateLimitHits = new Map(); // ip -> [timestamps des requêtes dans la dernière minute]
// groupe : compteur à part (ex. 'mesures' : satisfaction et usage, qui ne doivent
// pas entamer les 30 appels à l'IA par minute de l'écran).
const rateLimitGroupes = { '': rateLimitHits };
function rateLimit(maxPerMinute, groupe) {
  const carte = rateLimitGroupes[groupe || ''] || (rateLimitGroupes[groupe] = new Map());
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const windowStart = now - 60 * 1000;
    const hits = (carte.get(ip) || []).filter(t => t > windowStart);
    if (hits.length >= maxPerMinute) {
      console.warn('⚠️  Limite de débit atteinte pour', ip, '(' + hits.length + ' requêtes/min sur ' + req.path + ')');
      return res.status(429).json({ error: 'Trop de requêtes. Réessaie dans quelques instants.' });
    }
    hits.push(now);
    carte.set(ip, hits);
    next();
  };
}
// Nettoyage périodique pour ne pas accumuler indéfiniment des entrées IP
// devenues inactives (mémoire, pas fichier — pas de risque de corruption).
setInterval(() => {
  const cutoff = Date.now() - 60 * 1000;
  for (const carte of Object.values(rateLimitGroupes)) {
    for (const [ip, hits] of carte) {
      const fresh = hits.filter(t => t > cutoff);
      if (fresh.length) carte.set(ip, fresh);
      else carte.delete(ip);
    }
  }
}, 10 * 60 * 1000).unref();

// ── Persistance serveur (data/*.json) ───────────────────────────────────────
// Données de la borne en mode autonome (stocks importés, stratégie,
// réponses de satisfaction et mesures d'usage). Aucune donnée sur les clients.
// (WINESELECT_DONNEES : autre dossier, pour les tests.)
const DATA_DIR = path.resolve(process.env.WINESELECT_DONNEES || path.join(__dirname, 'data'));
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function dataFile(name) { return path.join(DATA_DIR, name + '.json'); }

// Comptes clients supprimés (novembre 2026) : les anciens profils (numéros de
// carte, cave) et notes des clients encore présents sur la borne sont effacés
// au démarrage. Rien ne les recrée. Même chose pour les prix d'achat (supprimés
// de WineSelect en novembre 2026).
for (const nom of ['profiles', 'global-ratings', 'prix-achat']) {
  for (const fichier of [dataFile(nom), dataFile(nom) + '.tmp']) {
    try {
      if (fs.existsSync(fichier)) { fs.unlinkSync(fichier); console.log('🧹 Ancien fichier effacé : data/' + path.basename(fichier)); }
    } catch (e) { console.warn('⚠️  ' + path.basename(fichier) + ' non effacé :', e.message); }
  }
}

function readJSON(name, fallback) {
  try {
    const raw = fs.readFileSync(dataFile(name), 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

// Écriture atomique : on écrit dans un fichier temporaire puis on renomme.
// Ça évite un fichier corrompu si la borne s'éteint pendant l'écriture.
function writeJSONAtomic(name, data) {
  const tmp = dataFile(name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf-8');
  fs.renameSync(tmp, dataFile(name));
}

function makePersistedRoute(name, opts) {
  opts = opts || {};
  const fallback = opts.defaultValue !== undefined ? opts.defaultValue : {};
  const writeMiddlewares = opts.protect ? [requireAdminToken] : [];

  app.get('/api/' + name, (req, res) => {
    res.json(readJSON(name, fallback));
  });
  app.post('/api/' + name, ...writeMiddlewares, (req, res) => {
    try {
      writeJSONAtomic(name, req.body !== undefined ? req.body : fallback);
      if (opts.onWrite) opts.onWrite();
      res.json({ ok: true });
    } catch (e) {
      console.error('❌ Écriture data/' + name + '.json impossible :', e.message);
      res.status(500).json({ ok: false, error: e.message });
    }
  });
}

// stock-overrides : alimenté UNIQUEMENT depuis Admin > Config (import CSV /
// mise en avant), donc protégé par token admin. onWrite réapplique aussitôt
// les overrides sur le catalogue servi au sommelier (voir applyStockOverrides).
makePersistedRoute('stock-overrides', {
  protect: true,
  defaultValue: [],
  onWrite: () => applyStockOverrides(),
});
// config-reco : stratégie de recommandation choisie par le gérant (Admin > Config).
// Lecture libre (rien de sensible), écriture réservée à l'admin.
makePersistedRoute('config-reco', { protect: true, defaultValue: { strategie: 'neutre' } });

// Objectif commercial du magasin, lu à chaque demande (fichiers minuscules) :
// { strategie }. Sert UNIQUEMENT au départage côté serveur (voir
// bonusStrategie dans accords.js) : jamais envoyé à Mistral ni à l'écran client.
function lireCommercial() {
  const conf = readJSON('config-reco', { strategie: 'neutre' }) || {};
  const strategie = ['neutre', 'panier', 'stock'].includes(conf.strategie) ? conf.strategie : 'neutre';
  return { strategie };
}

// ── Chargement du catalogue ───────────────────────────────────────────────────
// BASE_CATALOG = données brutes de wines-data.js, jamais modifiées en mémoire.
// WINES_CATALOG = BASE_CATALOG + overrides stock/prix/mise en avant importés
// depuis Admin > Config (data/stock-overrides.json). C'est TOUJOURS
// WINES_CATALOG qu'utilisent /sommelier et /selection-accord, pour que
// le sommelier raisonne sur les mêmes prix/stock que ceux affichés sur les
// cartes côté client après un import CSV — avant ce correctif, un import
// mettait à jour l'affichage mais le sommelier continuait de filtrer avec les
// anciens prix de wines-data.js (budget/stock potentiellement incohérents).
let BASE_CATALOG   = [];
let WINES_CATALOG  = [];

function loadCatalog() {
  // Le catalogue vit désormais dans son propre fichier (wines-data.js),
  // séparé de WineSelect.html. Ça permet à chaque magasin d'avoir son
  // propre catalogue sans dupliquer toute l'application : WineSelect.html
  // et serveur.js restent identiques partout et se mettent à jour via le
  // système auto-update habituel ; seul wines-data.js change d'un magasin
  // à l'autre et n'est PAS écrasé par cette mise à jour générique.
  // Mode connecté : on part de la dernière copie du catalogue central ; à défaut
  // (première mise en route sans Internet), du wines-data.js présent.
  if (CONNEXION && chargerCacheCentral()) return;
  try {
    const file = path.join(__dirname, 'wines-data.js');
    if (!fs.existsSync(file)) {
      console.warn('⚠️  wines-data.js introuvable — voir INSTALLER.bat / migration');
      return;
    }
    const code = fs.readFileSync(file, 'utf-8');
    const sandbox = { window: {} };
    // Le fichier ne fait que peupler window.WINES_DATA / window.CATALOG_DATA :
    // l'exécuter dans un contexte minimal isolé suffit, pas besoin d'un
    // vrai bac à sable (fichier généré et maintenu par nous, pas une entrée
    // utilisateur).
    new Function('window', code)(sandbox.window);
    BASE_CATALOG = sandbox.window.WINES_DATA || [];
    console.log('📦 Catalogue:', BASE_CATALOG.length, 'vins depuis wines-data.js');
    applyStockOverrides();
  } catch(e) {
    console.warn('⚠️  Erreur catalogue:', e.message);
  }
}

// Fusionne data/stock-overrides.json (id, stock, price, featured) sur
// BASE_CATALOG pour produire WINES_CATALOG. Appelé au démarrage et après
// chaque import CSV / mise en avant depuis Admin > Config, pour que le sommelier
// voie immédiatement les nouveaux prix/stocks sans redémarrer le serveur.
// ── Identité des vins (libellé) ─────────────────────────────────────────────
// La règle est dans sommelier.js (libelleVin), partagée avec le serveur central.
const CHAMPS_FICHE = ['domaine', 'cuvee', 'millesime', 'photo', 'emplacement'];
const libelleVin = w => SOMMELIER.libelleVin(w);
// Après l'application des stocks/prix : recopie les champs de fiche importés
// par l'admin et calcule le libellé de chaque vin du catalogue serveur.
function enrichirFiches() {
  const overrides = readJSON('stock-overrides', []);
  const byId = new Map((Array.isArray(overrides) ? overrides : []).map(o => [o.id, o]));
  WINES_CATALOG = WINES_CATALOG.map(w => {
    const o = byId.get(w.id);
    const x = Object.assign({}, w);
    if (o) CHAMPS_FICHE.forEach(k => { if (o[k] != null && String(o[k]).trim()) x[k] = String(o[k]).trim(); });
    x.libelle = libelleVin(x);
    return x;
  });
}
function applyStockOverrides() {
  applyStockOverridesBase();
  try { enrichirFiches(); } catch (e) { console.warn('⚠️  Libellés des vins non calculés :', e.message); }
}
function applyStockOverridesBase() {
  const overrides = readJSON('stock-overrides', []);
  if (!Array.isArray(overrides) || !overrides.length) {
    WINES_CATALOG = BASE_CATALOG;
    return;
  }
  const byId = new Map(overrides.map(o => [o.id, o]));
  WINES_CATALOG = BASE_CATALOG.map(w => {
    const o = byId.get(w.id);
    if (!o) return w;
    const price = (typeof o.price === 'number' && o.price > 0) ? o.price : w.price;
    return {
      ...w,
      price,
      stock: (typeof o.stock === 'number' && o.stock >= 0) ? o.stock : w.stock,
      featured: typeof o.featured === 'boolean' ? o.featured : w.featured,
    };
  });
  console.log('🔄 Overrides stock/prix appliqués au catalogue serveur (' + overrides.length + ' vin(s)).');
}

// ═══════════════════════════════════════════════════════════════════════════
//  MODE CONNECTÉ : catalogue et sommelier du serveur central
//  • Au démarrage puis chaque minute : la borne demande la version du
//    catalogue de son magasin, le télécharge s'il a changé et en garde une copie
//    (cache-central/). C'est aussi le « signe de vie » vu dans le back office.
//  • Sommelier et sélection guidée : transmis au serveur central. S'il ne répond
//    pas (Internet coupé, serveur en panne, quota atteint), la sélection guidée
//    tourne ici avec le moteur d'accords, sans IA (3 vins, rôles, raisons) ; le
//    chat renvoie une erreur et l'écran utilise son repli habituel.
//  • Couleurs conseillées, profils des vins : toujours calculés ici (sans IA).
// ═══════════════════════════════════════════════════════════════════════════
const DOSSIER_CACHE = path.resolve(process.env.WINESELECT_CACHE || path.join(__dirname, 'cache-central'));
const FICHIER_CACHE_CATALOGUE = path.join(DOSSIER_CACHE, 'catalogue.json');
const FICHIER_CACHE_CONFIG = path.join(DOSSIER_CACHE, 'config.json');
// Chaque minute (avant le 18 nov. 2026 : 5 min ; un import mettait jusqu'à ~10 min
// à paraître sur la tablette). Appel léger : version du catalogue seulement.
const SYNCHRO_MS = (parseFloat(process.env.WINESELECT_SYNCHRO_SECONDES) || 60) * 1000;
const ETAT_CENTRAL = { versionCatalogue: null, derniereSynchro: null, joignable: null, derniereErreur: null, magasin: null };

// ── Adresse de secours et diagnostic réseau (3 déc. 2026) ──────────────────
// La tablette du Super U a cessé de joindre gestion.wineselect-france.fr tout en
// gardant Internet (filtrage du réseau du magasin ?). Si l'adresse principale
// échoue (réseau, pas une réponse HTTP), la borne essaie la même application
// sous l'adresse de Scalingo. La synchronisation essaie toujours la principale
// d'abord ; les autres appels prennent celle qui a marché en dernier.
// La cause de l'échec est traduite (DNS, connexion refusée, délai, certificat
// intercepté...) pour l'écran de dépannage, et envoyée au serveur central
// (en-tête X-WineSelect-Diagnostic) dès qu'il est joint, panne comprise.
const ADRESSES_SECOURS = { 'https://gestion.wineselect-france.fr': 'https://wineselect.osc-fr1.scalingo.io' };
if (process.env.WINESELECT_SECOURS_CENTRAL) { // tests : « principale=>secours »
  const [a, b] = process.env.WINESELECT_SECOURS_CENTRAL.split('=>');
  if (a && b) ADRESSES_SECOURS[a.trim()] = b.trim();
}
const RESEAU = { surSecours: false, echecPrincipale: null, panne: null };
const LIBELLES_RESEAU = {
  ENOTFOUND: 'adresse introuvable (DNS)', EAI_AGAIN: 'adresse introuvable pour l\'instant (DNS)',
  ECONNREFUSED: 'connexion refusée', ECONNRESET: 'connexion coupée (filtrage du réseau ?)',
  ETIMEDOUT: 'délai de connexion dépassé', UND_ERR_CONNECT_TIMEOUT: 'délai de connexion dépassé',
  ENETUNREACH: 'réseau injoignable', EHOSTUNREACH: 'serveur injoignable',
  SELF_SIGNED_CERT_IN_CHAIN: 'certificat intercepté (filtrage du réseau)', DEPTH_ZERO_SELF_SIGNED_CERT: 'certificat intercepté (filtrage du réseau)',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'certificat intercepté (filtrage du réseau)', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'certificat non vérifiable (filtrage du réseau ?)',
  ERR_TLS_CERT_ALTNAME_INVALID: 'certificat d\'un autre site (filtrage du réseau)',
  CERT_HAS_EXPIRED: 'certificat expiré (horloge de la tablette ?)', CERT_NOT_YET_VALID: 'certificat pas encore valable (horloge de la tablette ?)',
};
function causeReseau(e) {
  if (!e) return 'erreur inconnue';
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'pas de réponse dans le délai';
  const c = e.cause || {};
  const code = c.code || (Array.isArray(c.errors) && c.errors[0] && c.errors[0].code) || e.code || '';
  return (LIBELLES_RESEAU[code] || c.message || e.message || 'erreur réseau') + (code ? ' [' + code + ']' : '');
}
const enAscii = s => String(s).normalize('NFD').replace(/[^\x20-\x7e]/g, '').slice(0, 300);
// Appel au serveur central par l'adresse principale, sinon de secours.
async function fetchCentral(cheminComplet, init, delaiMs, principaleDAbord) {
  const principale = CONNEXION.serveur, secours = ADRESSES_SECOURS[principale];
  const ordre = secours ? (RESEAU.surSecours && !principaleDAbord ? [secours, principale] : [principale, secours]) : [principale];
  let echec = null;
  for (const adresse of ordre) {
    try {
      const r = await fetch(adresse + cheminComplet, Object.assign({}, init, { signal: AbortSignal.timeout(delaiMs) }));
      if (adresse === principale) {
        if (RESEAU.surSecours) console.log('✅ Adresse principale du serveur central de nouveau joignable.');
        RESEAU.surSecours = false; RESEAU.echecPrincipale = null;
      } else {
        if (!RESEAU.surSecours) console.warn('🛟 Adresse principale injoignable (' + RESEAU.echecPrincipale + ') : adresse de secours ' + adresse + '.');
        RESEAU.surSecours = true;
      }
      return r;
    } catch (e) {
      echec = e;
      if (adresse === principale) RESEAU.echecPrincipale = causeReseau(e);
    }
  }
  throw new Error(secours ? 'principale : ' + RESEAU.echecPrincipale + ' ; secours : ' + causeReseau(echec) : causeReseau(echec));
}
// En-tête de diagnostic (ASCII) joint à la synchronisation, ou null s'il n'y a rien à dire.
function diagnosticReseau() {
  const parties = [];
  if (RESEAU.surSecours) parties.push('adresse de secours ; principale : ' + RESEAU.echecPrincipale);
  if (RESEAU.panne) parties.push('panne depuis ' + RESEAU.panne.debut.slice(0, 16) + 'Z : ' + RESEAU.panne.cause);
  return parties.length ? enAscii(parties.join(' | ')) : null;
}

async function appelCentral(chemin, options) {
  const o = options || {};
  const r = await fetchCentral('/api/borne' + chemin, {
    method: o.corps ? 'POST' : 'GET',
    headers: Object.assign({ Authorization: 'Bearer ' + CONNEXION.jeton, 'X-WineSelect-Version': VERSION_BORNE },
      o.corps ? { 'Content-Type': 'application/json' } : {}, o.entetes || {}),
    body: o.corps ? JSON.stringify(o.corps) : undefined,
  }, o.delai || 15000, !!o.principaleDAbord);
  let corps = null;
  try { corps = await r.json(); } catch (e) { /* réponse vide ou illisible */ }
  return { status: r.status, corps };
}

// Écriture atomique : jamais de copie à moitié écrite si la borne s'éteint.
function ecrireCache(fichier, donnees) {
  fs.mkdirSync(DOSSIER_CACHE, { recursive: true });
  fs.writeFileSync(fichier + '.tmp', JSON.stringify(donnees), 'utf-8');
  fs.renameSync(fichier + '.tmp', fichier);
}

// Version que l'écran compare à la sienne pour se recharger entre deux clients :
// celle du catalogue, suivie de l'empreinte du code (mise à jour de nuit).
function versionEcran() {
  return ETAT_CENTRAL.versionCatalogue === null ? null : ETAT_CENTRAL.versionCatalogue + '+' + EMPREINTE_CODE;
}
function installerCatalogue(vins, version, source) {
  BASE_CATALOG = vins;
  WINES_CATALOG = SOMMELIER.avecLibelles(vins);
  ETAT_CENTRAL.versionCatalogue = version;
  console.log('📦 Catalogue : ' + vins.length + ' vins (' + source + ', version ' + version + ')');
}

function chargerCacheCentral() {
  try {
    const c = JSON.parse(fs.readFileSync(FICHIER_CACHE_CATALOGUE, 'utf-8'));
    if (!Array.isArray(c.vins)) return false;
    installerCatalogue(c.vins, c.version, 'copie locale du catalogue central');
    return true;
  } catch (e) {
    return false;
  }
}

// ── Photos des vins (mode connecté) ─────────────────────────────────────────
// Le champ photo d'un vin vaut « photos-magasin/<fichier> » : la photo est servie
// par le serveur central (aux seules bornes du magasin) et gardée ici, dans
// cache-central/photos/, pour rester affichée sans Internet.
const PREFIXE_PHOTO = 'photos-magasin/';
const DOSSIER_PHOTOS = path.join(DOSSIER_CACHE, 'photos');
const NOM_PHOTO = /^[\w-]{1,64}\.(png|jpe?g|webp)$/i;
const TYPES_PHOTO = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
// Pour l'écran de dépannage : dernière photo que le central n'a pas pu donner.
const ETAT_PHOTOS = { dernierEchec: null };
// Photos attendues par le catalogue (servies par le central) et déjà sur la borne.
function bilanPhotos() {
  const attendues = [...new Set(BASE_CATALOG.map(w => String(w.photo || ''))
    .filter(p => p.startsWith(PREFIXE_PHOTO)).map(p => p.slice(PREFIXE_PHOTO.length)))]
    .filter(f => NOM_PHOTO.test(f));
  const presentes = attendues.filter(f => fs.existsSync(path.join(DOSSIER_PHOTOS, f))).length;
  return { attendues: attendues.length, presentes, enCours: photosEnCours, dernierEchec: ETAT_PHOTOS.dernierEchec };
}
// « 650/677 », suivi du dernier échec (ASCII seulement : en-tête HTTP).
function resumePhotos() {
  try {
    const b = bilanPhotos(), e = b.dernierEchec;
    return (b.presentes + '/' + b.attendues + (b.enCours ? ' en cours' : '') +
      (e ? ' ; dernier echec ' + e.le.slice(0, 16) + 'Z ' + e.fichier + ' : ' + e.raison : ''))
      .normalize('NFD').replace(/[^\x20-\x7e]/g, '').slice(0, 200);
  } catch (err) { return 'inconnu'; }
}
async function telechargerPhoto(fichier) {
  if (!CONNEXION || !NOM_PHOTO.test(fichier)) return false;
  const r = await fetchCentral('/api/borne/photos/' + encodeURIComponent(fichier), {
    headers: { Authorization: 'Bearer ' + CONNEXION.jeton, 'X-WineSelect-Version': VERSION_BORNE },
  }, 20000);
  if (r.status !== 200 || !/^image\//.test(r.headers.get('content-type') || '')) {
    ETAT_PHOTOS.dernierEchec = { fichier, raison: 'HTTP ' + r.status, le: new Date().toISOString() };
    return false;
  }
  const contenu = Buffer.from(await r.arrayBuffer());
  if (!contenu.length || contenu.length > 5 * 1024 * 1024) {
    ETAT_PHOTOS.dernierEchec = { fichier, raison: 'fichier vide ou trop lourd', le: new Date().toISOString() };
    return false;
  }
  fs.mkdirSync(DOSSIER_PHOTOS, { recursive: true });
  const cible = path.join(DOSSIER_PHOTOS, fichier);
  // fichier temporaire propre à ce téléchargement : la même photo peut être demandée en même temps par l'écran
  const tmp = cible + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
  fs.writeFileSync(tmp, contenu);
  fs.renameSync(tmp, cible);
  return true;
}
let photosEnCours = false;
async function telechargerPhotosManquantes(vins) {
  if (photosEnCours || !CONNEXION) return;
  photosEnCours = true;
  let recues = 0;
  try {
    const fichiers = [...new Set((vins || []).map(w => String(w.photo || ''))
      .filter(p => p.startsWith(PREFIXE_PHOTO)).map(p => p.slice(PREFIXE_PHOTO.length)))]
      .filter(f => NOM_PHOTO.test(f) && !fs.existsSync(path.join(DOSSIER_PHOTOS, f)));
    // 4 téléchargements à la fois (25 nov. 2026 : 633 nouvelles photos d'un coup au Monoprix,
    // une par une, laissaient des espaces vides plusieurs minutes). Une photo trop lente ne
    // bloque plus les autres : arrêt seulement après 8 échecs d'affilée (central injoignable),
    // reprise à la synchronisation suivante.
    let i = 0, echecsSuite = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (echecsSuite < 8 && i < fichiers.length) {
        const f = fichiers[i++];
        try {
          if (await telechargerPhoto(f)) { recues++; echecsSuite = 0; } else echecsSuite++;
        } catch (e) {
          ETAT_PHOTOS.dernierEchec = { fichier: f, raison: e.message, le: new Date().toISOString() };
          echecsSuite++;
        }
      }
    }));
    if (recues) console.log('🖼  Photos : ' + recues + ' reçue(s) du serveur central');
  } finally { photosEnCours = false; }
}
app.get('/' + PREFIXE_PHOTO + ':fichier', async (req, res) => {
  const fichier = String(req.params.fichier || '');
  if (!NOM_PHOTO.test(fichier)) return res.status(404).end();
  const chemin = path.join(DOSSIER_PHOTOS, fichier);
  if (!fs.existsSync(chemin)) {
    try { await telechargerPhoto(fichier); } catch (e) { /* hors connexion : l'écran dessine la bouteille */ }
    if (!fs.existsSync(chemin)) return res.status(404).end();
  }
  res.type(TYPES_PHOTO[fichier.split('.').pop().toLowerCase()]);
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(chemin);
});

async function synchroniser() {
  try {
    // État des photos joint à l'appel : visible du super admin (Magasins → bornes).
    // Panne de moins de 5 min (coupure passagère) : rien à signaler.
    if (RESEAU.panne && Date.now() - Date.parse(RESEAU.panne.debut) < 5 * 60 * 1000) RESEAU.panneCourte = true;
    const diagnostic = RESEAU.panneCourte ? (RESEAU.surSecours ? diagnosticReseau() : null) : diagnosticReseau();
    const entetes = Object.assign({ 'X-WineSelect-Photos': resumePhotos() }, diagnostic ? { 'X-WineSelect-Diagnostic': diagnostic } : {});
    const conf = await appelCentral('/config', { entetes, principaleDAbord: true });
    if (conf.status === 200) { RESEAU.panne = null; RESEAU.panneCourte = false; } // panne signalée (ou trop courte pour l'être)
    if (conf.status !== 200 || !conf.corps) {
      throw new Error('HTTP ' + conf.status + (conf.corps && conf.corps.error ? ' — ' + conf.corps.error : ''));
    }
    ecrireCache(FICHIER_CACHE_CONFIG, conf.corps);
    ETAT_CENTRAL.magasin = conf.corps.magasin;
    if (conf.corps.versionCatalogue !== ETAT_CENTRAL.versionCatalogue || !WINES_CATALOG.length) {
      const cat = await appelCentral('/catalogue', { delai: 30000 });
      if (cat.status !== 200 || !cat.corps || !Array.isArray(cat.corps.vins)) throw new Error('catalogue : HTTP ' + cat.status);
      ecrireCache(FICHIER_CACHE_CATALOGUE, cat.corps);
      installerCatalogue(cat.corps.vins, cat.corps.version, 'serveur central');
    }
    if (ETAT_CENTRAL.joignable === false) console.log('✅ Serveur central de nouveau joignable.');
    ETAT_CENTRAL.joignable = true;
    ETAT_CENTRAL.derniereSynchro = new Date().toISOString();
    // Joint par l'adresse de secours : la cause reste visible sur l'écran de dépannage.
    ETAT_CENTRAL.derniereErreur = RESEAU.surSecours ? 'adresse principale : ' + RESEAU.echecPrincipale + ' (adresse de secours utilisée)' : null;
    envoyerMesuresEnAttente(); // satisfaction et usage gardés pendant une coupure
    telechargerPhotosManquantes(BASE_CATALOG); // en arrière-plan, sans bloquer la synchronisation
  } catch (e) {
    if (ETAT_CENTRAL.joignable !== false) console.warn('⚠️  Serveur central injoignable (' + e.message + ') : la borne continue avec sa copie locale.');
    ETAT_CENTRAL.joignable = false;
    ETAT_CENTRAL.derniereErreur = e.message;
    if (!RESEAU.panne) RESEAU.panne = { debut: new Date().toISOString(), cause: e.message };
    else RESEAU.panne.cause = e.message;
  }
}

// Transmet une demande au sommelier central. Renvoie null s'il faut répondre
// ici : serveur injoignable, en panne, quota atteint, borne refusée...
// (Une demande invalide, 400, est renvoyée telle quelle : la refaire ici ne
// donnerait pas mieux.)
async function relayer(chemin, corps) {
  try {
    const r = await appelCentral(chemin, { corps, delai: 90000 });
    if ((r.status >= 200 && r.status < 300) || r.status === 400) return r;
    console.warn('⚠️  ' + chemin + ' : serveur central HTTP ' + r.status + (r.corps && r.corps.error ? ' (' + r.corps.error + ')' : '') + ' → réponse de la borne');
  } catch (e) {
    console.warn('⚠️  ' + chemin + ' : serveur central injoignable (' + e.message + ') → réponse de la borne');
    ETAT_CENTRAL.joignable = false;
  }
  return null;
}
// Hors connexion : tout appel à l'IA échoue tout de suite, le moteur prend ses replis.
const SANS_IA = () => Promise.reject(new Error('serveur central injoignable'));

// Chat hors connexion : la demande du client est traduite en sélection guidée
// (plat, budget et couleur repérés par les mêmes règles que le sommelier), puis
// le moteur d'accords choisit 3 vins, sans IA. La réponse garde le format du
// chat (🥇 ⭐ ✨ puis [WINES:…]) pour que l'écran l'affiche normalement.
const LIBELLES_PLAT = { 'viande': 'votre viande', 'volaille': 'votre volaille', 'poisson': 'votre poisson',
  'fruits de mer': 'vos fruits de mer', 'fromage': 'vos fromages', 'charcuterie': 'votre charcuterie',
  'dessert': 'votre dessert', 'barbecue': 'votre barbecue', 'méditerranéen': 'votre plat', 'asiatique': 'votre plat' };
async function chatHorsLigne(messages) {
  const duClient = (Array.isArray(messages) ? messages : []).filter(m => m && m.role === 'user' && typeof m.content === 'string');
  if (!duClient.length || !WINES_CATALOG.length) return null;
  const dernier = duClient[duClient.length - 1].content.toLowerCase();
  const plat = SOMMELIER.detectPairing(duClient);
  const budget = SOMMELIER.detectBudget(duClient);
  const tranche = !budget ? '10-15' : budget.max <= 6 ? '-6' : budget.max <= 10 ? '6-10' : budget.max <= 15 ? '10-15' : budget.max <= 25 ? '15-25' : '25+';
  // Budget annoncé : sa fourchette exacte, jamais au-dessus du plafond (règle du sommelier).
  const fourchette = budget ? { min: budget.min, max: budget.openFloor ? budget.max : SOMMELIER.plafondBudget(budget) } : undefined;
  // Couleur, goût et occasion : mêmes règles que le chat (sommelier.js). L'ancien repérage
  // (\b après « é ») ne reconnaissait pas « rosé » : « un rosé pas cher » donnait un rouge,
  // un blanc et un rosé (17 nov. 2026). Repli sur l'ancien repérage si sommelier.js est ancien.
  const style = SOMMELIER.detecterStyle ? SOMMELIER.detecterStyle(duClient) : null;
  const couleur = SOMMELIER.detecterStyle ? (style && style.couleur) || null
    : /\brouges?\b/.test(dernier) ? 'rouge' : /\bblancs?\b/.test(dernier) ? 'blanc' : /\bros[ée]s?(?![a-z])/.test(dernier) ? 'rosé'
    : /bulles|champagne|cr[ée]mant|p[ée]tillant/.test(dernier) ? 'bulles' : null;
  const cadeau = style ? style.occasion === 'offrir' : /cadeau|offrir|offert|à offrir/.test(dernier);
  const gout = style && style.gout ? style.gout : 'inconnu';
  const demande = cadeau ? { occasion: 'offrir', gout, budget: tranche, fourchette, couleur }
    : plat === 'apéritif' ? { occasion: 'aperitif', gout, budget: tranche, fourchette, couleur }
    : plat ? { occasion: 'repas', pairing: plat, budget: tranche, fourchette, couleur }
    : { occasion: 'offrir', gout, budget: tranche, fourchette, couleur };
  // Format autre que 75 cl seulement s'il est demandé (« demi-bouteille », « magnum »…)
  const fmt = SOMMELIER.formatDemande ? SOMMELIER.formatDemande(duClient) : null;
  if (fmt) demande.format = fmt.petit && !fmt.grand ? 'petit' : fmt.grand && !fmt.petit ? 'grand' : undefined;
  const r = await SOMMELIER.selectionAccord(demande, envSommelier());
  const vins = ((r.body && r.body.ids) || []).map(id => WINES_CATALOG.find(w => w.id === id)).filter(Boolean)
    .sort((a, b) => a.price - b.price);
  if (vins.length !== 3) return null;
  const raisons = r.body.reasons || {};
  const prix = p => (Math.round(p * 100) / 100).toString().replace('.', ',') + '€';
  const intro = cadeau ? 'Pour offrir, voici trois vins de notre rayon :'
    : plat === 'apéritif' ? 'Pour l\'apéritif, voici trois vins de notre rayon :'
    : plat ? 'Pour accompagner ' + (LIBELLES_PLAT[plat] || 'votre plat') + ', voici trois vins de notre rayon :'
    : couleur ? 'Voici trois ' + { rouge: 'rouges', blanc: 'blancs', 'rosé': 'rosés', bulles: 'vins effervescents' }[couleur] + ' de notre rayon :'
    : 'Voici trois valeurs sûres de notre rayon :';
  const texte = intro + '\n\n' + ['🥇', '⭐', '✨'].map((icone, i) =>
    icone + ' ' + (vins[i].libelle || vins[i].name) + ' — ' + prix(vins[i].price) + '\n' + (raisons[vins[i].id] || vins[i].tastingNotes || '')).join('\n\n') +
    '\n\n[WINES:' + vins.map(w => w.id).join(',') + ']';
  return { text: texte };
}

// ── Sommelier : chat, sélection guidée, couleurs conseillées, profils ─────────
// Toute la logique est dans sommelier.js, partagée avec le serveur central.
// Ici, on lui passe seulement le catalogue de CETTE borne, la stratégie du
// magasin et la clé Mistral, puis on renvoie sa réponse.
const SOMMELIER = chargerSommelier();
function envSommelier() {
  // Borne connectée (secours local) ou borne sans clé : moteur d'accords sans IA.
  if (CONNEXION || !CONFIG.apiKey) return { catalogue: WINES_CATALOG, config: CONFIG, callApi: SANS_IA };
  return { catalogue: WINES_CATALOG, commercial: lireCommercial(), config: CONFIG };
}
const repondre = res => r => res.status(r.status || 200).json(r.body);
const erreur500 = res => e => {
  console.error('Erreur:', e.message);
  if (!res.headersSent) res.status(500).json({ error: e.message });
};

app.post('/sommelier', rateLimit(30), (req, res) => {
  if (CONNEXION) {
    // Seule la conversation part : le serveur central construit lui-même le prompt.
    const messages = (req.body || {}).messages;
    return relayer('/sommelier', { messages }).then(async r => {
      if (r) return res.status(r.status).json(r.corps);
      const local = await chatHorsLigne(messages).catch(e => { console.warn('⚠️  Chat hors connexion :', e.message); return null; });
      if (local) return res.json(local);
      res.status(503).json({ error: 'Sommelier momentanément indisponible.' });
    }).catch(erreur500(res));
  }
  if (!CONFIG.apiKey) {
    // Borne pas encore installée (ni clé ni jeton) : chat sans IA.
    return chatHorsLigne((req.body || {}).messages).then(local => local
      ? res.json(local) : res.status(503).json({ error: 'Sommelier momentanément indisponible.' }), erreur500(res));
  }
  SOMMELIER.repondreSommelier(req.body || {}, envSommelier()).then(repondre(res), erreur500(res));
});
app.post('/couleurs-conseillees', (req, res) => {
  res.json(SOMMELIER.couleursConseillees(req.body || {}, { catalogue: WINES_CATALOG }));
});
app.get('/profils-vins', (req, res) => {
  res.json(SOMMELIER.profilsVins({ catalogue: WINES_CATALOG }));
});
app.post('/selection-accord', rateLimit(30), (req, res) => {
  if (CONNEXION) {
    const corps = Object.assign({}, req.body || {});
    delete corps.featuredIds; // la mise en avant vient du serveur central
    return relayer('/selection-accord', corps).then(r => r
      ? res.status(r.status).json(r.corps)
      : SOMMELIER.selectionAccord(req.body || {}, envSommelier()).then(repondre(res)), erreur500(res));
  }
  SOMMELIER.selectionAccord(req.body || {}, envSommelier()).then(repondre(res), erreur500(res));
});

// ── Mesures des pilotes : satisfaction et usage (novembre 2026) ──────────────
// Tout est ANONYME : aucune donnée sur le client, aucun texte saisi.
// • Satisfaction : « Ce conseil vous aide-t-il ? » { utile, mode, occasion,
//   budget, vins, session }.
// • Usage : une session (numéro tiré au hasard par l'écran pour un passage
//   devant la borne) et ses événements : début, écrans, étapes du parcours,
//   vins proposés, fiches ouvertes, fin.
// La borne ajoute à chaque envoi un identifiant tiré au hasard (uid : un envoi
// répété n'est compté qu'une fois) et l'heure de réception.
// • Connectée : file d'attente sur le disque (cache-central/), envoyée tout de
//   suite au serveur central, sinon à la prochaine synchronisation réussie (chaque
//   minute). Une réinstallation depuis l'écran de dépannage vide ces files
//   avec la copie du catalogue : rien ne part jamais vers un autre magasin.
// • Autonome : gardé dans data/ (aucun serveur où l'envoyer).
// Le contrôle complet des valeurs est fait par le serveur central.
const MODES_MESURE = ['guide', 'chat', 'surprise'];
const TYPES_USAGE = ['session', 'ecran', 'etape', 'resultats', 'fiche', 'fin', 'autres'];
const SESSION_VALIDE = /^[A-Za-z0-9_-]{8,40}$/;

function lireFichierListe(fichier) {
  try { const l = JSON.parse(fs.readFileSync(fichier, 'utf-8')); return Array.isArray(l) ? l : []; }
  catch (e) { return []; }
}
function ecrireFichierListe(fichier, liste) {
  fs.mkdirSync(path.dirname(fichier), { recursive: true });
  fs.writeFileSync(fichier + '.tmp', JSON.stringify(liste), 'utf-8');
  fs.renameSync(fichier + '.tmp', fichier);
}

// Une file : fichier local, route du serveur central, nom de la liste envoyée.
function fileDeMesures(o) {
  const enAttente = path.join(DOSSIER_CACHE, o.nom + '-en-attente.json');
  const autonome = dataFile(o.nom);
  let enCours = false;
  async function envoyer() {
    if (!CONNEXION || enCours) return;
    enCours = true;
    try {
      for (let tour = 0; tour < 20; tour++) {
        const lot = lireFichierListe(enAttente).slice(0, o.parEnvoi);
        if (!lot.length) return;
        let r;
        try { r = await appelCentral(o.chemin, { corps: { [o.cle]: lot } }); }
        catch (e) { return; } // injoignable : nouvel essai à la prochaine synchronisation
        if (r.status !== 200 && r.status !== 400) return; // serveur occupé ou en panne : on garde tout
        if (r.status === 400) console.warn('⚠️  ' + o.nom + ' : lot refusé par le serveur central (' + ((r.corps && r.corps.error) || 'HTTP 400') + '), abandonné.');
        // Envoyé (ou refusé définitivement) : retiré de la file, relue car une
        // nouvelle mesure a pu arriver pendant l'envoi.
        const envoyes = new Set(lot.map(x => x.uid));
        ecrireFichierListe(enAttente, lireFichierListe(enAttente).filter(x => !envoyes.has(x.uid)));
      }
    } catch (e) {
      console.warn('⚠️  ' + o.nom + ' : envoi impossible (' + e.message + ').');
    } finally {
      enCours = false;
    }
  }
  function ajouter(mesure) {
    const fichier = CONNEXION ? enAttente : autonome;
    const element = Object.assign({ uid: crypto.randomUUID(), le: new Date().toISOString() }, mesure);
    ecrireFichierListe(fichier, lireFichierListe(fichier).concat([element]).slice(-o.max));
    envoyer();
  }
  return { ajouter, envoyer };
}
const FILE_SATISFACTION = fileDeMesures({ nom: 'satisfaction', chemin: '/satisfaction', cle: 'reponses', parEnvoi: 50, max: 2000 });
const FILE_USAGE = fileDeMesures({ nom: 'usage', chemin: '/evenements', cle: 'evenements', parEnvoi: 100, max: 20000 });
function envoyerMesuresEnAttente() { FILE_SATISFACTION.envoyer(); FILE_USAGE.envoyer(); }

const texteCourt = (v, max) => typeof v === 'string' ? v.slice(0, max) : null;
const entier = v => Number.isInteger(v) && v >= 0 ? v : null;
const listeVins = v => Array.isArray(v) ? v.filter(id => Number.isInteger(id) && id > 0).slice(0, 3) : [];

function enregistrer(file, mesure, res) {
  try { file.ajouter(mesure); }
  catch (e) {
    console.error('❌ Mesure non enregistrée :', e.message);
    return res.status(500).json({ ok: false });
  }
  res.json({ ok: true });
}

app.post('/api/satisfaction', rateLimit(120, 'mesures'), (req, res) => {
  const b = req.body || {};
  const vins = listeVins(b.vins);
  if (typeof b.utile !== 'boolean' || !MODES_MESURE.includes(b.mode) || !vins.length) {
    return res.status(400).json({ ok: false, error: 'Réponse invalide.' });
  }
  enregistrer(FILE_SATISFACTION, {
    utile: b.utile, mode: b.mode, occasion: texteCourt(b.occasion, 20), budget: texteCourt(b.budget, 10), vins,
    session: typeof b.session === 'string' && SESSION_VALIDE.test(b.session) ? b.session : null,
  }, res);
});

app.post('/api/evenements', rateLimit(120, 'mesures'), (req, res) => {
  const b = req.body || {};
  if (!TYPES_USAGE.includes(b.type) || typeof b.session !== 'string' || !SESSION_VALIDE.test(b.session)) {
    return res.status(400).json({ ok: false, error: 'Événement invalide.' });
  }
  // Seuls les champs prévus pour ce type passent.
  const e = { session: b.session, type: b.type };
  if (b.type === 'ecran') e.ecran = texteCourt(b.ecran, 20);
  if (b.type === 'etape') e.etape = texteCourt(b.etape, 20);
  if (b.type === 'resultats') Object.assign(e, { mode: texteCourt(b.mode, 10), occasion: texteCourt(b.occasion, 20), budget: texteCourt(b.budget, 10), vins: listeVins(b.vins) });
  if (b.type === 'fiche') Object.assign(e, { mode: texteCourt(b.mode, 10), vin: entier(b.vin) });
  if (b.type === 'fin') Object.assign(e, { raison: texteCourt(b.raison, 15), duree_s: entier(b.duree_s) });
  if (b.type === 'autres') Object.assign(e, { issue: texteCourt(b.issue, 10), serie: entier(b.serie) });   // « Voir 3 autres vins »
  enregistrer(FILE_USAGE, e, res);
});

// sommelier.js est arrivé avec la mise à jour d'octobre 2026. Une borne encore
// équipée de l'ancien check-update.js reçoit le nouveau serveur.js sans lui :
// on relance alors la mise à jour (le nouveau check-update.js, déjà téléchargé,
// connaît sommelier.js) avant d'abandonner.
function chargerSommelier() {
  try { return require('./sommelier.js'); }
  catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND' || e.message.indexOf('sommelier.js') < 0) throw e;
    console.warn('⚠️  sommelier.js absent : récupération par check-update.js...');
    try {
      require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'check-update.js')], { stdio: 'inherit' });
    } catch (e2) { console.error('❌ Mise à jour impossible :', e2.message); }
    return require('./sommelier.js');
  }
}

// ── Démarrage ─────────────────────────────────────────────────────────────────
const startedAt = Date.now();
const server = app.listen(PORT, () => {
  loadCatalog();
  console.log('\n🍷  WineSelect — Serveur');
  console.log('──────────────────────────────────');
  console.log('   http://localhost:' + PORT);
  if (CONNEXION) {
    console.log('   Mode     : connecté à ' + CONNEXION.serveur);
  } else {
    console.log('   Mode     : autonome' + (CONFIG.apiKey ? '' : ' (sans IA : borne pas encore installée)'));
    console.log('   Modèle   : ' + CONFIG.model);
    if (CONFIG.apiKey) console.log('   Clé API  : ' + CONFIG.apiKey.substring(0, 8) + '...  ✅');
  }
  console.log('   PID      : ' + process.pid);
  console.log('   Démarré  : ' + new Date().toLocaleString('fr-FR'));
  console.log('──────────────────────────────────\n');
  // Essai d'une nouvelle version (mise à jour de nuit) : ni synchronisation ni mise à jour.
  if (CONNEXION && !ESSAI_MAJ) demarrerSynchro();
});

// Synchronisation avec le serveur central : tout de suite, puis chaque minute.
let minuterieSynchro = null;
function demarrerSynchro() {
  synchroniser();
  if (!minuterieSynchro) minuterieSynchro = setInterval(() => { if (CONNEXION) synchroniser(); }, SYNCHRO_MS);
  minuterieSynchro.unref();
}

// ── Mise à jour de nuit (26 nov. 2026) ──────────────────────────────────────
// Personne en magasin pour redémarrer la tablette : chaque nuit vers 4 h, la borne
// lance check-update.js. Si des fichiers changent, la nouvelle version est d'abord
// essayée à côté (écran compilé par Babel, serveur lancé sur un autre port, sans
// synchronisation). Réussi : la borne s'arrête, INSTALLER.bat la relance (5 s) et
// l'écran se recharge seul entre deux clients. Raté : retour aux fichiers d'avant,
// sans redémarrer. Jamais sur un poste de développement (dossier .git), ni en
// mode autonome, ni pendant un essai. Résultat : cache-central/maj-nuit.json et
// écran de dépannage.
const ESSAI_MAJ = process.env.WINESELECT_ESSAI_MAJ === '1';
const HEURE_MAJ_NUIT = parseInt(process.env.WINESELECT_HEURE_MAJ || '4', 10);
const FICHIER_MAJ_NUIT = path.join(DOSSIER_CACHE, 'maj-nuit.json');
const DOSSIER_AVANT_MAJ = path.join(DOSSIER_CACHE, 'avant-maj');
const ETAT_MAJ = (() => { try { return JSON.parse(fs.readFileSync(FICHIER_MAJ_NUIT, 'utf-8')); } catch (e) { return {}; } })();

// Fichiers que check-update.js peut remplacer (lus dans sa liste FILES).
function fichiersMisAJour() {
  const texte = fs.readFileSync(path.join(__dirname, 'check-update.js'), 'utf-8');
  const noms = new Set();
  for (const m of texte.matchAll(/\b(?:name|cible):\s*'([^']+)'/g)) {
    if (!m[1].includes('..') && !path.isAbsolute(m[1])) noms.add(m[1]);
  }
  return [...noms];
}
function empreinteFichier(f) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, f))).digest('hex'); } catch (e) { return null; }
}
function lancer(commande, args, options, delaiMs) {
  return new Promise((ok, ko) => {
    require('child_process').execFile(commande, args, Object.assign({ cwd: __dirname, timeout: delaiMs, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, options),
      (err, sortie, erreurs) => err ? ko(new Error(String(erreurs || '').trim().split('\n')[0] || err.message.split('\n')[0])) : ok(sortie));
  });
}

// Renvoie null si la nouvelle version marche, sinon la raison.
async function essayerNouvelleVersion() {
  // 1. L'écran : le JSX doit se compiler (sinon « Script error » et écran blanc).
  try {
    const html = fs.readFileSync(path.join(__dirname, 'WineSelect.html'), 'utf-8');
    const blocs = [...html.matchAll(/<script type="text\/babel">([\s\S]*?)<\/script>/g)].map(m => m[1]);
    if (!blocs.length) return 'écran : aucun script trouvé';
    // Compilation dans un processus à part (Babel pèse lourd) ; code passé par
    // l'environnement, car la ligne de commande Windows abîme guillemets et barres obliques inverses.
    const code = 'const B = require(process.env.WS_BABEL); const h = require("fs").readFileSync(process.env.WS_ECRAN, "utf-8");' +
      'try { for (const bloc of h.split("<script type=\\"text/babel\\">").slice(1)) B.transform(bloc.split("</script>")[0], { presets: ["react"] }); }' +
      ' catch (e) { console.error(String(e.message).split(String.fromCharCode(10))[0]); process.exit(1); }';
    await lancer(process.execPath, ['-e', 'eval(process.env.WS_CODE)'], {
      env: Object.assign({}, process.env, { WS_CODE: code, WS_BABEL: path.join(__dirname, 'vendor', 'babel.min.js'), WS_ECRAN: path.join(__dirname, 'WineSelect.html') }),
    }, 120000);
  } catch (e) { return 'écran : ' + e.message; }
  // 2. Le serveur : il doit démarrer et servir l'écran.
  const port = 3190 + Math.floor(Math.random() * 9);
  const essai = require('child_process').spawn(process.execPath, ['serveur.js'], {
    cwd: __dirname, stdio: 'ignore', windowsHide: true,
    env: Object.assign({}, process.env, { PORT_BORNE: String(port), WINESELECT_ESSAI_MAJ: '1' }),
  });
  try {
    const fin = Date.now() + 60000;
    while (Date.now() < fin) {
      if (essai.exitCode !== null) return 'serveur : arrêté au démarrage (code ' + essai.exitCode + ')';
      try {
        const v = await fetch('http://localhost:' + port + '/version', { signal: AbortSignal.timeout(3000) });
        const ecran = await fetch('http://localhost:' + port + '/', { signal: AbortSignal.timeout(5000) });
        if (v.status === 200 && ecran.status === 200 && (await ecran.text()).includes('text/babel')) return null;
      } catch (e) { /* pas encore démarré */ }
      await new Promise(r => setTimeout(r, 1000));
    }
    return 'serveur : pas de réponse en 60 s';
  } finally { try { essai.kill(); } catch (e) {} }
}

let majEnCours = false;
async function majDeNuit() {
  if (majEnCours) return;
  majEnCours = true;
  const etat = { jour: new Date().toLocaleDateString('fr-CA'), le: new Date().toISOString() };
  const avant = {};
  const restaurer = changes => {
    for (const f of changes) {
      const p = path.join(__dirname, f);
      if (avant[f] === null || avant[f] === undefined) { try { fs.unlinkSync(p); } catch (e) {} }
      else fs.copyFileSync(path.join(DOSSIER_AVANT_MAJ, f), p);
    }
  };
  const changesDepuis = () => [...new Set([...Object.keys(avant), ...fichiersMisAJour()])].filter(f => empreinteFichier(f) !== (avant[f] === undefined ? null : avant[f]));
  try {
    // Sans la boucle de relance d'INSTALLER.bat (bornes d'avant octobre 2026), s'arrêter
    // laisserait l'écran sans serveur : on ne touche à rien.
    let demarrage = '';
    try { demarrage = fs.readFileSync(path.join(__dirname, 'INSTALLER.bat'), 'utf-8'); } catch (e) {}
    if (!demarrage.includes(':boucleServeur')) { etat.resultat = 'impossible : INSTALLER.bat sans relance automatique'; return; }
    fs.rmSync(DOSSIER_AVANT_MAJ, { recursive: true, force: true });
    for (const f of fichiersMisAJour()) {
      avant[f] = empreinteFichier(f);
      if (avant[f] === null) continue;
      fs.mkdirSync(path.dirname(path.join(DOSSIER_AVANT_MAJ, f)), { recursive: true });
      fs.copyFileSync(path.join(__dirname, f), path.join(DOSSIER_AVANT_MAJ, f));
    }
    try { await lancer(process.execPath, ['check-update.js'], {}, 5 * 60 * 1000); }
    catch (e) { throw new Error('check-update.js : ' + e.message); }
    const changes = changesDepuis();
    if (!changes.length) { etat.resultat = 'déjà à jour'; return; }
    etat.fichiers = changes;
    console.log('🌙 Mise à jour de nuit : ' + changes.join(', ') + ' — essai de la nouvelle version...');
    const echec = await essayerNouvelleVersion();
    if (echec) {
      restaurer(changes);
      etat.resultat = 'annulée, version précédente gardée';
      etat.erreur = echec;
      console.warn('⚠️  Mise à jour de nuit annulée (' + echec + ') : version précédente remise.');
      return;
    }
    etat.resultat = 'installée';
    console.log('🌙 Nouvelle version installée : redémarrage de la borne.');
    setTimeout(() => process.exit(0), 1000); // INSTALLER.bat relance le serveur
  } catch (e) {
    etat.resultat = 'erreur, version précédente gardée';
    etat.erreur = e.message;
    try { restaurer(changesDepuis()); } catch (e2) { etat.erreur += ' ; retour impossible : ' + e2.message; }
    console.warn('⚠️  Mise à jour de nuit : ' + e.message);
  } finally {
    Object.keys(ETAT_MAJ).forEach(k => delete ETAT_MAJ[k]);
    Object.assign(ETAT_MAJ, etat);
    try { ecrireCache(FICHIER_MAJ_NUIT, etat); } catch (e) {}
    majEnCours = false;
  }
}
if (!ESSAI_MAJ && !fs.existsSync(path.join(__dirname, '.git'))) {
  setInterval(() => {
    if (CONNEXION && new Date().getHours() === HEURE_MAJ_NUIT && ETAT_MAJ.jour !== new Date().toLocaleDateString('fr-CA')) majDeNuit();
  }, (parseFloat(process.env.WINESELECT_MAJ_INTERVALLE_S) || 300) * 1000).unref();
}

// ── Surveillance de la borne (3 déc. 2026) ──────────────────────────────────
// Deux tablettes ont gardé l'écran affiché (repli local) pendant des jours sans
// plus jamais joindre le serveur central, sans que personne ne le voie.
// 1. surveillance-borne.js, lancé ici en arrière-plan (un seul à la fois) :
//    relance ce serveur s'il ne répond plus (bloqué ou arrêté).
// 2. Ici même : en mode connecté, si aucune synchronisation n'a réussi depuis
//    RELANCE_SANS_SYNCHRO_MIN, le serveur s'arrête et INSTALLER.bat le relance
//    à neuf (connexions réseau comprises). Seulement borne inactive depuis 3 min,
//    au plus une fois toutes les 2 h (une vraie coupure d'Internet ne la fait
//    pas redémarrer en boucle).
// Jamais sur un poste de développement (dossier .git), ni pendant un essai de
// mise à jour, ni sans la boucle de relance d'INSTALLER.bat.
const RELANCE_SANS_SYNCHRO_MIN = 30;
const RELANCE_ESPACEMENT_MS = 2 * 3600 * 1000;
const FICHIER_RELANCE = path.join(DOSSIER_CACHE, 'relance-synchro.json');
function boucleDeRelance() {
  try { return fs.readFileSync(path.join(__dirname, 'INSTALLER.bat'), 'utf-8').includes(':boucleServeur'); } catch (e) { return false; }
}
if (!ESSAI_MAJ && !fs.existsSync(path.join(__dirname, '.git')) && PORT === 3000 && process.platform === 'win32' &&
    process.env.WINESELECT_SANS_SURVEILLANCE !== '1' && boucleDeRelance()) {
  if (fs.existsSync(path.join(__dirname, 'surveillance-borne.js'))) {
    try {
      require('child_process').spawn(process.execPath, [path.join(__dirname, 'surveillance-borne.js')], {
        cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: true,
      }).unref();
    } catch (e) { console.warn('⚠️  Surveillance de la borne non lancée : ' + e.message); }
  }
  setInterval(() => {
    if (!CONNEXION || majEnCours) return;
    const depuis = Date.parse(ETAT_CENTRAL.derniereSynchro || '') || startedAt;
    if (Date.now() - depuis < RELANCE_SANS_SYNCHRO_MIN * 60 * 1000) return;
    if (Date.now() - derniereActiviteEcran < 3 * 60 * 1000) return;
    let derniere = 0;
    try { derniere = JSON.parse(fs.readFileSync(FICHIER_RELANCE, 'utf-8')).le || 0; } catch (e) {}
    if (Date.now() - derniere < RELANCE_ESPACEMENT_MS) return;
    try { ecrireCache(FICHIER_RELANCE, { le: Date.now(), erreur: ETAT_CENTRAL.derniereErreur }); } catch (e) {}
    console.warn('🔄 Aucune synchronisation depuis ' + RELANCE_SANS_SYNCHRO_MIN + ' min (' + (ETAT_CENTRAL.derniereErreur || 'raison inconnue') + ') : redémarrage du serveur de la borne.');
    setTimeout(() => process.exit(0), 500); // INSTALLER.bat relance le serveur
  }, 60 * 1000).unref();
}

// ═══════════════════════════════════════════════════════════════════════════
//  ÉCRAN DE DÉPANNAGE (appui long sur le logo de l'écran, puis le code)
//  Pour l'installateur ou le technicien, jamais pour les clients :
//  état de la connexion et du catalogue, synchronisation, test du sommelier,
//  installation de la borne (adresse du serveur + jeton).
//  Code : en mode connecté, le code commun défini dans l'espace super admin
//  (vérifié ici grâce à son empreinte, même sans Internet) ; en mode autonome
//  (démo, borne pas encore installée), le PIN de la borne.
//  5 essais, puis blocage d'une minute. Session de dépannage : jeton X-Admin-Token.
// ═══════════════════════════════════════════════════════════════════════════
// Seul le vrai serveur WineSelect peut être choisi à l'installation (localhost
// pour les tests) : un code deviné ne permet pas de détourner la borne.
const SERVEURS_AUTORISES = ['https://gestion.wineselect-france.fr'];
const serveurAutorise = s => SERVEURS_AUTORISES.includes(s) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(s);

function verifierCodeDepannage(code) {
  const saisi = String(code || '');
  if (!CONNEXION) return saisi === ADMIN_PIN;
  let d = null;
  try { d = JSON.parse(fs.readFileSync(FICHIER_CACHE_CONFIG, 'utf-8')).depannage; } catch (e) { /* jamais synchronisée */ }
  if (!d || !d.sel || !d.empreinte) return null; // aucun code commun défini
  try {
    const calcule = crypto.scryptSync(saisi, d.sel, 32, { N: d.N, r: d.r, p: d.p });
    return crypto.timingSafeEqual(calcule, Buffer.from(d.empreinte, 'hex'));
  } catch (e) {
    return false;
  }
}

function etatBorne() {
  let codeDefini = !CONNEXION;
  try { codeDefini = codeDefini || !!JSON.parse(fs.readFileSync(FICHIER_CACHE_CONFIG, 'utf-8')).depannage; } catch (e) {}
  return {
    mode: CONNEXION ? 'connecte' : 'autonome',
    versionBorne: VERSION_BORNE,
    serveur: CONNEXION ? CONNEXION.serveur : null,
    jeton: CONNEXION ? CONNEXION.jeton.slice(0, 4) + '…' + CONNEXION.jeton.slice(-4) : null,
    magasin: ETAT_CENTRAL.magasin,
    catalogue: { vins: WINES_CATALOG.length, version: CONNEXION ? ETAT_CENTRAL.versionCatalogue : null },
    synchro: CONNEXION ? { joignable: ETAT_CENTRAL.joignable, derniere: ETAT_CENTRAL.derniereSynchro, erreur: ETAT_CENTRAL.derniereErreur } : null,
    photos: bilanPhotos(),
    majNuit: ETAT_MAJ,
    sommelier: CONNEXION ? 'serveur central' : (CONFIG.apiKey ? 'IA sur la borne' : 'sans IA'),
    codeDepannageDefini: codeDefini,
  };
}

app.post('/api/depannage/ouvrir', (req, res) => {
  const ip = 'depannage:' + (req.ip || req.socket.remoteAddress || '');
  const now = Date.now();
  const entry = pinAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  if (entry.lockedUntil > now) {
    return res.status(429).json({ ok: false, error: 'Trop d\'essais. Réessayez dans ' + Math.ceil((entry.lockedUntil - now) / 1000) + ' s.' });
  }
  const verdict = verifierCodeDepannage((req.body || {}).code);
  if (verdict === null) {
    return res.status(403).json({ ok: false, error: 'Aucun code de dépannage n\'est défini pour les bornes : réglez-le dans l\'espace super admin, puis synchronisez la borne.' });
  }
  if (!verdict) {
    entry.count += 1;
    if (entry.count >= PIN_MAX_ATTEMPTS) { entry.lockedUntil = now + PIN_LOCKOUT_MS; entry.count = 0; }
    pinAttempts.set(ip, entry);
    return res.status(401).json({ ok: false, error: 'Code incorrect.' });
  }
  pinAttempts.delete(ip);
  console.log('🔧 Écran de dépannage ouvert.');
  res.json({ ok: true, token: issueAdminToken(), etat: etatBorne() });
});

app.get('/api/depannage/etat', requireAdminToken, (req, res) => res.json(etatBorne()));

app.post('/api/depannage/synchroniser', requireAdminToken, async (req, res) => {
  if (!CONNEXION) return res.status(400).json({ error: 'Borne en mode autonome : rien à synchroniser.' });
  await synchroniser();
  res.json(etatBorne());
});

// Test du sommelier : une sélection guidée type, par le même chemin qu'un client.
app.post('/api/depannage/tester', requireAdminToken, async (req, res) => {
  const demande = { occasion: 'repas', pairing: 'viande', budget: '15-25' };
  const debut = Date.now();
  try {
    let source = CONNEXION ? 'serveur central (IA)' : (CONFIG.apiKey ? 'IA sur la borne' : 'borne, sans IA');
    let reponse = CONNEXION ? await relayer('/selection-accord', demande) : null;
    let corps = reponse ? reponse.corps : null;
    if (!corps) {
      if (CONNEXION) source = 'borne, sans IA (serveur central injoignable)';
      corps = (await SOMMELIER.selectionAccord(demande, envSommelier())).body;
    }
    const vins = ((corps && corps.ids) || []).map(id => WINES_CATALOG.find(w => w.id === id)).filter(Boolean)
      .map(w => (w.libelle || w.name) + ' — ' + String(w.price).replace('.', ',') + ' €'); // espace insécable : le € ne passe jamais seul à la ligne
    res.json({ ok: vins.length === 3, source, duree: Date.now() - debut, demande: 'Repas, viande, 15 à 25 €', vins });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Installation (ou changement de jeton) : vérifiée auprès du serveur avant d'être enregistrée.
app.post('/api/depannage/installer', requireAdminToken, async (req, res) => {
  const serveur = String((req.body || {}).serveur || '').trim().replace(/\/+$/, '');
  const jeton = String((req.body || {}).jeton || '').trim();
  if (!serveurAutorise(serveur)) return res.status(400).json({ error: 'Adresse non reconnue. Adresse attendue : ' + SERVEURS_AUTORISES[0] });
  if (!/^wsb_[\w-]{20,}$/.test(jeton)) return res.status(400).json({ error: 'Jeton invalide : il commence par « wsb_ » (copiez-le depuis l\'espace super admin).' });
  if (typeof fetch !== 'function') return res.status(400).json({ error: 'Node.js est trop ancien sur cette borne (version 18 ou plus récente requise).' });
  let test;
  try {
    test = await fetch(serveur + '/api/borne/config', { headers: { Authorization: 'Bearer ' + jeton, 'X-WineSelect-Version': VERSION_BORNE }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    return res.status(502).json({ error: 'Serveur injoignable (' + e.message + '). Vérifiez la connexion Internet de la borne.' });
  }
  if (test.status === 401) return res.status(400).json({ error: 'Jeton refusé par le serveur (inconnu ou révoqué).' });
  if (test.status === 403) return res.status(400).json({ error: 'Le magasin de cette borne est suspendu.' });
  if (test.status !== 200) return res.status(502).json({ error: 'Réponse inattendue du serveur (HTTP ' + test.status + ').' });

  const ecrire = (fichier, contenu) => { fs.writeFileSync(fichier + '.tmp', contenu, 'utf-8'); fs.renameSync(fichier + '.tmp', fichier); };
  fs.mkdirSync(DOSSIER_BORNE, { recursive: true });
  ecrire(FICHIER_CONFIG_BORNE, JSON.stringify({ serveur }, null, 2) + '\n');
  ecrire(FICHIER_JETON_BORNE, jeton + '\n');
  // Nouvelle installation : l'ancienne copie (peut-être d'un autre magasin) ne sert plus.
  try { fs.rmSync(DOSSIER_CACHE, { recursive: true, force: true }); } catch (e) {}
  CONNEXION = { serveur, jeton };
  ETAT_CENTRAL.versionCatalogue = null;
  ETAT_CENTRAL.magasin = null;
  ETAT_CENTRAL.joignable = null;
  console.log('🔧 Borne installée depuis l\'écran de dépannage : ' + serveur);
  demarrerSynchro();
  await attendreSynchro();
  res.json(etatBorne());
});
// Laisse le temps à la première synchronisation (au plus 20 s).
async function attendreSynchro() {
  const fin = Date.now() + 20000;
  while (Date.now() < fin && ETAT_CENTRAL.versionCatalogue === null && ETAT_CENTRAL.joignable !== false) {
    await new Promise(ok => setTimeout(ok, 200));
  }
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('\n❌ Le port ' + PORT + ' est déjà utilisé par un autre process.');
    console.error('   Un ancien serveur Wine Select (ou autre) tourne encore.');
    console.error('   → Ferme toutes les fenêtres "Wine Select Serveur" ouvertes,');
    console.error('     ou dans une invite de commandes : netstat -aon | findstr ":' + PORT + '"');
    console.error('     puis : taskkill /PID <numero> /F');
    console.error('   Ce serveur ne démarre PAS tant que le port est occupé.\n');
    process.exit(1);
  }
  throw err;
});

// Endpoint de vérification rapide : utile pour confirmer, après une mise à jour,
// que c'est bien LE NOUVEAU serveur qui répond (et pas un ancien process resté
// actif sur le port 3000). Ouvrir http://localhost:3000/version dans un navigateur.
app.get('/version', (req, res) => {
  res.json({
    pid: process.pid,
    demarre: new Date(startedAt).toLocaleString('fr-FR'),
    vinsEnCatalogue: WINES_CATALOG.length,
    modele: CONFIG.model,
    versionBorne: VERSION_BORNE,
    mode: CONNEXION ? 'connecte' : 'autonome',
    // Mode connecté : l'écran compare cette version à la sienne pour se recharger
    // entre deux clients quand le catalogue a changé.
    // Catalogue + code : après une mise à jour de nuit, l'écran se recharge aussi.
    versionCatalogue: CONNEXION ? versionEcran() : null,
    serveurCentral: CONNEXION ? {
      joignable: ETAT_CENTRAL.joignable, derniereSynchro: ETAT_CENTRAL.derniereSynchro,
      erreur: ETAT_CENTRAL.derniereErreur, magasin: ETAT_CENTRAL.magasin,
    } : null,
  });
});
