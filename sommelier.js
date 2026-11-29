'use strict';

// ═══════════════════════════════════════════════════════════════════════════
//  SOMMELIER.JS — la logique du sommelier, partagée par la borne et le serveur central
//
//  Extrait tel quel de serveur.js (octobre 2026) : détection du budget et de
//  l'accord, chat libre (/sommelier), sélection guidée (/selection-accord),
//  couleurs conseillées, profils des vins, appel à l'API Mistral.
//  Ce module ne connaît ni Express ni les fichiers du magasin : chaque fonction
//  reçoit un « env » = { catalogue, commercial, config } et renvoie sa réponse.
//    catalogue  : les vins du magasin (prix et stocks à jour)
//    commercial : { strategie } (départage seulement, jamais envoyé à Mistral)
//    config     : { apiKey, model } pour Mistral
// ═══════════════════════════════════════════════════════════════════════════

const https = require('https');

// Moteur d'accords par profils (accords.js + profils-reference.js). S'il
// manque, le sommelier fonctionne comme avant, avec le tri par catégorie.
let ACCORDS = null;
try { ACCORDS = require('./accords.js'); }
catch (e) { console.warn('⚠️  accords.js absent : tri par catégorie uniquement (' + e.message + ')'); }

const COMMERCIAL_NEUTRE = { strategie: 'neutre' };

// ── Identité des vins (libellé) ─────────────────────────────────────────────
// Même règle que libelleVin() dans WineSelect.html — les deux doivent rester
// identiques pour que le sommelier écrive les noms affichés à l'écran.
function libelleVin(w) {
  if (!w) return '';
  if (!w.domaine && !w.cuvee) return w.millesime ? w.name + ' ' + w.millesime : w.name;
  let s = w.domaine && w.cuvee ? w.domaine + ' — ' + w.cuvee : (w.cuvee || w.domaine);
  if (w.appellation && s.toLowerCase().indexOf(String(w.appellation).toLowerCase()) < 0) s += ', ' + w.appellation;
  if (w.millesime) s += ' ' + w.millesime;
  return s;
}
// Ajoute le libellé à chaque vin (catalogue tel que le sommelier le reçoit).
const avecLibelles = vins => vins.map(w => Object.assign({}, w, { libelle: libelleVin(w) }));

// Imite la réponse d'Express pour le moteur d'accords, qui répond par res.json().
function reponseCapturee() {
  const r = { code: 200, corps: undefined, headersSent: false };
  r.status = c => { r.code = c; return r; };
  r.json = o => { r.corps = o; r.headersSent = true; return r; };
  return r;
}

// ── Conversion des nombres écrits en toutes lettres ───────────────────────────
// La dictée vocale (micro de la borne) transcrit parfois les nombres en toutes
// lettres ("vingt-cinq euros") plutôt qu'en chiffres. Les regex de detectBudget
// ne matchent que des chiffres : sans cette normalisation, un budget dicté à la
// voix n'est jamais détecté et le sommelier perd toute contrainte de prix.
const FR_UNITS = {zero:0,un:1,une:1,deux:2,trois:3,quatre:4,cinq:5,six:6,sept:7,huit:8,neuf:9,
  dix:10,onze:11,douze:12,treize:13,quatorze:14,quinze:15,seize:16};
const FR_TENS  = {vingt:20,trente:30,quarante:40,cinquante:50,soixante:60,septante:70,octante:80,nonante:90};
const FR_NUM_WORDS = Object.keys(FR_UNITS).concat(Object.keys(FR_TENS), ['cent','cents','mille']);
// Le mot de liaison "et" n'est PAS inclus dans le motif général : "entre trente
// et cinquante" ne doit jamais fusionner en un seul nombre. Les seuls composés
// avec "et" en français sont vingt-et-un, trente-et-un, ... et soixante-et-onze :
// on les fusionne au préalable avec un tiret avant d'appliquer le motif général.
const FR_NUM_RE = new RegExp('\\b(?:' + FR_NUM_WORDS.join('|') + ')(?:[\\s-]+(?:' + FR_NUM_WORDS.join('|') + '))*\\b', 'gi');

function frenchWordsToNumber(phrase) {
  const words = phrase.toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(w => w && w !== 'et');
  let result = 0, group = 0;
  for (const w of words) {
    if (w in FR_UNITS) {
      group += FR_UNITS[w];
    } else if (w in FR_TENS) {
      if (w === 'vingt' && group >= 2 && group <= 9) group = group * 20;
      else group += FR_TENS[w];
    } else if (w === 'cent' || w === 'cents') {
      group = (group === 0 ? 1 : group) * 100;
      result += group; group = 0;
    } else if (w === 'mille') {
      group = (group === 0 ? 1 : group) * 1000;
      result += group; group = 0;
    }
  }
  return result + group;
}

function normalizeFrenchNumbers(text) {
  const merged = text.replace(/\b(vingt|trente|quarante|cinquante|soixante)\s+et\s+(un|une|onze)\b/gi, '$1-$2');
  return merged.replace(FR_NUM_RE, (match) => {
    const num = frenchWordsToNumber(match);
    return isNaN(num) ? match : String(num);
  });
}

// ── Détection du budget ───────────────────────────────────────────────────────
// Règles : on ne sort JAMAIS du budget du client (confiance envers le sommelier).
//  • max = maximum annoncé, avec une tolérance de 5 % au plus (plafond() ci-dessous)...
//  • ...et aucune tolérance si le client verrouille son budget ("100€ grand maximum",
//    "pas plus de 80€", "ne pas dépasser 50€", "moins de 60€") → plafond STRICT.
//  • min = minimum annoncé ("entre 30 et 50€" → 30€), ou 70 % du max si le client
//    n'a donné qu'un plafond ("moins de 20€", "20€") ; "autour de 20€" → 80 %.
//  • paliers = prix visés pour les 3 vins, tous DANS la fourchette.
// Seule exception : "25€ et plus" (aucun plafond annoncé) → montée en gamme progressive.
const TOLERANCE_BUDGET = 1.05;
function plafondBudget(budget) {
  return budget.max * (budget.strict ? 1 : TOLERANCE_BUDGET);
}
const prixTexte = p => (Math.round(p * 100) / 100).toString().replace('.', ',') + '€';
// Consigne de budget injectée dans le prompt du sommelier (chat libre, avec ou sans
// moteur d'accords) : les 3 paliers et le prix maximum absolu.
function consigneBudget(budget) {
  const t = budget.paliers;
  return '\nBUDGET DU CLIENT : ' + budget.label + '.' +
    '\nSTRUCTURE DE PRIX pour tes 3 propositions :' +
    '\n  🥇 premier vin, la belle affaire : environ ' + Math.round(t[0]) + '€ ou moins' +
    '\n  ⭐ deuxième vin, au cœur du budget : environ ' + Math.round(t[1]) + '€' +
    '\n  ✨ troisième vin, le haut de la fourchette : environ ' + Math.round(t[2]) + '€' +
    '\nLes prix doivent monter du 🥇 au ✨.' +
    (budget.openFloor
      ? ' Aucun vin en dessous de ' + Math.round(budget.min) + '€.'
      : '\nPRIX MAXIMUM ABSOLU : ' + prixTexte(plafondBudget(budget)) + '. Ne le dépasse JAMAIS, même de 1€, sous aucun prétexte : le client doit pouvoir faire confiance à ton conseil.');
}
function detectBudget(messages) {
  // On analyse chaque message client du PLUS RÉCENT au plus ancien :
  // si le client change de budget en cours de conversation, c'est le dernier qui compte.
  const userMsgs = messages.filter(m => m.role === 'user').map(m => m.content);
  for (let i = userMsgs.length - 1; i >= 0; i--) {
    const normalized = normalizeFrenchNumbers(userMsgs[i]).toLowerCase();
    const found = parseBudget(normalized);
    if (found) return found;
  }
  return null;
}

function parseBudget(txt) {
  // Budget verrouillé ? (mot-clé avant OU après le montant)
  const strictRe = /grand\s+max(?:imum)?|pas\s+plus|ne\s+pas\s+d[ée]passer|sans\s+d[ée]passer|tout\s+au\s+plus|au\s+max(?:imum)?\b|plafond|moins\s+de|\d+\s*(?:€|euros?)?\s*(?:max\b|maxi\b|maximum)|(?:max\b|maxi\b|maximum)\s*(?:de)?\s*\d+/;
  const strict = strictRe.test(txt);

  // min/max = fourchette RÉELLE du client ; ref = maximum annoncé ;
  // paliers = 3 prix visés, du quart de la fourchette jusqu'au maximum.
  const mk = (min, max, label, forceStrict) => {
    const s = strict || !!forceStrict;
    const span = max - min;
    return { min, max, ref: max, strict: s, label: label + (s ? ' (plafond strict)' : ''),
      paliers: [min + span * 0.25, min + span * 0.6, max] };
  };

  const range = txt.match(/entre\s*(\d+)\s*(?:et|à|-)\s*(\d+)/);
  if (range) {
    const a = parseInt(range[1]), b = parseInt(range[2]);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    return mk(lo, hi, lo + '-' + hi + '€');
  }

  // Plancher ouvert, sans plafond annoncé par le client : "25€ et plus",
  // "à partir de 25€", "au moins 25€", "minimum 25€". On calcule un plafond
  // raisonnable (montée en gamme progressive) plutôt que de laisser le sommelier
  // sans aucune limite haute.
  const floorOpen = txt.match(/(\d+)\s*(?:€|euros?)?\s*(?:et\s+plus|ou\s+plus|voire\s+plus)/)
                  || txt.match(/(?:à\s+partir\s+de|au\s+moins|minimum|min\.?)\s*(?:de)?\s*(\d+)/);
  if (floorOpen) {
    const p = parseInt(floorOpen[1]);
    const ref = Math.round(p * 1.6);
    return { min: p, max: p * 3, ref, strict: false, label: 'à partir de ' + p + '€', openFloor: true,
      paliers: [ref * 0.8, ref, ref * 1.2] };
  }

  const around = txt.match(/(?:autour|environ)\s*(?:de)?\s*(\d+)/);
  if (around) {
    const p = parseInt(around[1]);
    return mk(p * 0.8, p, 'autour de ' + p + '€');
  }
  const capped = txt.match(/(?:moins\s+de|pas\s+plus\s+de|ne\s+pas\s+d[ée]passer|sans\s+d[ée]passer|max(?:imum)?\s*(?:de)?)\s*(\d+)/)
              || txt.match(/(\d+)\s*(?:€|euros?)?\s*(?:grand\s+max(?:imum)?|max\b|maxi\b|maximum|tout\s+au\s+plus)/);
  if (capped) {
    const p = parseInt(capped[1]);
    return mk(p * 0.7, p, 'max ' + p + '€', true);
  }
  const exact = txt.match(/(\d+)\s*(?:€|euros?)/);
  if (exact) {
    const p = parseInt(exact[1]);
    return mk(p * 0.7, p, p + '€');
  }
  return null;
}

// ── Règles de style par accord ──────────────────────────────────────────────
// Utilisées à la fois par /sommelier (chat libre) et /selection-accord
// (questionnaire guidé) pour que les deux entrées appliquent le même
// raisonnement mets-vins.
const PAIRING_RULES = {
  'poisson':       'Blancs secs ou rosés très légers. Rouge seulement si le client le demande : alors des rouges légers à tanins souples (pinot noir, gamay), servis frais ; sur le poisson cru, prévenir honnêtement que c\'est un compromis.',
  'fruits de mer': 'Blancs vifs, rosés très secs, ou bulles. Rouge seulement si le client le demande : alors des rouges très légers et peu tanniques, servis bien frais, en prévenant honnêtement que c\'est un compromis.',
  'volaille':      'Blancs ronds ou rouges très légers (Gamay, Pinot Noir léger).',
  'viande':        'UNIQUEMENT rouges structurés. Pas de blanc.',
  'barbecue':      'Rouges fruités ou rosés charnus. Pas de blanc.',
  'fromage':       'Blanc ou rouge léger selon le fromage.',
  'dessert':       'Vins doux (Banyuls, Sauternes, Muscat) ou bulles demi-sec.',
  'apéritif':      'Bulles, blancs vifs, rosés légers — ou Champagne/Crémant pour une réception.',
  'méditerranéen': 'Rouges légers, rosés ou blancs du sud.',
  'asiatique':     'Blancs aromatiques (Gewurztraminer, Viognier, Riesling).',
  'charcuterie':   'Rouges fruités ou rosés généreux.',
};

// ── Détection de l'accord ─────────────────────────────────────────────────────
function detectPairing(messages) {
  const txt = messages.filter(m => m.role === 'user').map(m => m.content).join(' ').toLowerCase();

  const map = [
    { p: 'poisson',        r: /poisson|saumon|cabillaud|sole|truite|bar |daurade|thon|rouget|sardine|maquereau|anchois|merlu|lieu|brandade|skrei|morue/ },
    { p: 'fruits de mer',  r: /fruits de mer|huître|crevette|homard|langouste|moule|crustacé|coquille|langoustine|poulpe|calmar|seiche|tourteau|bouillabaisse|bourride|plateau de mer|soupe de poisson|bisque|bulot|palourde/ },
    { p: 'volaille',       r: /poulet|volaille|canard|pintade|dinde|chapon|caille|faisan|pigeon|magret|confit|blanquette de volaille|fricassée|suprême/ },
    { p: 'viande',         r: /viande|bœuf|agneau|veau|entrecôte|côte de bœuf|steak|gigot|bifteck|filet mignon|rôti|côtelette|carré|daube|bourguignon|osso.?bucco|navarin|tajine|cassoulet|ragoût|gibier|sanglier|cerf|chevreuil|lièvre/ },
    { p: 'fromage',        r: /fromage|comté|brie|camembert|roquefort|chèvre|raclette|fondue|munster|époisses|reblochon|beaufort|emmental|gruyère|parmesan|plateau de fromage/ },
    { p: 'charcuterie',    r: /charcuterie|jambon|saucisson|pâté|terrine|rillette|coppa|chorizo|salami|mortadelle|andouille|boudin/ },
    { p: 'dessert',        r: /dessert|gâteau|tarte|chocolat|moelleux|tiramisu|fondant|crème brûlée|panna cotta|mousse|sorbet|glace|macaron|sucré/ },
    { p: 'apéritif',       r: /apéro|apéritif|mise en bouche|tapas|verrines|amuse.?bouche|avant le repas|canapé|grignotage|anniversaire|fête|mariage|célébration|réveillon|noël|nouvel an|baptême|communion|cadeau|événement/ },
    { p: 'barbecue',       r: /barbecue|barbec|bbq|grill|plancha|brochette|merguez|saucisse grillée|grillades|ribs|burgers?/ },
    { p: 'méditerranéen',  r: /méditerranéen|pizza|pasta|pâtes|risotto|ratatouille|niçoise|provençal|couscous|paella|moussaka|lasagnes?|tapenade/ },
    { p: 'asiatique',      r: /asiatique|sushi|japonais|thaï|curry|wok|chinois|coréen|vietnamien|indien|pad thaï|ramen|pho|gyoza|bibimbap/ },
  ];

  for (const { p, r } of map) {
    if (r.test(txt)) {
      console.log('🍽  Accord détecté:', p);
      return p;
    }
  }
  return null;
}

// ── Couleur et goût demandés dans le chat, quand aucun plat n'est évoqué ────────
// (« un rouge léger », « un blanc sec pour l'apéro », « un champagne à offrir »).
// Avant (17 nov. 2026), ces demandes n'avaient pas de candidats filtrés : l'IA piochait
// dans tout le catalogue, sans couleur ni goût garantis. Renvoie null si rien n'est demandé.
const COULEURS_CHAT = [
  { c: 'bulles', r: /champagnes?|cr[ée]mants?|prosecco|\bcava\b|mousseux|p[ée]tillants?|bulles|effervescents?/g },
  { c: 'rosé',   r: /\bros[ée]s?(?![a-z])/g },
  { c: 'blanc',  r: /\bblancs?(?![a-z])/g },
  { c: 'rouge',  r: /\brouges?(?![a-z])/g },
];
const GOUTS_CHAT = {
  rouge:  [['rouge_leger', /l[ée]ger|frais|gouleyant|digeste|fluide/], ['rouge_puissant', /puissant|cors[ée]|charpent[ée]|costaud|tannique|structur[ée]|de garde/], ['rouge_rond', /rond|souple|gourmand|fruit[ée]|soyeux/]],
  blanc:  [['blanc_moelleux', /moelleux|liquoreux|\bdoux|sucr[ée]/], ['blanc_beurre', /beurr[ée]|bois[ée]|\bgras|\brond/], ['blanc_aromatique', /aromatique|parfum[ée]|fruit[ée]|exotique/], ['blanc_vif', /\bsecs?\b|vif|min[ée]ral|frais|l[ée]ger/]],
  'rosé': [['rose_tendre', /\bdoux|tendre|sucr[ée]|demi.sec/], ['rose_vineux', /soutenu|caract[èe]re|vineux|cors[ée]/], ['rose_fruite', /fruit[ée]|gourmand/], ['rose_pale', /p[âa]le|l[ée]ger|frais|provence/]],
  bulles: [['bulles_douces', /\bdoux|douces?\b|demi.sec|sucr[ée]/], ['bulles_vineuses', /brioch[ée]|vineu|mill[ée]sim[ée]/], ['bulles_fruitees', /fruit[ée]|gourmand/], ['bulles_vives', /\bvifs?|vives?|l[ée]g[èe]re?s?|\bbrut|frais|fra[îi]che/]],
  aucune: [['doux', /moelleux|liquoreux|\bdoux|sucr[ée]/], ['leger_frais', /l[ée]ger|frais|fra[îi]che/], ['riche_intense', /puissant|cors[ée]|intense|charpent[ée]/], ['fruite_gourmand', /fruit[ée]|gourmand/]],
};
function detecterStyle(messages) {
  const textes = messages.filter(m => m.role === 'user').map(m => String(m.content || '').toLowerCase());
  if (!textes.length) return null;
  // Couleur : le dernier message qui en nomme une ; dans ce message, la dernière nommée
  // (« pas de rouge », « sans bulles », « plutôt qu'un blanc » : couleur refusée, ignorée)
  const nie = (txt, i) => /(pas\s+(de|du|d'|un|une)|sans|aucun|plut[ôo]t\s+qu'?(un|une|du)?|non)\s*(vin\s+)?$/.test(txt.slice(Math.max(0, i - 20), i));
  let couleur = null;
  for (let i = textes.length - 1; i >= 0 && !couleur; i--) {
    let pos = -1;
    COULEURS_CHAT.forEach(({ c, r }) => { for (const m of textes[i].matchAll(r)) if (m.index > pos && !nie(textes[i], m.index)) { pos = m.index; couleur = c; } });
  }
  // Appellation effervescente nommée (« un champagne ») : seuls les vins de cette appellation
  const appellation = (textes.slice(-2).join(' ').match(/champagne|cr[ée]mant|prosecco|\bcava\b/) || [null])[0];
  const recent = textes.slice(-2).join(' ');
  const g = (GOUTS_CHAT[couleur || 'aucune'] || []).find(([, r]) => r.test(recent));
  const tout = textes.join(' ');
  const occasion = /offrir|cadeau/.test(tout) ? 'offrir' : /ap[ée]ro|ap[ée]ritif/.test(tout) ? 'aperitif' : null;
  if (!couleur && !g && !occasion) return null;
  return { couleur, gout: g ? g[0] : 'inconnu', occasion, appellation: couleur === 'bulles' ? appellation : null };
}

// Vins proposables : on écarte ceux dont le stock est à 0 (ou négatif). Un vin
// sans stock renseigné reste proposable. Si le rayon en stock compte moins de
// 3 vins, on garde tout le catalogue : le sommelier propose toujours 3 vins.
function vinsEnStock(catalogue) {
  const tous = catalogue || [];
  const dispo = tous.filter(w => typeof w.stock !== 'number' || w.stock > 0);
  return dispo.length >= 3 ? dispo : tous;
}

// ── Format des bouteilles (règle du 9 nov. 2026) ────────────────────────────
// Sélection guidée et vin surprise : bouteilles de 75 cl uniquement. Chat : un autre
// format seulement si le client le demande explicitement (« demi-bouteille », « magnum »,
// « 37,5 cl »…). « Une petite bouteille » ou « une grande bouteille » ne comptent pas :
// en français courant, c'est un jugement sur le vin, pas un format.
const { contenanceCl, formatStandard, libelleFormat } = require('./profils-reference.js');
function formatDemande(messages) {
  const txt = (Array.isArray(messages) ? messages : [])
    .filter(m => m && m.role === 'user' && typeof m.content === 'string')
    .map(m => m.content).join(' \n ').toLowerCase().replace(/(\d),(\d)/g, '$1.$2');
  if (!txt) return null;
  const petit = /demi[- ]?bouteilles?|petits? formats?|fillettes?|piccolos?|mignonnettes?|(?<![\d.])(37\.5|50|25|20|18\.7|10)\s*cl\b|\bune demi\b(?![- ]?sec)/.test(txt);
  const grand = /magnums?|j[ée]roboams?|grands? formats?|(?<![\d.])1\.5\s*l\b|(?<![\d.])1\.5\s*litres?|\b(un|1)\s*litres?\b|(?<![\d.])1\s*l\b/.test(txt);
  if (!petit && !grand) return null;
  return { petit, grand, libelle: petit && grand ? 'un format autre que 75 cl' : petit ? 'un petit format (demi-bouteille ou moins)' : 'un grand format (magnum, litre)' };
}
const formatVoulu = (demande, w) => {
  const cl = contenanceCl(w);
  return (demande.petit && cl < 60) || (demande.grand && cl > 76);   // le clavelin (62 cl) n'est pas un petit format
};
// Vins proposables : en stock, en 75 cl ; avec une demande de format, ceux de ce format
// (complétés par des 75 cl s'il y en a moins de 3, pour toujours proposer 3 vins).
function vinsProposables(catalogue, demande) {
  const stock = sansDoublons(vinsEnStock(catalogue));
  const standard = stock.filter(formatStandard);
  const base = standard.length >= 3 ? standard : stock;
  if (!demande) return base;
  const voulus = stock.filter(w => formatVoulu(demande, w));
  return voulus.length >= 3 ? voulus : voulus.concat(base.filter(w => !voulus.includes(w)));
}
// Doublons (29 nov. 2026, Super U) : un même vin peut exister sous deux codes-barres
// (deux millésimes, bouteille avec ou sans étui). Même couleur, même contenance et même
// nom affiché (millésime mis à part) = un seul vin proposable : celui qui a le plus de stock (à égalité, le
// premier du catalogue). Ainsi, le client ne voit jamais deux fois le même vin parmi ses trois.
// Le millésime n'entre pas dans la clé : deux millésimes d'une même référence sont un seul vin.
const cleDoublon = w => [w.type, contenanceCl(w), String(libelleVin(Object.assign({}, w, { millesime: null })) || w.id).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()].join('|');
function sansDoublons(vins) {
  const garde = new Map();
  for (const w of vins) {
    const k = cleDoublon(w), deja = garde.get(k);
    if (!deja || (Number(w.stock) || 0) > (Number(deja.stock) || 0)) garde.set(k, w);
  }
  const uniques = vins.filter(w => garde.get(cleDoublon(w)) === w);
  return uniques.length >= 3 ? uniques : vins;
}
// Sélection guidée : le seul format demandable est celui du chat hors connexion
// (serveur.js, chatHorsLigne), qui la réutilise. L'écran n'en envoie jamais.
const formatDuCorps = f => f === 'petit' ? { petit: true, grand: false } : f === 'grand' ? { petit: false, grand: true } : null;

// Consigne de format ajoutée au prompt du chat
function consigneFormat(demande, vins) {
  if (!demande) {
    return '\nFORMAT : propose uniquement des bouteilles de 75 cl. Jamais de demi-bouteille, de petit format ni de magnum, ' +
      'sauf si le client le demande explicitement.';
  }
  const autres = vins.filter(w => formatVoulu(demande, w));
  return '\nFORMAT : le client demande ' + demande.libelle + '. Les vins de ce format portent la mention « format … » dans la liste' +
    (autres.length >= 3 ? ' : propose uniquement ceux-là.'
      : (autres.length ? ' ; il y en a peu au rayon : propose-les, complète avec des bouteilles de 75 cl et dis-le simplement.'
        : ' ; il n\'y en a aucun au rayon : dis-le simplement et propose des bouteilles de 75 cl.'));
}

// ── Chat libre avec le sommelier (route /sommelier) ──────────────────────────
// body = { messages, system, featuredIds } envoyé par l'écran.
// Renvoie { status, body } : c'est au serveur (borne ou central) de répondre.
async function repondreSommelier(body, env) {
  // env.callApi permet de remplacer l'appel à Mistral (ex. borne hors connexion : appel impossible → replis).
  const callApi = env.callApi || appelHttps;
  const { messages, system, featuredIds } = body;
  const demandeFormat = formatDemande(messages);
  const WINES_CATALOG = vinsProposables(env.catalogue, demandeFormat), CONFIG = env.config;
  if (demandeFormat) console.log('🍾 Format demandé :', demandeFormat.libelle);
  const featuredSet = new Set(Array.isArray(featuredIds) ? featuredIds : []);
  const featuredBonus = w => featuredSet.has(w.id) ? 3 : 0; // même logique de départage que /selection-accord
  const commercial = env.commercial || COMMERCIAL_NEUTRE;
  if (commercial.strategie !== 'neutre') console.log('🎯 Stratégie magasin :', commercial.strategie);

  const budget  = detectBudget(messages);
  // Moteur d'accords : l'IA décrit le plat, les vins sont notés selon leur profil.
  // null si aucun plat n'est évoqué ou si l'analyse échoue → ancien tri ci-dessous.
  const moteur = (ACCORDS && WINES_CATALOG.length)
    ? await ACCORDS.preparerSommelier({ messages, system, budget, featuredSet, catalogue: WINES_CATALOG, callApi, config: CONFIG,
        plafond: budget ? plafondBudget(budget) : null, consigneBudget, commercial }).catch(() => null)
    : null;
  const pairing = moteur ? null : detectPairing(messages);
  // Couleur / goût / occasion demandés sans plat (« un rouge léger », « un champagne à offrir »)
  const style = moteur || !ACCORDS ? null : detecterStyle(messages);
  if (style) console.log('🎨 Style demandé :', [style.couleur, style.gout, style.occasion].filter(Boolean).join(', '));

  if (budget)  console.log('💰 Budget:', budget.label, '→', Math.round(budget.min) + '€ –', Math.round(budget.max) + '€');
  if (pairing) console.log('🍽  Accord:', pairing);

  // Injecter les contraintes + liste des vins disponibles directement dans le prompt
  let finalSystem = system;
  let tierWines = null, available = [];

  if (moteur) {
    finalSystem = moteur.finalSystem; tierWines = moteur.tierWines; available = moteur.available;
  } else if ((budget || pairing || style) && WINES_CATALOG.length) {
    const pairingOk = w => !pairing || (w.pairings && w.pairings.includes(pairing));
    // Couleur demandée : seuls les vins de cette couleur (s'il y en a au moins 3) ;
    // goût demandé : note de style du moteur d'accords, les vins hors style sont écartés.
    const notesStyle = new Map();
    let CATALOGUE = WINES_CATALOG;
    if (style) {
      const memeCouleur = style.couleur ? WINES_CATALOG.filter(w => w.type === style.couleur) : WINES_CATALOG;
      if (memeCouleur.length >= 3) CATALOGUE = memeCouleur;
      if (style.appellation) {
        const nomme = new RegExp(style.appellation.replace(/[ée]/g, '[ée]'), 'i');
        const memeAppellation = CATALOGUE.filter(w => nomme.test((w.appellation || '') + ' ' + (w.name || '')));
        if (memeAppellation.length >= 3) CATALOGUE = memeAppellation;
      }
      CATALOGUE.forEach(w => notesStyle.set(w.id, ACCORDS.noterStyle(w, style.gout, style.occasion).score));
      const dansLeStyle = CATALOGUE.filter(w => notesStyle.get(w.id) > -99);
      if (dansLeStyle.length >= 3) CATALOGUE = dansLeStyle;
    }
    const noteStyle = w => notesStyle.has(w.id) ? notesStyle.get(w.id) : 0;

    // ── Escalier de prix sur 3 paliers, tous DANS la fourchette du client ──
    //   (budget.paliers, calculés par parseBudget) : on ne dépasse jamais le plafond.
    let tiers = null;
    if (budget) {
      const ref = budget.ref || budget.max;
      tiers = budget.paliers;
      const ceiling = plafondBudget(budget);

      // Constitution du vivier, avec replis progressifs si le rayon est pauvre
      // sur ce budget+accord : 1) bande normale  2) plancher abaissé  3) sans accord
      // (on n'élargit que vers le BAS : le plafond ne bouge jamais)
      const inBand = (w, lo) => w.price >= lo && w.price <= ceiling;
      let pool = CATALOGUE.filter(w => pairingOk(w) && inBand(w, budget.min * 0.95));
      if (pool.length < 6) pool = CATALOGUE.filter(w => pairingOk(w) && inBand(w, ref * 0.55));
      if (pool.length < 3) pool = CATALOGUE.filter(w => inBand(w, budget.min * 0.95));
      if (pool.length < 3) pool = CATALOGUE.filter(w => inBand(w, ref * 0.55));

      // Découpage en 3 bandes de prix autour des paliers (pas d'épuisement entre paliers)
      const cut1 = (tiers[0] + tiers[1]) / 2;
      const cut2 = (tiers[1] + tiers[2]) / 2;
      const bands = [
        pool.filter(w => w.price <  cut1),
        pool.filter(w => w.price >= cut1 && w.price < cut2),
        pool.filter(w => w.price >= cut2),
      ];
      tierWines = tiers.map((target, i) => {
        let cands = bands[i];
        // bande vide → la bande voisine (jamais tout le vivier : ✨ ne doit pas coûter moins que ⭐)
        if (!cands.length) cands = i === 2 ? (bands[1].length ? bands[1] : bands[0]) : i === 0 ? (bands[1].length ? bands[1] : bands[2]) : pool;
        if (!cands.length) cands = pool;
        const bonusCom = ACCORDS ? ACCORDS.bonusStrategie(commercial, cands) : () => 0;
        if (style) {
          // Goût demandé : le style d'abord, la proximité du palier ensuite (comme le moteur d'accords)
          const val = w => noteStyle(w) + featuredBonus(w) + bonusCom(w) - Math.abs(w.price - target) / Math.max(1, target) * 20;
          return [...cands].sort((a, b) => val(b) - val(a)).slice(0, 5);
        }
        return [...cands].sort((a, b) => {
          const da = Math.abs(a.price - target), db = Math.abs(b.price - target);
          if (Math.abs(da - db) > 2) return da - db;
          return (featuredBonus(b) + bonusCom(b)) - (featuredBonus(a) + bonusCom(a));
        }).slice(0, 5);
      });
      available = tierWines.flat();
    } else {
      // Sans budget annoncé : on reste grand public (45 € maximum), autour du prix médian
      // de ces vins ; mise en avant magasin et stratégie départagent.
      const grandPublic = CATALOGUE.filter(w => pairingOk(w) && w.price <= 45);
      let vivier = grandPublic.length >= 3 ? grandPublic : CATALOGUE.filter(w => pairingOk(w));
      if (vivier.length < 3) vivier = CATALOGUE.filter(w => w.price <= 45);   // ex. « un rouge pour l'apéro » : peu de rouges notés apéritif
      if (vivier.length < 3) vivier = CATALOGUE;
      const prixTries = vivier.map(w => w.price).sort((a, b) => a - b);
      const median = prixTries[Math.floor(prixTries.length / 2)] || 15;
      const bonusCom = ACCORDS ? ACCORDS.bonusStrategie(commercial, vivier) : () => 0;
      const val = w => noteStyle(w) + featuredBonus(w) + bonusCom(w) - Math.abs(w.price - median) / Math.max(1, median) * 10;
      available = [...vivier].sort((a, b) => val(b) - val(a)).slice(0, 15);
    }

    let inject = '\n\n>>> CONTRAINTES OBLIGATOIRES <<<';

    if (budget) {
      inject += consigneBudget(budget);
    }

    // (règle apéritif ou dessert muette quand le client a choisi sa couleur : « un rouge pour l'apéro »)
    if (pairing && !(style && style.couleur && ['apéritif', 'dessert'].includes(pairing))) {
      inject += '\nACCORD : ' + (PAIRING_RULES[pairing] || 'adapte le vin au plat.');
    }
    if (style && style.couleur && CATALOGUE.every(w => w.type === style.couleur)) {
      inject += '\nCOULEUR : le client veut ' + { rouge: 'du rouge', blanc: 'du blanc', 'rosé': 'du rosé', bulles: 'des bulles' }[style.couleur] + ' : ne propose que des vins de cette couleur.';
    }
    if (style && style.gout !== 'inconnu' && ACCORDS.GOUTS[style.gout]) {
      inject += '\nGOÛT DEMANDÉ : ' + ACCORDS.GOUTS[style.gout] + '. Les candidats sont classés du plus proche au moins proche de ce goût : privilégie les premiers de chaque liste.';
    }

    if (available.length >= 3) {
      inject += '\nVINS DISPONIBLES — RÈGLE ABSOLUE : tes 3 propositions doivent EXCLUSIVEMENT provenir de ces listes.';
      inject += '\nIgnore tout autre vin du catalogue général, même s\'il te semble pertinent. Proposer un vin hors liste est une erreur grave.';
      const fmt = w => '\n  ID:' + w.id + ' | ' + (w.libelle || w.name) + ' | ' + w.type + ' | ' + w.price + '€ | ' + w.region +
        (formatStandard(w) ? '' : ' | format ' + libelleFormat(contenanceCl(w))) +
        (featuredSet.has(w.id) ? ' | [MIS EN AVANT PAR LE MAGASIN]' : '');
      if (tierWines) {
        inject += '\nCandidats pour le vin 🥇, la BELLE AFFAIRE (le meilleur rapport qualité-prix pour ce plat) :'; tierWines[0].forEach(w => inject += fmt(w));
        inject += '\nCandidats pour le vin ⭐, au CŒUR du budget :';  tierWines[1].forEach(w => inject += fmt(w));
        inject += '\nCandidats pour le vin ✨, dans le HAUT de la fourchette (sans la dépasser) :';  tierWines[2].forEach(w => inject += fmt(w));
      } else {
        available.forEach(w => inject += fmt(w));
      }
      if (featuredSet.size) {
        inject += '\nCertains vins sont marqués [MIS EN AVANT PAR LE MAGASIN] : en cas d\'ÉGALITÉ de pertinence entre ' +
          'plusieurs candidats pour un même palier, privilégie ceux-là. Mais ne choisis JAMAIS un vin uniquement parce ' +
          'qu\'il est marqué s\'il correspond moins bien au plat ou au budget qu\'une alternative non marquée.';
      }
      if (ACCORDS) inject += ACCORDS.consigneOrdre(commercial);
    }

    inject += '\n>>> FIN DES CONTRAINTES <<<';
    finalSystem = system + inject;
  }
  finalSystem += consigneFormat(demandeFormat, WINES_CATALOG);

  try {
    const payload = JSON.stringify({
      model    : CONFIG.model,
      max_tokens: 1200,
      messages : [{ role: 'system', content: finalSystem }, ...messages],
    });

    const raw = await callApi({
      hostname: 'api.mistral.ai',
      path    : '/v1/chat/completions',
      headers : {
        'Content-Type'  : 'application/json',
        'Authorization' : 'Bearer ' + CONFIG.apiKey,
        'Content-Length': Buffer.byteLength(payload),
      },
      payload,
    });

    const data = JSON.parse(raw);

    if (data.error) {
      console.error('Erreur Mistral:', data.error.message);
      return { status: 500, body: { error: data.error.message } };
    }

    let text = data.choices[0].message.content;

    // ── Validation structurelle + retry correctif ──────────────────────────
    // Vérifie que les 3 vins choisis sont bien à prix croissant, dans le
    // budget, et parmi les candidats fournis. Si non conforme, on redemande
    // UNE fois à Mistral avec une instruction corrective explicite.
    const validate = (txt) => {
      const mm = txt.match(/\[WINES:([\d,\s]+)\]/);
      if (!mm || !WINES_CATALOG.length) return { ok: true, chosen: null };
      const chosen = mm[1].split(',')
        .map(id => WINES_CATALOG.find(w => w.id === parseInt(id.trim())))
        .filter(Boolean);
      if (chosen.length !== 3) return { ok: false, chosen, reason: 'nombre de vins ≠ 3' };

      const prices = chosen.map(w => w.price);
      const ascending = prices[1] >= prices[0] - 1 && prices[2] >= prices[1] - 1;
      if (!ascending) return { ok: false, chosen, reason: 'ordre de prix non croissant' };

      if (budget) {
        // Plafond : jamais dépassé. Plancher souple : le vivier peut descendre sous le
        // minimum quand le rayon est pauvre (jusqu'à 55 % du maximum annoncé).
        const hardMax = plafondBudget(budget) + 0.01;
        const hardMin = Math.min(budget.min - 3, (budget.ref || budget.max) * 0.55);
        const outOfRange = chosen.some(w => w.price < hardMin || w.price > hardMax);
        if (outOfRange) return { ok: false, chosen, reason: 'vin hors budget' };
      }

      if (available.length) {
        const allowedIds = new Set(available.map(w => w.id));
        const outsideCandidates = chosen.some(w => !allowedIds.has(w.id));
        if (outsideCandidates) return { ok: false, chosen, reason: 'vin hors liste de candidats' };
      }

      return { ok: true, chosen };
    };

    let check = validate(text);

    if (!check.ok) {
      console.warn('⚠️  Réponse du sommelier non conforme (' + check.reason + ') → retry correctif');

      let correction = '\n\n>>> CORRECTION OBLIGATOIRE <<<';
      correction += '\nTa réponse précédente était invalide (' + check.reason + ').';
      if (tierWines) {
        correction += '\nChoisis EXACTEMENT un ID dans chaque liste 🥇/⭐/✨ ci-dessus, dans cet ordre, prix strictement croissants.';
      } else if (available.length) {
        correction += '\nChoisis UNIQUEMENT parmi les IDs de la liste "VINS DISPONIBLES" ci-dessus, à prix croissants.';
      }
      correction += '\nRéponds à nouveau en respectant scrupuleusement cette contrainte.';

      try {
        const retryPayload = JSON.stringify({
          model     : CONFIG.model,
          max_tokens: 1200,
          messages  : [{ role: 'system', content: finalSystem + correction }, ...messages],
        });
        const raw2  = await callApi({
          hostname: 'api.mistral.ai',
          path    : '/v1/chat/completions',
          headers : {
            'Content-Type'  : 'application/json',
            'Authorization' : 'Bearer ' + CONFIG.apiKey,
            'Content-Length': Buffer.byteLength(retryPayload),
          },
          payload: retryPayload,
        });
        const data2 = JSON.parse(raw2);
        if (!data2.error) {
          const text2  = data2.choices[0].message.content;
          const check2 = validate(text2);
          // On garde la version corrigée même si elle n'est pas parfaite :
          // un retry conforme aux consignes vaut mieux qu'un premier jet fautif.
          text  = text2;
          check = check2;
          console.log(check.ok ? '✅ Correction réussie' : '⚠️  Correction toujours non conforme, on renvoie quand même');
        }
      } catch (e) {
        console.error('Erreur retry correctif:', e.message);
        // on garde la réponse d'origine si le retry échoue techniquement
      }
    }

    if (check.chosen) {
      console.log('✅ Sommelier propose:', check.chosen.map(w => w.name + ' (' + w.price + '€)').join(', '));
    }

    return { status: 200, body: { text } };

  } catch (e) {
    console.error('Erreur:', e.message);
    return { status: 500, body: { error: e.message } };
  }
}

// ── Route questionnaire guidé (3 questions) ───────────────────────────────────
// Applique le même raisonnement que le sommelier (chat libre) : le type/budget/
// accord choisis par le client servent de FILTRE DE SÉCURITÉ (jamais de
// contresens comme un rouge tannique avec un poisson cru), puis le sommelier
// choisit 3 vins DANS ce sous-ensemble en se basant sur les vraies données
// du vin (cépage, région, notes de dégustation) plutôt que sur un simple
// tri par prix — exactement le même travail que dans le chat.
// Tranches de l'écran depuis le 18 nov. 2026 : moins de 6 €, 6-10, 10-15, 15-25, 25 € et plus
// (rayons de supermarché : 60 % des vins du Super U sous 8 €, 5 vins seulement au-dessus de 50 €).
const BUDGET_BRACKETS = {
  '-6':    { min: 0,  max: 6   },
  '6-10':  { min: 6,  max: 10  },
  '10-15': { min: 10, max: 15  },
  '15-25': { min: 15, max: 25  },
  '25+':   { min: 25, max: Infinity },
  // Anciennes tranches (jusqu'au 18 nov. 2026), gardées pour les tablettes pas encore redémarrées
  '-8':    { min: 0,  max: 8   },
  '8-15':  { min: 8,  max: 15  },
  '25-50': { min: 25, max: 50  },
  '50+':   { min: 50, max: Infinity },
};

// Couleurs conseillées pour un plat de la liste (écran « Avez-vous une préférence ? »).
// Calcul local par le moteur d'accords, sans appel à l'API.
function couleursConseillees(body, env) {
  const WINES_CATALOG = vinsProposables(env.catalogue);   // 75 cl uniquement
  const bracket = BUDGET_BRACKETS[body.budget];
  if (!ACCORDS || !WINES_CATALOG.length || !bracket) return { couleurs: null };
  const plat = ACCORDS.platDepuisCategorie(body.pairing, body.detail);
  if (!plat) return { couleurs: null };
  try { return { couleurs: ACCORDS.couleursConseillees(WINES_CATALOG, plat, bracket) }; }
  catch (e) { console.warn('⚠️  Couleurs conseillées :', e.message); return { couleurs: null }; }
}

// Profils gustatifs du catalogue, chargés par l'écran au démarrage : ils servent au
// repli local de la sélection guidée si /selection-accord ne répond pas (sinon ce
// repli ignore le goût et propose, par exemple, un Pomerol pour un « rouge léger »).
function profilsVins(env) {
  try {
    const { profilerVin } = require('./profils-reference.js');
    const out = {};
    (env.catalogue || []).forEach(w => {
      const p = w.profil || profilerVin(w);
      out[w.id] = { corps: p.corps, tanins: p.tanins || 0, fraicheur: p.fraicheur, sucrosite: p.sucrosite || 0, boise: p.boise || 0 };
    });
    return out;
  } catch (e) { console.warn('⚠️  Profils des vins :', e.message); return {}; }
}

// Sélection guidée (route /selection-accord). Renvoie { status, body }.
async function selectionAccord(body, env) {
  const callApi = env.callApi || appelHttps;
  const proposables = vinsProposables(env.catalogue, formatDuCorps(body.format)), CONFIG = env.config;   // 75 cl, sauf chat hors connexion
  const { type, budget, pairing, detail, featuredIds } = body;
  const featuredSet = new Set(Array.isArray(featuredIds) ? featuredIds : []);

  if (!proposables.length) {
    return { status: 500, body: { error: 'catalogue non chargé' } };
  }
  // « 3 autres vins » : l'écran envoie les vins déjà montrés pour la même recherche.
  // Ils sont retirés du rayon ; tout le reste (budget, couleur, accord) s'applique à l'identique.
  const exclus = new Set((Array.isArray(body.exclureIds) ? body.exclureIds : [])
    .filter(id => typeof id === 'number' || typeof id === 'string').slice(0, 100));
  const WINES_CATALOG = exclus.size ? proposables.filter(w => !exclus.has(w.id)) : proposables;
  if (exclus.size && WINES_CATALOG.length < 3) return { status: 200, body: { ids: [], info: 'plusDAutres' } };
  // « fourchette » (facultative) : budget exact repéré dans une phrase du client
  // (chat de la borne hors connexion), à la place d'une tranche de la sélection guidée.
  const f = body.fourchette;
  const fourchetteValide = f && typeof f.min === 'number' && typeof f.max === 'number' && f.min >= 0 && f.max > f.min && f.max <= 100000;
  const bracket = fourchetteValide ? { min: f.min, max: f.max } : BUDGET_BRACKETS[budget];
  if (!bracket) {
    return { status: 400, body: { error: 'budget invalide' } };
  }

  // Nouveau parcours « Je cherche un vin pour… » : l'écran envoie une occasion.
  // Sans occasion (ancienne version de l'écran), on garde l'ancien fonctionnement ci-dessous.
  if (ACCORDS && body.occasion) {
    // Le moteur répond par res.json() : on lui passe une réponse « capturée ».
    const res = reponseCapturee();
    try {
      await ACCORDS.selectionGuidee(body, bracket, featuredSet, res, { catalogue: WINES_CATALOG, callApi, config: CONFIG, commercial: env.commercial || COMMERCIAL_NEUTRE });
    } catch (e) {
      console.error('Erreur moteur parcours guidé:', e.message);
      if (!res.headersSent) res.status(500).json({ error: 'parcours guidé indisponible' });
    }
    if (res.corps === undefined) return { status: 500, body: { error: 'parcours guidé indisponible' } };
    return { status: res.code, body: res.corps };
  }

  // ── Constitution du vivier, avec replis progressifs (même logique que
  //    le repli côté client) : 1) type+budget+accord  2) type+budget
  //    3) type seul — pour ne jamais renvoyer un panier vide.
  const matchBudget = w => w.price >= bracket.min && (bracket.max === Infinity || w.price <= bracket.max);
  const matchType    = w => !type || w.type === type;
  const matchPairing = w => !pairing || (w.pairings || []).includes(pairing);

  let pool = WINES_CATALOG.filter(w => matchType(w) && matchBudget(w) && matchPairing(w));
  let poolLabel = 'type + budget + accord';
  if (pool.length < 3) { pool = WINES_CATALOG.filter(w => matchType(w) && matchBudget(w)); poolLabel = 'type + budget'; }
  if (pool.length < 3) { pool = WINES_CATALOG.filter(w => matchType(w)); poolLabel = 'type seul'; }
  if (!pool.length) pool = WINES_CATALOG;

  // Pour la tranche "50€ et plus" (sans plafond), on limite le vivier envoyé
  // au sommelier à des prix raisonnables (jusqu'à 110€) pour ne pas partir sur
  // des cuvées d'exception dès le premier questionnaire.
  const closedBracket = bracket.max !== Infinity;
  const basePool = closedBracket ? pool : pool.filter(w => w.price <= 110);

  // ── Biais "tranche haute" ────────────────────────────────────────────────
  // Le client choisit une tranche fermée (ex. 15-25€) mais s'attend à des
  // propositions qui tirent vers le HAUT de cette tranche plutôt que
  // réparties uniformément — même logique que /sommelier (chat libre) où
  // le budget de référence est le max annoncé. On pondère donc la note par
  // la proximité au point de référence (75% de la tranche), sans jamais
  // exclure les vins moins chers : l'IA choisit ensuite selon l'accord.
  const ref = closedBracket ? bracket.min + (bracket.max - bracket.min) * 0.75 : null;
  const span = closedBracket ? Math.max(1, bracket.max - bracket.min) : 1;
  // Bonus "sélection magasin" : même ordre de grandeur que le biais tranche
  // haute (max 15) — ça augmente les chances qu'un vin mis en avant fasse
  // partie du vivier envoyé au sommelier, mais ne dicte jamais SON choix parmi
  // ce vivier : le raisonnement accord/structure reste géré exclusivement
  // par le prompt ci-dessous, jamais par ce score.
  const FEATURED_BONUS = 8;
  const scored = basePool.map(w => {
    const proximityBonus = ref !== null ? Math.max(0, 1 - Math.abs(w.price - ref) / span) * 15 : 0;
    const featuredBonus = featuredSet.has(w.id) ? FEATURED_BONUS : 0;
    return { w, score: proximityBonus + featuredBonus };
  });

  const candidates = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 14)
    .map(s => s.w);

  // ── Repli sans IA : on choisit 3 vins à prix croissants dans le vivier,
  //    puis on leur assigne un rôle par heuristique simple (le moins cher
  //    des trois = valeur sûre).
  const fallbackWines = candidates.slice().sort((a, b) => a.price - b.price).slice(0, 3);
  const fallbackIds = fallbackWines.map(w => w.id);
  const fallbackRoles = (() => {
    if (fallbackWines.length < 3) return {};
    const roles = { [fallbackWines[0].id]: 'valeur_sure' };
    const rest = fallbackWines.slice(1);
    roles[rest[0].id] = 'coup_de_coeur';
    roles[rest[1].id] = 'decouverte';
    return roles;
  })();

  if (!candidates.length) {
    return { status: 200, body: { ids: fallbackIds, roles: fallbackRoles, reasons: {} } };
  }

  const fmt = w => '\n  ID:' + w.id + ' | ' + (w.libelle || w.name) + ' | ' + w.price + '€ | ' + w.region +
    ' | cépage: ' + w.grape + ' | dégustation: ' + w.tastingNotes +
    (featuredSet.has(w.id) ? ' | [MIS EN AVANT PAR LE MAGASIN]' : '');

  const system = 'Tu es le sommelier de la borne WineSelect (sans prénom), sommelier expert. Un client a choisi, via un questionnaire guidé : ' +
    'type de vin = ' + type + ', budget = ' + budget + '€, accord recherché = ' + (pairing || 'aucun en particulier') +
    (detail ? ', précision sur le plat = ' + detail : '') + '.\n' +
    (pairing ? 'RÈGLE D\'ACCORD : ' + (PAIRING_RULES[pairing] || 'adapte le vin au plat.') + '\n' : '') +
    (detail ? 'IMPORTANT : utilise la précision "' + detail + '" pour affiner ton choix (poids du plat, cuisson, intensité) — ne te contente pas de la catégorie générale.\n' : '') +
    'Voici les vins disponibles (filtre : ' + poolLabel + ') :' +
    candidates.map(fmt).join('') +
    '\n\nChoisis EXACTEMENT 3 vins parmi ces IDs, en te comportant comme un vrai sommelier : ' +
    'raisonne sur le poids et la structure du vin par rapport au plat, l\'acidité, les tanins face au gras, ' +
    'l\'intensité aromatique — pas seulement sur le prix. Les 3 vins doivent couvrir des profils ou prix différents ' +
    'pour offrir un vrai choix, avec des prix croissants du premier au troisième.\n' +
    (featuredSet.size ? 'Certains vins sont marqués [MIS EN AVANT PAR LE MAGASIN] : en cas d\'ÉGALITÉ de pertinence entre ' +
      'plusieurs vins pour un même rôle, privilégie ceux-là. Mais ne choisis JAMAIS un vin uniquement parce qu\'il est ' +
      'marqué s\'il correspond moins bien au plat, au budget ou au profil recherché qu\'une alternative non marquée — ' +
      'l\'accord et la qualité de la recommandation priment toujours sur ce marquage.\n' : '') +
    '\n' +
    'En plus du choix, attribue à CHAQUE vin un rôle parmi ces 3 (chacun utilisé UNE SEULE fois) :\n' +
    '  - "valeur_sure" : vin fiable, typique de son appellation/cépage, bon rapport qualité-prix — le choix sans surprise.\n' +
    '  - "coup_de_coeur" : le vin qui fait le meilleur accord avec le plat, ou le plus séduisant en intensité/équilibre.\n' +
    '  - "decouverte" : parmi les trois, celui qui change le plus des deux autres (autre cépage, autre région ou autre style) — ce rôle ne dit rien de la rareté du vin — indépendamment de son prix ' +
    '(une découverte n\'est PAS forcément la plus chère des trois).\n' +
    'Le rôle ne doit PAS être déduit du rang de prix : base-toi sur les caractéristiques réelles du vin (cépage, région, notes de dégustation).\n' +
    'Réponds UNIQUEMENT en JSON, sans aucun texte avant ou après, sous cette forme exacte :\n' +
    '{"ids":[id1,id2,id3],' +
    '"roles":{"id1":"valeur_sure|coup_de_coeur|decouverte","id2":"...","id3":"..."},' +
    '"reasons":{"id1":"raison courte en français, 12 mots max","id2":"...","id3":"..."}}\n' +
    'Chaque raison dit concrètement pourquoi ce vin convient (accord, arômes, fraîcheur, tanins, corps, cépage), jamais pourquoi il a son rôle. ' +
    'N\'emploie jamais « original », « atypique », « rare », « méconnu », « insolite » ni « surprenant ».';

  const askOnce = async (extra) => {
    const payload = JSON.stringify({
      model: CONFIG.model,
      max_tokens: 500,
      temperature: 0.4,
      messages: [{ role: 'system', content: system + (extra || '') }, { role: 'user', content: 'Choisis mes 3 vins.' }],
    });
    const raw = await callApi({
      hostname: 'api.mistral.ai',
      path: '/v1/chat/completions',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + CONFIG.apiKey,
        'Content-Length': Buffer.byteLength(payload),
      },
      payload,
    });
    const data = JSON.parse(raw);
    if (data.error || !data.choices || !data.choices.length) throw new Error((data.error && data.error.message) || data.message || 'réponse API inattendue');
    const text = data.choices[0].message.content.trim();
    const m = text.match(/\{[\s\S]*\}/);
    return JSON.parse(m ? m[0] : text);
  };

  const candidateIds = new Set(candidates.map(w => w.id));
  const VALID_ROLES = new Set(['valeur_sure', 'coup_de_coeur', 'decouverte']);
  const validate = (parsed) => {
    if (!parsed || !Array.isArray(parsed.ids) || parsed.ids.length !== 3) return false;
    if (!parsed.ids.every(id => candidateIds.has(id))) return false;
    if (!parsed.roles || typeof parsed.roles !== 'object') return false;
    const assignedRoles = parsed.ids.map(id => parsed.roles[id]);
    if (!assignedRoles.every(r => VALID_ROLES.has(r))) return false;
    if (new Set(assignedRoles).size !== 3) return false; // les 3 rôles doivent être distincts
    return true;
  };

  try {
    let parsed = await askOnce();
    if (!validate(parsed)) {
      console.warn('⚠️  /selection-accord réponse non conforme → retry correctif');
      parsed = await askOnce(
        '\n\n>>> CORRECTION : choisis STRICTEMENT 3 IDs parmi la liste fournie ci-dessus, prix croissants, ' +
        'et assigne les 3 rôles "valeur_sure"/"coup_de_coeur"/"decouverte" chacun une seule fois, dans le champ "roles". <<<'
      );
    }
    if (!validate(parsed)) {
      console.warn('⚠️  /selection-accord toujours non conforme → repli sur sélection automatique');
      return { status: 200, body: { ids: fallbackIds, roles: fallbackRoles, reasons: {} } };
    }
    console.log('✅ /selection-accord →', parsed.ids.map(id => id + ':' + parsed.roles[id]).join(', '));
    return { status: 200, body: { ids: parsed.ids, roles: parsed.roles, reasons: parsed.reasons || {} } };
  } catch (e) {
    console.error('Erreur /selection-accord:', e.message, '→ repli sur sélection automatique');
    return { status: 200, body: { ids: fallbackIds, roles: fallbackRoles, reasons: {} } };
  }
}

// ── Helper HTTPS ──────────────────────────────────────────────────────────────
// Rejette toute réponse non-2xx avec le message de Mistral : avant, une erreur
// (429, 401, 5xx…) arrivait sans champ "choices" et faisait planter
// data.choices[0] avec un message incompréhensible. Un 429 ou 5xx est retenté
// une fois après 1,5 s (pic de trafic ponctuel).
function appelHttps({ hostname, path, headers, payload }, tentative = 1) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path, method: 'POST', headers, timeout: 30000 }, apiRes => {
      let data = '';
      apiRes.setEncoding('utf-8'); // évite de casser un accent coupé entre deux paquets
      apiRes.on('data', c => data += c);
      apiRes.on('end', () => {
        const status = apiRes.statusCode;
        if (status >= 200 && status < 300) return resolve(data);

        let detail = '';
        try {
          const j = JSON.parse(data);
          detail = j.message || (j.error && j.error.message) || '';
          if (typeof detail !== 'string') detail = JSON.stringify(detail).slice(0, 200);
        } catch (e) { detail = data.slice(0, 200); }

        if ((status === 429 || status >= 500) && tentative < 2) {
          console.warn('⚠️  Mistral HTTP ' + status + ' → nouvel essai dans 1,5 s');
          return setTimeout(() => {
            appelHttps({ hostname, path, headers, payload }, tentative + 1).then(resolve, reject);
          }, 1500);
        }
        reject(new Error('Mistral HTTP ' + status + (detail ? ' — ' + detail : '')));
      });
    });
    req.on('timeout', () => req.destroy(new Error('Mistral : délai de 30 s dépassé')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

module.exports = {
  libelleVin,
  avecLibelles,
  vinsEnStock,
  vinsProposables,
  formatDemande,
  repondreSommelier,
  selectionAccord,
  couleursConseillees,
  profilsVins,
  callApi: appelHttps,
  detectBudget,
  parseBudget,
  plafondBudget,
  detectPairing,
  detecterStyle,
  BUDGET_BRACKETS,
};
