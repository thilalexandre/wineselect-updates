'use strict';

// ═══════════════════════════════════════════════════════════════════════════
//  ACCORDS.JS — moteur d'accords mets-vins du sommelier
//
//  1. analyserPlat()  : l'IA décrit ce que le plat DEMANDE (corps, gras,
//                       sauce, acidité, sucre, épices...). Elle ne choisit
//                       aucun vin à cette étape.
//  2. noterVin()      : chaque vin reçoit une note de compatibilité avec le
//                       plat, calculée avec les règles de SA couleur (on ne
//                       compare jamais un rouge et un blanc entre eux, on
//                       compare chacun au plat).
//  3. choisirDecouverte() : de temps en temps, et seulement si l'accord est
//                       vraiment bon, un vin d'une autre couleur que celle
//                       attendue est proposé comme découverte.
//
//  Les profils des vins viennent de profils-reference.js (champ "profil"
//  de wines-data.js, calculé à la volée s'il est absent).
// ═══════════════════════════════════════════════════════════════════════════

const { profilerVin, libelle, contenanceCl, formatStandard, libelleFormat } = require('./profils-reference.js');

const REGLAGES = {
  seuilCompatible: 65,     // note minimale pour être proposé
  seuilAcceptable: 55,     // en dessous, un vin ne sert jamais à compléter une liste trop courte
  decouverteProba: 0.5,    // « de temps en temps » : 1 fois sur 2 quand une découverte existe
  decouverteEcartMax: 10,  // la découverte doit être à moins de 10 points du meilleur vin
  decouverteNoteMin: 75,   // ... et avoir au moins 75
  prixMaxSansBudget: 45,   // sans budget annoncé, on reste grand public (sauf intention premium)
  rotation: 4,             // tirage au sort entre vins presque à égalité (sélection guidée), en points
};

const LISTES = {
  proteine: ['boeuf', 'agneau', 'porc', 'veau', 'volaille', 'canard', 'gibier', 'poisson', 'fruits de mer',
    'oeuf', 'fromage', 'charcuterie', 'vegetal', 'dessert', 'aucun'],
  cuisson: ['cru', 'vapeur', 'poche', 'grille', 'roti', 'poele', 'frit', 'mijote', 'gratine', 'aucune'],
  sauce: ['aucune', 'creme', 'beurre', 'vin rouge', 'vin blanc', 'tomate', 'sucre sale', 'curry coco',
    'pimentee', 'moutarde', 'champignons', 'fromage', 'agrumes', 'herbes', 'autre'],
  couleur: ['rouge', 'blanc', 'rosé', 'bulles'],
};

// ── 1. Analyse du plat ──────────────────────────────────────────────────────
const PROMPT_ANALYSE =
  'Tu es sommelier. On te donne la conversation d\'un client avec une borne de conseil en vin. ' +
  'Décris UNIQUEMENT le plat qu\'il veut accompagner (le dernier plat évoqué), sans proposer de vin. ' +
  'Raisonne sur la recette réelle : un hachis parmentier est un bœuf mijoté sous une purée beurrée gratinée, ' +
  'un poulet aux morilles est une volaille en sauce crème aux champignons, un poulet rôti une chair maigre au jus. ' +
  'Réponds UNIQUEMENT en JSON avec EXACTEMENT ces clés :\n' +
  '{\n' +
  '  "present": true si un plat, un aliment ou un moment de repas précis est évoqué, sinon false,\n' +
  '  "plat": "nom court du plat",\n' +
  '  "proteine": "' + LISTES.proteine.join('|') + '",\n' +
  '  "cuisson": "' + LISTES.cuisson.join('|') + '" (cuisson non précisée : la plus courante pour ce plat, ex. un pavé de saumon est poêlé ; "cru" seulement pour un plat vraiment cru ou fumé),\n' +
  '  "sauce": "' + LISTES.sauce.join('|') + '",\n' +
  '  "corps": 1 léger, 2 moyen, 3 riche et puissant,\n' +
  '  "gras": 0 à 3,\n' +
  '  "acidite": 0 à 3 (tomate, citron, vinaigrette, câpres...),\n' +
  '  "sucre": 0 aucun, 1 sucré-salé (teriyaki, canard à l\'orange, miel), 2 dessert peu sucré, 3 dessert très sucré,\n' +
  '  "epice": 0 à 3 (piquant : piment, poivre fort),\n' +
  '  "aromatique": 0 à 3 (épices parfumées, herbes, gingembre, citronnelle, curry doux),\n' +
  '  "iode": 0 à 3 (huîtres, coquillages, algues ; un poisson cuit, même de mer, vaut 0 ou 1),\n' +
  '  "sousbois": 0 à 3 (champignons, truffe, noix, fromages affinés),\n' +
  '  "intensite": 1 à 3 (intensité de goût globale),\n' +
  '  "affinite_moelleux": true si un vin moelleux peut classiquement l\'accompagner (foie gras, bleu, cuisine épicée ou sucrée-salée), sinon false,\n' +
  '  "region": "région viticole française d\'origine du plat s\'il en a une (Alsace, Bourgogne, Sud-Ouest, Provence...), sinon null",\n' +
  '  "couleur_demandee": "rouge|blanc|rosé|bulles" si le client impose une couleur, sinon null,\n' +
  '  "sucrosite_demandee": 0 sec, 1 demi-sec, 2 moelleux, 3 liquoreux si le client demande explicitement un style, sinon null,\n' +
  '  "resume": "une phrase : ce qui guide l\'accord (ex. plat mijoté riche et beurré, peu acide)"\n' +
  '}';

async function analyserPlat(messages, appelIA) {
  const derniers = messages.filter(m => m.role === 'user').slice(-3).map(m => m.content).join('\n');
  if (!derniers.trim()) return null;
  const cle = derniers.toLowerCase().trim();
  if (cacheAnalyse.has(cle)) return cacheAnalyse.get(cle);

  const texte = await appelIA([
    { role: 'system', content: PROMPT_ANALYSE },
    { role: 'user', content: derniers },
  ]);
  const m = String(texte || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let d;
  try { d = JSON.parse(m[0]); } catch (e) { return null; }
  d = nettoyer(d);
  if (cacheAnalyse.size > 300) cacheAnalyse.delete(cacheAnalyse.keys().next().value);
  cacheAnalyse.set(cle, d);
  return d;
}
const cacheAnalyse = new Map();

function nettoyer(d) {
  const n = (v, lo, hi, def) => { const x = parseInt(v, 10); return isNaN(x) ? def : Math.max(lo, Math.min(hi, x)); };
  const s = v => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const dans = (v, liste, def) => { const x = s(v); return liste.map(s).includes(x) ? x : def; };
  const couleur = d.couleur_demandee ? String(d.couleur_demandee).toLowerCase().replace('rose', 'rosé').replace('roséé', 'rosé') : null;
  // Poisson cuit : jamais « iodé » comme une huître (l'IA notait iode 2 un poisson grillé ou un
  // saumon, et le moteur traitait la demande de rouge comme sur du cru : test du 17 nov. 2026)
  const poissonCuit = dans(d.proteine, LISTES.proteine, 'aucun') === 'poisson' &&
    ['vapeur', 'poche', 'grille', 'roti', 'poele', 'frit', 'mijote', 'gratine'].includes(dans(d.cuisson, LISTES.cuisson, 'aucune'));
  if (poissonCuit) d = Object.assign({}, d, { iode: Math.min(1, parseInt(d.iode, 10) || 0) });
  return {
    present: d.present !== false,
    plat: String(d.plat || '').slice(0, 80),
    proteine: dans(d.proteine, LISTES.proteine, 'aucun'),
    cuisson: dans(d.cuisson, LISTES.cuisson, 'aucune'),
    sauce: dans(d.sauce, LISTES.sauce, 'aucune'),
    corps: n(d.corps, 1, 3, 2), gras: n(d.gras, 0, 3, 1), acidite: n(d.acidite, 0, 3, 0),
    sucre: n(d.sucre, 0, 3, 0), epice: n(d.epice, 0, 3, 0), aromatique: n(d.aromatique, 0, 3, 0),
    iode: n(d.iode, 0, 3, 0), sousbois: n(d.sousbois, 0, 3, 0), intensite: n(d.intensite, 1, 3, 2),
    affinite_moelleux: d.affinite_moelleux === true,
    // Bulles classiques avec ce plat : posé seulement par les profils écrits à la main
    // (menu de Noël), jamais par l'analyse IA d'un plat dicté.
    affinite_bulles: d.affinite_bulles === true,
    region: d.region ? String(d.region).slice(0, 40) : null,
    couleur_demandee: LISTES.couleur.includes(couleur) ? couleur : null,
    sucrosite_demandee: d.sucrosite_demandee == null ? null : n(d.sucrosite_demandee, 0, 3, null),
    resume: String(d.resume || '').slice(0, 200),
  };
}

// ── 2. Note de compatibilité ────────────────────────────────────────────────
// Base 40, puis bonus/malus (pas de plafond : ça départage les bons vins).
// Un interdit absolu renvoie -100.
function noterVin(wine, d) {
  const p = wine.profil || (wine.profil = profilerVin(wine));
  const t = wine.type;
  const plus = [], moins = [];
  let s = 40;
  const add = (v, raison) => { s += v; if (raison) (v >= 0 ? plus : moins).push(raison); };
  const veto = raison => ({ score: -100, plus: [], moins: [raison] });

  const mer = d.proteine === 'poisson' || d.proteine === 'fruits de mer';
  // Foie gras reconnu aussi par son nom : l'analyse du plat (IA) ne le classe pas toujours
  // en « canard, gras 3 », et les moelleux y perdaient 25 points (« trop sucré »).
  const foieGrasOuBleu = (d.affinite_moelleux && d.gras >= 3 && ['canard', 'fromage'].includes(d.proteine)) ||
    (/foie gras/i.test(d.plat || '') && d.proteine !== 'dessert');
  // Le foie gras n'est pas une viande rouge : pas de bonus tannique, pas de malus pour le blanc
  const viandeRouge = ['boeuf', 'agneau', 'gibier', 'canard'].includes(d.proteine) && !foieGrasOuBleu;
  const dessert = d.proteine === 'dessert' || d.sucre >= 2;
  const creme = ['creme', 'beurre', 'fromage', 'champignons'].includes(d.sauce);
  const tendre = ['mijote', 'gratine', 'poche'].includes(d.cuisson);
  // Fromage fondu (raclette, fondue, tartiflette) : riche, mais l'accord classique est un vin
  // léger et vif (Savoie, Beaujolais, pinot noir), jamais un rouge puissant ou tannique
  // (test au Super U le 17 nov. 2026 : Terrasses du Larzac et Saint-Émilion sur une raclette).
  const fromageFondu = /raclette|fondue|tartiflette|mont.d.or chaud|reblochonnade/i.test(d.plat || '') ||
    (d.proteine === 'fromage' && (d.sauce === 'fromage' || d.cuisson === 'gratine'));
  const rougeFondu = fromageFondu && t === 'rouge';
  const rougeLegerFondu = rougeFondu && p.tanins <= 1 && (p.corps === 1 || p.fraicheur === 3);
  // Plat très gras : un vin vif et plus léger « allège » (fondue + Apremont, choucroute + Riesling)
  // Pas sur le foie gras ou le bleu : l'accord classique y est la douceur, pas un blanc sec
  // vif (un Chablis passait devant le Sauternes au Monoprix, 18 nov. 2026).
  const allege = d.gras >= 3 && p.fraicheur === 3 && (t === 'blanc' || t === 'bulles') && !(foieGrasOuBleu && p.sucrosite === 0);

  // ─ Interdits absolus
  // Rouge sur le cru ou l'iodé : interdit, sauf si le client a explicitement demandé du rouge.
  // Dans ce cas seuls les rouges très légers et peu tanniques (gamay, poulsard, pinot léger)
  // restent possibles, notés comme un compromis (voir règles du rouge plus bas).
  const merCruIode = mer && (d.cuisson === 'cru' || d.iode >= 2);
  const rougeTresLeger = t === 'rouge' && p.tanins <= 1 && (p.corps === 1 || p.fraicheur === 3);
  if (t === 'rouge' && merCruIode && !(d.couleur_demandee === 'rouge' && rougeTresLeger)) return veto('rouge sur produit de la mer cru ou iodé');
  if (t === 'rouge' && mer && p.tanins >= 2) return veto('tanins et poisson donnent un goût métallique');
  if (dessert && d.sucre >= 2 && p.sucrosite === 0) return veto('vin sec sur un dessert sucré');
  if (d.sucrosite_demandee != null && Math.abs(p.sucrosite - d.sucrosite_demandee) >= 2) return veto('pas le style demandé par le client');

  // ─ Socle commun : corps, intensité, sucre
  // Rouge sur fromage fondu : on vise un rouge léger (corps 1), quelle que soit la richesse du plat
  const corpsVise = rougeFondu ? 1 : d.corps;
  const intensiteVisee = rougeFondu ? Math.min(d.intensite, 2) : d.intensite;
  const dc = Math.max(0, Math.abs(p.corps - corpsVise) - (allege ? 1 : 0));
  add([22, 8, -15][dc], ['corps à la hauteur du plat', 'corps proche du plat', 'corps décalé avec le plat'][dc]);
  // Un vin vif et sans bois porte sa concentration sans écraser un plat délicat
  // (Chablis 1er Cru sur une sole) : l'écart d'intensité compte un cran de moins.
  const vifSansBois = p.intensite > d.intensite && p.fraicheur === 3 && !p.boise;
  const di = Math.max(0, Math.abs(p.intensite - intensiteVisee) - (vifSansBois ? 1 : 0));
  add([8, 3, -6][di], di === 0 ? 'même intensité que le plat' : di === 2 ? 'intensité décalée' : null);

  if (d.sucrosite_demandee != null) {
    add(p.sucrosite === d.sucrosite_demandee ? 20 : 0, p.sucrosite === d.sucrosite_demandee ? 'le style demandé' : null);
  }
  if (dessert) {
    if (p.sucrosite >= d.sucre) add(20, 'au moins aussi doux que le dessert');
    else if (p.sucrosite === d.sucre - 1) add(8, 'douceur proche du dessert');
  } else if (foieGrasOuBleu) {
    if (p.sucrosite >= 2) add(t === 'blanc' ? 22 : 10, 'accord doux classique');
    else if (t === 'rouge') add(p.tanins >= 2 ? -18 : -8, p.tanins >= 2 ? 'tanins durcis par le gras et le sel' : null);
  } else if (d.sucre === 1) {
    add([0, 12, 6, -10][p.sucrosite], ['', 'sa douceur répond au sucré-salé', 'sa douceur répond au sucré-salé', 'trop liquoreux pour un plat salé'][p.sucrosite] || null);
  } else if (p.sucrosite >= 2 && d.sucrosite_demandee == null) {
    if (d.affinite_moelleux && p.sucrosite === 2) add(8, 'moelleux qui calme les épices');
    else add(-25, 'trop sucré pour ce plat');
  }

  // ─ Gras, acidité, épices : règles communes appliquées selon la structure
  if (d.gras >= 2 && p.fraicheur === 3) add(10, 'sa fraîcheur coupe le gras');
  if (d.gras >= 2 && p.fraicheur === 1 && p.sucrosite === 0) add(-8, 'manque de fraîcheur face au gras');
  if (d.acidite >= 2) add(p.fraicheur >= 2 ? (p.fraicheur === 3 ? 8 : 2) : -15,
    p.fraicheur === 3 ? 'acidité qui tient face au plat acide' : p.fraicheur === 1 ? 'trop mou face à l\'acidité du plat' : null);
  if (d.region && wine.region && String(wine.region).toLowerCase().includes(String(d.region).toLowerCase())) {
    add(18, 'accord de terroir (' + wine.region + ')');
  }
  // Accord classique du bouton choisi (voir CLASSIQUES) : un seul bonus par vin
  const texteVin = [wine.region, wine.appellation, wine.grape, wine.name].filter(Boolean).join(' ');
  const classique = (d.classiques || []).find(([couleur, motif]) => couleur === t && motif.test(texteVin));
  if (classique) add(10, classique[2]);
  if (allege) {
    add(15, 'vivacité qui allège un plat riche');
  }

  // ─ Règles propres à chaque couleur
  if (t === 'rouge') {
    if (merCruIode) {
      // Seulement quand le client a imposé le rouge (sinon interdit plus haut) : compromis,
      // noté sous le seuil acceptable pour que le moteur propose aussi une alternative.
      add(-25, null);
      plus.push('rouge très léger à servir bien frais (vers 12 °C), le compromis le plus sûr sur l\'iode');
    } else if (mer) {
      // Ici les tanins sont forcément souples (sinon interdit plus haut) : un rouge
      // léger servi frais passe sur des produits de la mer cuits.
      const leger = p.fraicheur === 3 || p.corps === 1;
      add(leger ? -5 : -20, leger ? null : 'rouge encore trop présent pour la mer');
      if (leger) plus.push('rouge léger à tanins souples, à servir frais (12-14 °C)');
      // Client qui veut du rouge sur un poisson cuit : on respecte son choix, un rouge léger
      // y est un vrai accord (pas un compromis). Avant, sur un poisson grillé, les rouges légers
      // restaient sous le seuil et le sommelier proposait 3 blancs (test du 17 nov. 2026).
      if (leger && d.couleur_demandee === 'rouge') add(15, null);
    }
    if (d.epice >= 2 && p.tanins >= 2) add(-20, 'tanins exacerbés par le piquant');
    if (d.epice >= 2 && p.boise === 2) add(-8, 'boisé qui chauffe avec les épices');
    if (viandeRouge && d.corps >= 2 && p.tanins >= 2) {
      // viande saisie : tanins fermes bienvenus ; viande mijotée/hachée : tanins présents, pas fermes
      const bonus = tendre ? (p.tanins === 2 ? 12 : 2) : (p.tanins === 3 ? 12 : 10);
      add(bonus, 'tanins qui accompagnent la viande');
    }
    if (tendre && viandeRouge && p.tanins === 1 && p.fruit >= 2) add(6, 'rouge souple et fruité pour un plat mijoté');
    if (d.gras >= 2 && p.tanins >= 2 && !mer) add(6, 'tanins qui nettoient le gras');
    if (d.sauce === 'vin rouge') add(15, 'sauce au vin rouge');
    if (creme && p.tanins === 3) add(-12, 'tanins fermes durs sur la crème');
    if (creme && p.tanins === 1) add(4, 'tanins souples compatibles avec la sauce');
    if (d.proteine === 'volaille' && p.tanins === 1) add(8, 'rouge souple sur volaille');
    // Veau (29/11/2026) : chair fine et peu grasse ; rouges souples ou à tanins fins et frais (pinot noir,
    // gamay, cabernet franc de Loire) ; les rouges tanniques ou puissants l'écrasent.
    if (d.proteine === 'veau') {
      if (p.tanins === 1) add(10, 'rouge souple qui respecte la finesse du veau');
      else if (p.tanins === 2 && p.fraicheur === 3) add(6, 'tanins fins et fraîcheur sur le veau');
      if (p.fraicheur === 3) add(6, 'fraîcheur qui allège la viande blanche');
      if (p.tanins === 3) add(-14, 'tanins trop fermes pour la chair délicate du veau');
      if (p.corps === 3) add(-6, 'rouge trop puissant pour le veau');
    }
    if (d.proteine === 'volaille' && ['roti', 'grille'].includes(d.cuisson) && p.tanins <= 2 && p.fruit === 1) add(6, 'tanins mesurés et fruit frais sur la volaille rôtie');
    if (['grille', 'roti'].includes(d.cuisson) && p.boise >= 1) add(4, 'élevage qui répond au rôti/grillé');
    if (['mijote', 'gratine'].includes(d.cuisson) && p.fruit >= 2) add(5, 'fruit mûr pour un plat mijoté');
    if (['cru', 'vapeur', 'poche'].includes(d.cuisson) && p.boise === 2) add(-10, 'boisé trop marqué pour une cuisson douce');
    if (d.proteine === 'fromage' && p.tanins === 3) add(-6, 'tanins fermes sur fromage');
    if (fromageFondu) {
      if (rougeLegerFondu) add(12, 'rouge léger et peu tannique, l\'accord classique du fromage fondu');
      if (p.tanins >= 2) add(-8, 'tanins qui durcissent au contact du fromage fondu');
    }
    if (d.sousbois >= 2 && p.corps >= 2 && p.fruit >= 2) add(6, 'répond au sous-bois');
    if (d.proteine === 'dessert' && p.sucrosite >= 2 && /chocolat|cafe|caramel/i.test(d.plat)) add(15, 'vin doux naturel et chocolat');
  }

  if (t === 'blanc') {
    if (mer) add(10, 'blanc sur produit de la mer');
    if (d.iode >= 2 && p.mineralite === 3) add(12, 'minéralité qui prolonge l\'iode');
    if (mer && p.mineralite >= 2 && p.boise === 0) add(4, null);
    if (mer && (d.cuisson === 'cru' || d.iode >= 2) && p.boise === 2) add(-15, 'boisé marqué qui écrase l\'iode');
    if (creme && p.texture >= 2) add(12, 'texture ronde pour la sauce');
    if (creme && p.boise >= 1) add(4, 'élevage qui accompagne la crème');
    if (d.gras >= 2 && p.texture === 1 && p.fraicheur === 3) add(3, null);
    if ((d.epice >= 1 || d.aromatique >= 2) && p.aromatique === 3) add(12, 'aromatique qui répond aux épices');
    if (d.intensite === 1 && p.aromatique === 3) add(-10, 'trop exubérant pour un plat délicat');
    if (p.oxydatif) add(d.sousbois >= 2 || d.proteine === 'fromage' || (d.proteine === 'volaille' && creme) ? 20 : -15,
      d.sousbois >= 2 || d.proteine === 'fromage' || creme ? 'accord classique du vin jaune' : 'style oxydatif trop typé ici');
    if (viandeRouge && d.corps >= 2) add(p.texture === 3 && p.corps === 3 ? -4 : -18, 'blanc face à une viande rouge');
    if (d.sauce === 'vin rouge') add(-15, 'sauce au vin rouge');
    if (d.proteine === 'volaille') add(6, 'blanc sur volaille');
    if (['volaille', 'veau', 'porc'].includes(d.proteine) && ['roti', 'grille', 'poele'].includes(d.cuisson) && p.texture >= 2) add(8, 'rondeur sur la chair rôtie');
    if (d.proteine === 'dessert' && /chocolat|cafe/i.test(d.plat)) add(-12, 'blanc liquoreux moins juste sur le chocolat');
    if (d.sousbois >= 2 && p.texture >= 2) add(5, 'rondeur sur le sous-bois');
    // Pâtes pressées cuites (comté, beaufort, gruyère) : un blanc sec qui a de la matière
    // vaut souvent mieux qu'un rouge ; le Jura et la Savoie en sont les accords régionaux.
    if (d.proteine === 'fromage' && d.corps === 3 && !d.affinite_moelleux && p.sucrosite === 0 && !p.oxydatif) {
      add(p.texture >= 2 || p.corps >= 2 ? 12 : 4, 'blanc sec sur fromage à pâte pressée');
      if (/jura|savoie/i.test(wine.region || '')) add(10, 'accord régional classique (comté, beaufort)');
    }
  }

  if (t === 'rosé') {
    if (p.style === 3 && d.corps >= 2) add(5, 'rosé vineux qui tient le plat');
    if (p.style === 1 && d.corps === 3) add(-12, 'rosé trop léger pour ce plat');
    if (!dessert && (d.cuisson === 'grille' || d.sauce === 'tomate')) add(6, 'rosé sur grillades / tomate');
    if (!dessert && (d.epice >= 1 || d.aromatique >= 2)) add(5, 'fruit qui accompagne les épices');
    if (creme) add(-10, 'rosé peu à l\'aise sur une sauce crème');
    if (d.proteine === 'fromage') add(-8, null);
    if (mer && d.cuisson === 'cru') add(-8, null);
    if (d.sauce === 'vin rouge' || (viandeRouge && d.corps === 3)) add(-10, null);
  }

  if (t === 'bulles') {
    const contexteBulles = d.cuisson === 'frit' || d.iode >= 2 || creme || dessert || d.proteine === 'aucun' || d.affinite_bulles;
    if (!contexteBulles) add(-8, null);
    if (d.affinite_bulles) add(12, 'bulles classiques avec ce plat');
    if (d.cuisson === 'frit') add(15, 'bulles et friture');
    if (d.iode >= 2 && p.dosage <= 1) add(10, 'bulles vives sur l\'iode');
    if (p.vinosite === 3 && d.corps >= 2) add(8, 'bulles vineuses qui tiennent le plat');
    if (creme && p.evolution === 2) add(5, 'notes briochées sur la crème');
    if (viandeRouge && d.corps === 3) add(-15, 'bulles trop légères pour ce plat');
    if (d.sauce === 'vin rouge' || ['mijote'].includes(d.cuisson) && d.corps === 3) add(-10, null);
    if (d.epice >= 2) add(-5, null);
  }

  return { score: Math.max(-99, Math.round(s)), plus, moins };
}

// ── 3. Découverte d'une autre couleur (occasionnelle) ───────────────────────
function choisirDecouverte(notes, d, aleatoire) {
  if (d.couleur_demandee) return null;                 // le client a choisi sa couleur : on la respecte
  const hasard = aleatoire != null ? aleatoire : Math.random();
  if (hasard > REGLAGES.decouverteProba) return null;  // seulement de temps en temps
  if (!notes.length) return null;
  const top = notes.slice(0, 5);
  const attendues = new Set(top.map(n => n.wine.type));
  const meilleur = notes[0].score;
  return notes.find(n => !attendues.has(n.wine.type) &&
    n.score >= REGLAGES.decouverteNoteMin &&
    n.score >= meilleur - REGLAGES.decouverteEcartMax) || null;
}

// ── Description courte d'un profil (pour le prompt du sommelier) ──────────────
const AXES_PROMPT = {
  rouge: ['corps', 'tanins', 'fraicheur', 'fruit', 'boise'],
  blanc: ['corps', 'texture', 'fraicheur', 'aromatique', 'mineralite', 'boise'],
  'rosé': ['corps', 'style', 'fraicheur', 'fruit'],
  bulles: ['dosage', 'vinosite', 'evolution'],
};
const NOMS = { corps: 'corps', tanins: 'tanins', fraicheur: 'fraîcheur', fruit: 'fruit', boise: 'boisé',
  texture: 'texture', aromatique: 'aromatique', mineralite: 'minéralité', style: 'style',
  dosage: 'dosage', vinosite: 'vinosité', evolution: 'évolution' };

function decrireProfil(wine) {
  const p = wine.profil || profilerVin(wine);
  const t = wine.type;
  const parts = (AXES_PROMPT[t] || []).map(ax => NOMS[ax] + ' ' + libelle(t, ax, p[ax]));
  if (t !== 'bulles' && p.sucrosite > 0) parts.push(libelle(t, 'sucrosite', p.sucrosite));
  else if (t === 'blanc') parts.push('sec');   // le sommelier distingue ainsi secs et moelleux
  if (t === 'blanc' && p.oxydatif) parts.push('style oxydatif');
  return parts.join(', ');
}

const JOLI = {
  cru: 'cru', vapeur: 'vapeur', poche: 'poché', grille: 'grillé', roti: 'rôti', poele: 'poêlé', frit: 'frit',
  mijote: 'mijoté', gratine: 'gratiné', creme: 'crème', beurre: 'beurre', 'vin rouge': 'au vin rouge',
  'vin blanc': 'au vin blanc', tomate: 'tomate', 'sucre sale': 'sucrée-salée', 'curry coco': 'curry coco',
  pimentee: 'pimentée', moutarde: 'moutarde', champignons: 'aux champignons', fromage: 'au fromage',
  agrumes: 'aux agrumes', herbes: 'aux herbes', autre: 'particulière',
};
function decrirePlat(d) {
  const bits = [d.plat];
  if (d.sauce && d.sauce !== 'aucune') bits.push('sauce ' + (JOLI[d.sauce] || d.sauce));
  if (d.cuisson && d.cuisson !== 'aucune') bits.push('cuisson ' + (JOLI[d.cuisson] || d.cuisson));
  bits.push('corps ' + ['', 'léger', 'moyen', 'riche'][d.corps]);
  if (d.gras >= 2) bits.push('gras');
  if (d.acidite >= 2) bits.push('acide');
  if (d.sucre === 1) bits.push('sucré-salé');
  if (d.sucre >= 2) bits.push('sucré');
  if (d.epice >= 2) bits.push('piquant');
  if (d.aromatique >= 2) bits.push('épices parfumées');
  if (d.iode >= 2) bits.push('iodé');
  if (d.sousbois >= 2) bits.push('notes de sous-bois');
  return bits.join(', ');
}

// ── 4. Candidats envoyés au sommelier ──────────────────────────────────────────
// Escalier de 3 prix, tous DANS la fourchette du client (budget.paliers, voir
// parseBudget dans serveur.js) ; les vins sont retenus et classés selon leur
// note d'accord avec le plat, jamais selon une étiquette.
const PREMIUM = /peu importe le prix|grande occasion|grand cru|prestige|meilleur vin|sans limite|exceptionnel/i;

// Vivier de candidats : jamais de vin mal accordé pour « compléter » une liste trop courte.
//   - au moins 6 vins compatibles (≥ seuilCompatible) → on garde ceux-là ;
//   - sinon les vins acceptables (≥ seuilAcceptable), s'il y en a au moins 3 ;
//   - sinon, faute de mieux, les 3 meilleurs (le sommelier dira que l'accord est imparfait).
// couleurGardee : couleur imposée par le client en situation de compromis ; ses vins
// (qui ont déjà passé les interdits) sont toujours gardés, en tête de liste.
function vivier(lst, couleurGardee) {
  const gardes = couleurGardee ? lst.filter(n => n.wine.type === couleurGardee).slice(0, 5) : [];
  const ok = lst.filter(n => n.score >= REGLAGES.seuilCompatible);
  let base;
  if (ok.length >= 6) base = ok;
  else {
    const acc = lst.filter(n => n.score >= REGLAGES.seuilAcceptable);
    // (hors vins gardés, sinon ils occupent ces 3 places et les alternatives disparaissent)
    base = acc.length >= 3 ? acc.slice(0, Math.max(ok.length, 12)) : lst.filter(n => !gardes.includes(n)).slice(0, 3);
  }
  return gardes.concat(base.filter(n => !gardes.includes(n)));
}
const ARTICLE = { rouge: 'du rouge', blanc: 'du blanc', 'rosé': 'du rosé', bulles: 'des bulles' };
const PLURIEL = { rouge: 'rouges', blanc: 'blancs', 'rosé': 'rosés', bulles: 'vins effervescents' };
// Compromis de couleur : « légers, tanins souples, servis frais » ne vaut que pour le rouge
// (rouge sur la mer). Autre couleur (ex. bulles sur une bûche) : seulement peu de vins adaptés.
const precisionCompromis = col => col === 'rouge' ? ' (légers, tanins souples, à servir frais vers 12 °C)' : '';

// ── Stratégie de recommandation du magasin (Admin → Config) ─────────────────
// La PERTINENCE d'abord : la stratégie ne sert qu'à départager des vins à peu près
// également accordés. Elle ajoute au plus BONUS_STRATEGIE_MAX points, alors qu'un
// cran de pertinence (« Bon accord » → « Très bon accord ») en vaut 13 : elle ne
// fait jamais passer un vin moins bien accordé devant un meilleur accord net.
// Elle n'influence que la liste envoyée au sommelier, jamais son argumentaire.
//   neutre : aucun départage commercial (défaut)
//   panier : le haut de la fourchette de prix
//   stock  : les stocks les plus élevés
const STRATEGIES = ['neutre', 'panier', 'stock'];
const BONUS_STRATEGIE_MAX = 4;
// commercial = { strategie } → fonction vin → bonus (0 à 4),
// calculée relativement aux vins du vivier (le plus cher, le plus gros stock... reçoit 4).
function bonusStrategie(commercial, vins) {
  const strategie = commercial && STRATEGIES.includes(commercial.strategie) ? commercial.strategie : 'neutre';
  if (strategie === 'neutre' || !vins.length) return () => 0;
  const valeur = w => {
    if (strategie === 'panier') return w.price;
    return typeof w.stock === 'number' ? w.stock : null;
  };
  const vals = new Map();
  vins.forEach(w => { const v = valeur(w); if (v !== null && !isNaN(v)) vals.set(w.id, v); });
  if (!vals.size) return () => 0;
  const min = Math.min(...vals.values()), max = Math.max(...vals.values());
  if (max === min) return () => 0;
  const bonus = v => BONUS_STRATEGIE_MAX * (v - min) / (max - min);
  // Vin sans donnée (ex. stock non renseigné) : ni avantagé ni pénalisé,
  // il reçoit le bonus moyen des vins renseignés.
  const moyen = [...vals.values()].reduce((s, v) => s + bonus(v), 0) / vals.size;
  return w => vals.has(w.id) ? bonus(vals.get(w.id)) : moyen;
}
// Consigne ajoutée au prompt quand une stratégie est active : seul l'ORDRE de la liste
// porte la préférence du magasin (aucune donnée de stock).
function consigneOrdre(commercial) {
  if (!commercial || !STRATEGIES.includes(commercial.strategie) || commercial.strategie === 'neutre') return '';
  return '\nLes vins de chaque liste sont classés par ordre de préférence du magasin. À accord ÉGAL, préfère les premiers de la liste ; ' +
    'ne choisis jamais un vin moins bien accordé pour cette raison, et n\'en parle jamais au client.';
}

// Réordonne un vivier (déjà trié par pertinence) avec le départage commercial.
// Les vins « gardés » (couleur imposée, bonus 30) restent en tête.
function departager(lst, commercial, bonusFixe) {
  const bonusCom = bonusStrategie(commercial, lst.map(n => n.wine));
  const val = n => n.score + bonusCom(n.wine) + (bonusFixe ? bonusFixe(n) : 0);
  return [...lst].sort((a, b) => val(b) - val(a));
}

function construireCandidats(wines, d, budget, featuredSet, texteClient, aleatoire, commercial) {
  featuredSet = featuredSet || new Set();
  const bonusSel = w => featuredSet.has(w.id) ? 3 : 0;
  const noter = lst => lst
    .map(w => Object.assign({ wine: w }, noterVin(w, d)))
    .filter(n => n.score > -99);
  let notes = noter(wines.filter(w => !d.couleur_demandee || w.type === d.couleur_demandee));

  // Couleur imposée par le client mais (presque) rien d'acceptable dans cette couleur pour
  // ce plat (ex. rouge sur fruits de mer) : on garde les rares vins de sa couleur qui passent
  // les interdits (rouges légers à servir frais) et on ajoute les meilleurs accords des
  // autres couleurs, présentés comme alternatives. Avant, la liste revenait vide et le sommelier
  // piochait dans tout le catalogue (Pomerol, Châteauneuf...).
  let compromis = null;
  if (d.couleur_demandee && notes.filter(n => n.score >= REGLAGES.seuilAcceptable).length < 3) {
    const autres = noter(wines.filter(w => w.type !== d.couleur_demandee))
      .filter(n => n.score >= REGLAGES.seuilCompatible);
    if (autres.length) {
      compromis = { couleur: d.couleur_demandee };
      notes = notes.concat(autres);
    }
  }
  notes.sort((a, b) => (b.score + bonusSel(b.wine)) - (a.score + bonusSel(a.wine)));
  const parId = new Map(notes.map(n => [n.wine.id, n]));
  // Vins de la couleur imposée (compromis) : toujours en tête de liste, quelle que soit leur note,
  // sinon des blancs bien mieux notés les poussent hors des candidats (huîtres + rouge → 3 blancs)
  const bonusGarde = n => (compromis && n.wine.type === compromis.couleur) ? 1000 : 0;

  // Vivier : voir vivier() — jamais de vin mal accordé pour compléter la liste
  const compatibles = lst => vivier(lst, compromis ? compromis.couleur : null);

  let tierWines = null, available, fenetre, sousBudget = false;

  if (budget && !compromis) {
    const ref = budget.ref || budget.max;
    // Paliers calculés par serveur.js (parseBudget), tous dans la fourchette du client
    const tiers = budget.paliers || [0.80, 0.90, 1.00].map(r => ref * r);
    const ceiling = budget.max * (budget.strict ? 1.0 : 1.05);
    const dansBande = (n, lo) => n.wine.price >= lo && n.wine.price <= ceiling;
    fenetre = notes.filter(n => dansBande(n, budget.min * 0.95));
    let pool = compatibles(fenetre);
    if (pool.length < 6) { fenetre = notes.filter(n => dansBande(n, ref * 0.55)); pool = compatibles(fenetre); }

    const cut1 = (tiers[0] + tiers[1]) / 2, cut2 = (tiers[1] + tiers[2]) / 2;
    const bandes = [
      pool.filter(n => n.wine.price < cut1),
      pool.filter(n => n.wine.price >= cut1 && n.wine.price < cut2),
      pool.filter(n => n.wine.price >= cut2),
    ];
    tierWines = tiers.map((target, i) => {
      // Bande vide : celle du dessous pour ✨ (les plus chers du vivier), celle du dessus pour 🥇,
      // jamais tout le vivier (sinon ✨ recevait des vins moins chers que ⭐ et le sommelier
      // rendait des prix dans le désordre : bar poêlé, « 20 € et plus », 19 € → 29 € → 22 €).
      const voisine = i === 2 ? (bandes[1].length ? bandes[1] : bandes[0]) : i === 0 ? (bandes[1].length ? bandes[1] : bandes[2]) : pool;
      const cands = bandes[i].length ? bandes[i] : voisine.length ? voisine : pool;
      const bonusCom = bonusStrategie(commercial, cands.map(n => n.wine));
      // 🥇 = belle affaire : le meilleur accord à prix doux (le moins cher départage) ;
      // ⭐ et ✨ : les mieux accordés autour du cœur puis du haut de la fourchette.
      const prix = i === 0
        ? n => n.wine.price / target * 4
        : n => Math.abs(n.wine.price - target) / target * 20;
      const val = n => n.score + bonusSel(n.wine) + bonusGarde(n) + bonusCom(n.wine) - prix(n);
      return [...cands].sort((a, b) => val(b) - val(a)).slice(0, 5).map(n => n.wine);
    });
    available = [...new Set(tierWines.flat())];
    tierWines._tiers = tiers;
  } else if (budget) {
    // Compromis couleur : peu de vins conviennent, à des prix épars. Pas de paliers de prix
    // imposés (le sommelier « ajustait » les prix pour les y faire entrer) : liste libre dans le budget.
    const ceiling = budget.max * (budget.strict ? 1.0 : 1.05);
    const dansBande = (n, lo) => n.wine.price >= lo && n.wine.price <= ceiling;
    fenetre = notes.filter(n => dansBande(n, budget.min * 0.95));
    let pool = compatibles(fenetre);
    if (pool.length < 3) { fenetre = notes.filter(n => dansBande(n, (budget.ref || budget.max) * 0.55)); pool = compatibles(fenetre); }
    // Aucun vin de la couleur demandée dans la fourchette (ex. huîtres + rouge à 40 € : le rouge
    // très léger le plus cher du rayon coûte 21 €) : on descend sous la fourchette pour elle,
    // jamais au-dessus du plafond, les plus proches du budget d'abord.
    if (!pool.some(n => n.wine.type === compromis.couleur)) {
      const gardes = notes.filter(n => n.wine.type === compromis.couleur && n.wine.price <= ceiling)
        .sort((a, b) => b.wine.price - a.wine.price).slice(0, 2);
      if (gardes.length) { pool = gardes.concat(pool); fenetre = fenetre.concat(gardes); sousBudget = true; }
    }
    available = departager(pool, commercial, n => bonusGarde(n) + bonusSel(n.wine)).slice(0, 15).map(n => n.wine);
  } else {
    const plafond = PREMIUM.test(texteClient || '') ? Infinity : REGLAGES.prixMaxSansBudget;
    fenetre = notes.filter(n => n.wine.price <= plafond);
    // (bonusGarde : en compromis couleur, les vins de la couleur demandée restent en tête ;
    //  sans lui, les blancs les poussaient hors des 15 candidats et le client n'avait que des blancs)
    available = departager(compatibles(fenetre), commercial, n => bonusGarde(n) + bonusSel(n.wine)).slice(0, 15).map(n => n.wine);
  }

  // Rien d'utilisable dans le budget : jamais de liste vide (sinon le sommelier pioche dans
  // tout le catalogue, sans filtre d'accord) → les mieux accordés, prix annoncés.
  // On reste sous le plafond du client (vins moins chers) ; au-delà seulement si rien d'autre.
  let horsBudget = false;
  if (!available.length) {
    horsBudget = true;
    tierWines = null;
    const plafond = budget ? budget.max * (budget.strict ? 1.0 : 1.05) : Infinity;
    const sousPlafond = notes.filter(n => n.wine.price <= plafond);
    fenetre = compatibles(sousPlafond).length ? sousPlafond : notes;
    available = compatibles(fenetre).slice(0, 15).map(n => n.wine);
  }

  // Moins de 3 vins dans la fourchette (ex. un rosé avec du bœuf autour de 40 € : un seul au
  // rayon) : on complète par les mieux accordés MOINS CHERS, au moins 70 % du minimum d'abord,
  // comme le filet de sécurité du parcours guidé. Avant, le sommelier n'avait qu'un candidat.
  if (budget && available.length < 3) {
    const plafond = budget.max * (budget.strict ? 1.0 : 1.05);
    const cible = budget.min;
    const proche = n => n.wine.price >= cible * 0.7;
    const deja = new Set(available.map(w => w.id));
    const extra = notes
      .filter(n => !deja.has(n.wine.id) && n.wine.price <= plafond && n.score >= REGLAGES.seuilAcceptable &&
        (!d.couleur_demandee || compromis || n.wine.type === d.couleur_demandee))
      .sort((a, b) => (proche(b) - proche(a)) ||
        (proche(a) ? (b.score - a.score) : (b.wine.price - a.wine.price)))
      .slice(0, 3 - available.length);
    if (extra.length) {
      sousBudget = true;
      available = available.concat(extra.map(n => n.wine));
      if (tierWines) tierWines[0] = tierWines[0].concat(extra.map(n => n.wine));   // moins chers : palier 🥇
      fenetre = (fenetre || []).concat(extra);
    }
  }

  // Découverte : un vin d'une autre couleur, seulement si l'accord est excellent
  let decouverte = null;
  const dec = choisirDecouverte(fenetre, d, aleatoire);
  if (dec && !available.includes(dec.wine)) {
    decouverte = dec.wine;
    if (tierWines) {
      const t = tierWines._tiers;
      const cut1 = (t[0] + t[1]) / 2, cut2 = (t[1] + t[2]) / 2;
      const i = dec.wine.price < cut1 ? 0 : dec.wine.price < cut2 ? 1 : 2;
      tierWines[i] = [...tierWines[i], dec.wine];
    }
    available = [...available, dec.wine];
  } else if (dec) {
    decouverte = dec.wine; // déjà présent dans la liste : on le signale simplement
  }

  return { tierWines, available, decouverte, notes: parId, compromis, horsBudget, sousBudget };
}

// Ligne d'un candidat dans le prompt du sommelier
function ligneCandidat(w, note, featuredSet, decouverte, belle) {
  const raisons = note ? note.plus.slice(0, 3).join(' ; ') : '';
  return '\n  ID:' + w.id + ' | ' + (w.libelle || w.name) + ' | ' + w.type + ' | ' + w.price + '€ | ' + (w.region || '') +
    (formatStandard(w) ? '' : ' | format ' + libelleFormat(contenanceCl(w))) +
    ' | profil : ' + decrireProfil(w) +
    (note ? ' | accord ' + Math.min(100, note.score) + '/100' + (raisons ? ' : ' + raisons : '') : '') +
    (featuredSet && featuredSet.has(w.id) ? ' | [MIS EN AVANT PAR LE MAGASIN]' : '') +
    (decouverte && decouverte.id === w.id ? ' | [DÉCOUVERTE]' : '') +
    (belle && belle.id === w.id ? ' | [BELLE AFFAIRE]' : '');
}

// ── Belle affaire ───────────────────────────────────────────────────────────
// Un critère objectif (pas une note de qualité du vin) : le meilleur ACCORD avec la
// demande parmi les vins de la moitié basse de la fourchette, à condition que cet
// accord soit au moins « Très bon » (75). À accord égal, le moins cher.
const BELLE_AFFAIRE_ACCORD_MIN = 75;

// Raison du parcours guidé qui ne dit rien d'utile au client, ou qui affirme une
// rareté sans fondement (« origine originale », « Pouilly-Fumé, original pour la Loire »).
const RAISON_CREUSE = /\boriginal(e|es|ité)?\b|\borigine\b|atypique|\brares?\b|méconnu|peu connu|insolite|surprenant|inattendu|inhabituel|hors des sentiers/i;
function choisirBelleAffaire(notesList, min, max) {
  const haut = min + (max - min) * 0.5;
  const bas = notesList.filter(n => n.wine.price >= min * 0.95 && n.wine.price <= haut && n.score >= BELLE_AFFAIRE_ACCORD_MIN);
  if (!bas.length) return null;
  return bas.sort((a, b) => (b.score - a.score) || (a.wine.price - b.wine.price))[0];
}

// ═══════════════════════════════════════════════════════════════════════════
//  PARCOURS GUIDÉ — « Je cherche un vin pour… »
//    … l'apéritif / … offrir  → note de STYLE (goûts du client)
//    … accompagner un repas   → note d'ACCORD (noterVin, ci-dessus)
//    … cuisiner avec          → note de RECETTE (rôle du vin dans la recette)
// ═══════════════════════════════════════════════════════════════════════════

// Plats des boutons du questionnaire (catégorie + précision éventuelle) :
// profils écrits à la main, sans appel à l'IA → réponse immédiate.
const PLATS_CATEGORIES = {
  'viande':         { plat: 'viande rouge', proteine: 'boeuf', cuisson: 'roti', corps: 3, gras: 2, intensite: 3 },
  'viande/boeuf':   { plat: 'bœuf (steak, entrecôte, bourguignon...)', proteine: 'boeuf', cuisson: 'grille', corps: 3, gras: 2, intensite: 3 },
  'viande/agneau':  { plat: 'agneau', proteine: 'agneau', cuisson: 'roti', corps: 3, gras: 2, intensite: 3, aromatique: 1 },
  'viande/porcveau':{ plat: 'porc ou veau', proteine: 'porc', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'viande/gibier':  { plat: 'gibier', proteine: 'gibier', cuisson: 'mijote', corps: 3, gras: 2, intensite: 3, sousbois: 2 },
  // Écran de la borne depuis le 29/11/2026 : canard en viande rouge, porc et veau séparés (tuile « Viande blanche »,
  // envoyée comme viande + porc / veau) ; viande/porcveau reste pour les anciennes demandes
  'viande/canard':  { plat: 'canard (magret, confit)', proteine: 'canard', cuisson: 'grille', corps: 3, gras: 3, intensite: 3 },
  'viande/porc':    { plat: 'porc (rôti, filet mignon)', proteine: 'porc', cuisson: 'roti', corps: 2, gras: 2, intensite: 2 },
  'viande/veau':    { plat: 'veau (blanquette, escalope)', proteine: 'veau', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'viande/blanche': { plat: 'viande blanche (porc, veau)', proteine: 'porc', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'volaille':       { plat: 'volaille', proteine: 'volaille', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'volaille/grillee': { plat: 'volaille grillée ou rôtie', proteine: 'volaille', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'volaille/sauce': { plat: 'volaille en sauce', proteine: 'volaille', cuisson: 'mijote', sauce: 'creme', corps: 3, gras: 2, intensite: 2 },
  'volaille/canard':{ plat: 'canard (magret, confit)', proteine: 'canard', cuisson: 'grille', corps: 3, gras: 3, intensite: 3 },
  // Sortes de volaille (sélection guidée depuis le 29/11/2026 ; grillee / sauce restent pour les anciennes demandes)
  'volaille/poulet':  { plat: 'poulet', proteine: 'volaille', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'volaille/dinde':   { plat: 'dinde', proteine: 'volaille', cuisson: 'roti', corps: 2, gras: 1, intensite: 2 },
  'volaille/pintade': { plat: 'pintade', proteine: 'volaille', cuisson: 'roti', corps: 2, gras: 1, sousbois: 1, intensite: 2 },
  'poisson':        { plat: 'poisson', proteine: 'poisson', cuisson: 'poele', corps: 1, gras: 1, intensite: 1 },
  'poisson/cru':    { plat: 'poisson cru (sushi, carpaccio)', proteine: 'poisson', cuisson: 'cru', corps: 1, gras: 1, iode: 1, intensite: 1 },
  'poisson/grille': { plat: 'poisson grillé ou au four', proteine: 'poisson', cuisson: 'grille', corps: 2, gras: 1, intensite: 2 },
  'poisson/sauce':  { plat: 'poisson en sauce', proteine: 'poisson', cuisson: 'poche', sauce: 'beurre', corps: 2, gras: 2, intensite: 2 },
  'fruits de mer':      { plat: 'fruits de mer', proteine: 'fruits de mer', cuisson: 'poche', corps: 1, gras: 0, iode: 2, intensite: 2 },
  'fruits de mer/cru':  { plat: 'fruits de mer crus (huîtres)', proteine: 'fruits de mer', cuisson: 'cru', corps: 1, gras: 0, iode: 3, intensite: 2 },
  'fruits de mer/cuit': { plat: 'fruits de mer cuits (crevettes, moules)', proteine: 'fruits de mer', cuisson: 'poche', corps: 1, gras: 1, iode: 1, intensite: 2 },
  'fromage':        { plat: 'fromage', proteine: 'fromage', corps: 2, gras: 2, intensite: 2 },
  'fromage/frais':  { plat: 'fromage frais (chèvre, mozzarella)', proteine: 'fromage', corps: 1, gras: 1, acidite: 1, intensite: 1 },
  'fromage/molle':  { plat: 'fromage à pâte molle (brie, camembert)', proteine: 'fromage', corps: 2, gras: 3, intensite: 2 },
  'fromage/dure':   { plat: 'fromage à pâte dure (comté, gruyère)', proteine: 'fromage', corps: 3, gras: 2, sousbois: 1, intensite: 3 },
  'fromage/bleu':   { plat: 'fromage bleu (roquefort)', proteine: 'fromage', corps: 3, gras: 3, intensite: 3, affinite_moelleux: true },
  // Raclette, fondue (17 nov. 2026) : fromage fondu, riche et gras ; accord régional savoyard,
  // rouge léger si le client veut du rouge (règle fromageFondu de noterVin)
  'fromage/fondu':  { plat: 'raclette ou fondue (fromage fondu)', proteine: 'fromage', cuisson: 'gratine', sauce: 'fromage', corps: 3, gras: 3, intensite: 2, region: 'Savoie' },
  // Plateau de fromages variés (29 nov. 2026) : un vin polyvalent, blanc sec qui a de la matière
  // ou rouge léger et fruité ; jamais un rouge tannique ni un vin calé sur un seul fromage
  'fromage/plateau':{ plat: 'plateau de fromages variés', proteine: 'fromage', corps: 2, gras: 2, sousbois: 1, intensite: 2 },
  'charcuterie':    { plat: 'charcuterie', proteine: 'charcuterie', corps: 2, gras: 2, intensite: 2 },
  'dessert':        { plat: 'dessert', proteine: 'dessert', sucre: 2, corps: 2, intensite: 2 },
  'méditerranéen':  { plat: 'cuisine méditerranéenne', proteine: 'aucun', sauce: 'tomate', corps: 2, acidite: 2, aromatique: 2, intensite: 2 },
  'asiatique':      { plat: 'cuisine asiatique', proteine: 'volaille', cuisson: 'poele', corps: 2, epice: 1, aromatique: 2, sucre: 1, intensite: 3, affinite_moelleux: true },
  'barbecue':       { plat: 'barbecue, grillades', proteine: 'porc', cuisson: 'grille', corps: 3, gras: 2, intensite: 3 },
  // Menu de Noël (bouton affiché du 1er novembre au 6 janvier) : profils validés le 9 nov. 2026
  'noel/huitres':   { plat: 'huîtres', proteine: 'fruits de mer', cuisson: 'cru', corps: 1, gras: 0, acidite: 1, iode: 3, intensite: 2, affinite_bulles: true },
  'noel/saumon':    { plat: 'saumon fumé', proteine: 'poisson', cuisson: 'cru', corps: 2, gras: 2, iode: 1, aromatique: 1, intensite: 2, affinite_bulles: true },
  'noel/foiegras':  { plat: 'foie gras', proteine: 'canard', cuisson: 'aucune', corps: 3, gras: 3, intensite: 3, affinite_moelleux: true, affinite_bulles: true },
  'noel/stjacques': { plat: 'noix de Saint-Jacques', proteine: 'fruits de mer', cuisson: 'poele', sauce: 'beurre', corps: 2, gras: 2, iode: 1, intensite: 1, affinite_bulles: true },
  'noel/chapon':    { plat: 'chapon ou dinde rôtis', proteine: 'volaille', cuisson: 'roti', corps: 2, gras: 2, sousbois: 1, intensite: 2 },
  'noel/buche':     { plat: 'bûche et desserts', proteine: 'dessert', sucre: 2, corps: 2, intensite: 2, affinite_bulles: true },
};
// Accords classiques de terroir des boutons du questionnaire (29 nov. 2026, demande d'Alexandre :
// « ce ne sont pas toujours les vins qui correspondent le plus, ex. accord régional »).
// Un vin dont la région, l'appellation, le cépage ou le nom répond au motif gagne quelques points :
// à structure égale, l'accord consacré (magret et Madiran, chèvre et Sancerre...) passe devant.
// [couleur, motif, raison]
const CLASSIQUES = {
  'viande/agneau':  [['rouge', /m[ée]doc|pauillac|saint-julien|saint-est[èe]phe|margaux|pessac|graves|saint-[ée]milion|pomerol/i, 'l\'agneau et les rouges de Bordeaux, un accord classique']],
  'viande/canard':  [['rouge', /madiran|cahors|saint-mont|marcillac|fronton|buzet|bergerac|sud-ouest/i, 'le canard et les rouges du Sud-Ouest, un accord de terroir']],
  'volaille/canard':[['rouge', /madiran|cahors|saint-mont|marcillac|fronton|buzet|bergerac|sud-ouest/i, 'le canard et les rouges du Sud-Ouest, un accord de terroir']],
  'viande/gibier':  [['rouge', /hermitage|c[ôo]te-r[ôo]tie|saint-joseph|cornas|ch[âa]teauneuf|gigondas|bourgogne|pomerol|madiran|bandol/i, 'un rouge de caractère, classique sur le gibier']],
  'viande/veau':    [['rouge', /bourgogne|pinot noir|chinon|bourgueil|saumur|beaujolais/i, 'un rouge fin, classique sur le veau'],
                     ['blanc', /bourgogne|chardonnay|jura|savenni[èe]res|vouvray/i, 'un blanc ample, classique sur le veau']],
  'viande/porc':    [['rouge', /beaujolais|gamay|c[ôo]tes du rh[ôo]ne|touraine|anjou/i, 'un rouge gourmand, classique sur le porc'],
                     ['blanc', /alsace|riesling|pinot gris|vouvray|chenin/i, 'un blanc d\'Alsace ou de chenin, classique sur le porc']],
  'viande/blanche': [['rouge', /bourgogne|pinot noir|beaujolais|loire/i, 'un rouge fin, classique sur la viande blanche'],
                     ['blanc', /bourgogne|chardonnay|alsace|jura/i, 'un blanc ample, classique sur la viande blanche']],
  'volaille':       [['rouge', /bourgogne|pinot noir|beaujolais/i, 'la volaille et le pinot noir ou le gamay, un accord classique'],
                     ['blanc', /bourgogne|chardonnay|jura|savoie/i, 'la volaille et un blanc de Bourgogne ou du Jura, un accord classique']],
  'noel/chapon':    [['rouge', /bourgogne|pinot noir/i, 'le chapon et un rouge de Bourgogne, un classique des fêtes'],
                     ['blanc', /bourgogne|chardonnay|jura/i, 'le chapon et un blanc de Bourgogne, un classique des fêtes']],
  'poisson':        [['blanc', /chablis|sancerre|pouilly-fum|menetou|quincy|muscadet|picpoul|entre-deux-mers|graves|cassis/i, 'un blanc vif de Loire, de Chablis ou du Languedoc, classique sur le poisson']],
  'poisson/sauce':  [['blanc', /bourgogne|chardonnay|meursault|pouilly-fuiss|saint-v[ée]ran|m[âa]con|savenni[èe]res|vouvray/i, 'un blanc ample de Bourgogne ou de chenin, classique sur le poisson en sauce']],
  'fruits de mer':  [['blanc', /muscadet|gros plant|chablis|picpoul|entre-deux-mers|sancerre/i, 'Muscadet, Chablis ou Picpoul : les classiques des fruits de mer']],
  'noel/huitres':   [['blanc', /muscadet|gros plant|chablis|picpoul|entre-deux-mers|sancerre/i, 'Muscadet, Chablis ou Picpoul : les classiques des huîtres']],
  'noel/saumon':    [['blanc', /alsace|riesling|pinot gris|chablis|sancerre|pouilly-fum/i, 'un blanc vif d\'Alsace ou de Loire, classique sur le saumon fumé']],
  'noel/stjacques': [['blanc', /bourgogne|chablis|chardonnay|meursault|pouilly-fuiss|savenni[èe]res/i, 'un blanc de Bourgogne, classique sur la Saint-Jacques']],
  'noel/foiegras':  [['blanc', /sauternes|barsac|monbazillac|loupiac|cadillac|sainte-croix|jurançon|pacherenc|coteaux du layon|alsace/i, 'un moelleux du Sud-Ouest, de Loire ou d\'Alsace, classique sur le foie gras']],
  'fromage/frais':  [['blanc', /sancerre|pouilly-fum|menetou|quincy|reuilly|touraine|valen[çc]ay|sauvignon/i, 'le chèvre et le sauvignon, un accord de terroir']],
  'fromage/molle':  [['rouge', /bourgogne|pinot noir|beaujolais/i, 'un rouge fin de Bourgogne ou du Beaujolais, classique sur les pâtes molles'],
                     ['bulles', /champagne/i, 'le champagne, classique sur le brie et le chaource']],
  'fromage/plateau':[['blanc', /jura|arbois|savoie|bourgogne|chardonnay|alsace|pinot gris/i, 'un blanc sec qui a de la matière, polyvalent sur un plateau de fromages'],
                     ['rouge', /bourgogne|pinot noir|beaujolais|gamay|chinon|bourgueil|saumur/i, 'un rouge léger et fruité, polyvalent sur un plateau de fromages']],
  'fromage/bleu':   [['blanc', /sauternes|barsac|monbazillac|loupiac|cadillac|sainte-croix|jurançon|pacherenc|coteaux du layon/i, 'le roquefort et un liquoreux, un accord classique']],
  'charcuterie':    [['rouge', /beaujolais|gamay|morgon|fleurie|brouilly|juli[ée]nas|chiroubles|c[ôo]tes du rh[ôo]ne|touraine/i, 'la charcuterie et un rouge gouleyant, l\'accord du bouchon lyonnais']],
  'méditerranéen':  [['rosé', /provence|bandol|tavel|corse/i, 'un rosé de Provence, l\'accord du soleil'],
                     ['rouge', /provence|bandol|languedoc|roussillon|rh[ôo]ne|corse/i, 'un rouge du Sud, l\'accord de la cuisine méditerranéenne'],
                     ['blanc', /provence|cassis|languedoc|corse|picpoul/i, 'un blanc du Sud, l\'accord de la cuisine méditerranéenne']],
  'asiatique':      [['blanc', /alsace|gewurz|riesling|pinot gris|vouvray|jurançon/i, 'les blancs d\'Alsace ou de chenin, classiques sur la cuisine asiatique']],
  'barbecue':       [['rouge', /languedoc|roussillon|rh[ôo]ne|sud-ouest|madiran|cahors|corbi[èe]res|minervois/i, 'un rouge du Sud, classique sur les grillades'],
                     ['rosé', /provence|tavel|languedoc/i, 'un rosé du Sud, classique sur les grillades']],
};
function platDepuisCategorie(pairing, detailId) {
  const cle = PLATS_CATEGORIES[pairing + '/' + detailId] ? pairing + '/' + detailId : pairing;
  const base = PLATS_CATEGORIES[cle];
  if (!base) return null;
  const d = nettoyer(Object.assign({ present: true }, base));
  const classiques = CLASSIQUES[cle] || CLASSIQUES[pairing];
  if (classiques) d.classiques = classiques;
  return d;
}

// ── Goûts (apéritif, offrir) ────────────────────────────────────────────────
const GOUTS = {
  leger_frais:     'léger et frais',
  fruite_gourmand: 'fruité et gourmand',
  riche_intense:   'riche et intense',
  doux:            'doux',
  inconnu:         'sans préférence',
  // Goûts propres à une couleur (apéritif : la couleur est choisie avant les goûts)
  rouge_leger:     'un rouge léger et fruité, à servir frais',
  rouge_rond:      'un rouge rond et gourmand, aux tanins soyeux',
  rouge_puissant:  'un rouge puissant et charpenté',
  blanc_vif:       'un blanc vif et minéral',
  blanc_aromatique:'un blanc aromatique et fruité',
  blanc_beurre:    'un blanc rond et beurré (type Chardonnay élevé en fût)',
  blanc_moelleux:  'un blanc moelleux ou liquoreux',
  rose_pale:       'un rosé pâle et léger',
  rose_fruite:     'un rosé fruité et gourmand',
  rose_vineux:     'un rosé soutenu, de caractère',
  rose_tendre:     'un rosé tendre, avec une pointe de douceur',
  bulles_vives:    'des bulles vives et légères',
  bulles_fruitees: 'des bulles fruitées et gourmandes',
  bulles_vineuses: 'des bulles vineuses et briochées',
  bulles_douces:   'des bulles douces',
};
// Couleur de chaque goût propre à une couleur
const GOUT_COULEUR = {
  rouge_leger: 'rouge', rouge_rond: 'rouge', rouge_puissant: 'rouge',
  blanc_vif: 'blanc', blanc_aromatique: 'blanc', blanc_beurre: 'blanc', blanc_moelleux: 'blanc',
  rose_pale: 'rosé', rose_fruite: 'rosé', rose_vineux: 'rosé', rose_tendre: 'rosé',
  bulles_vives: 'bulles', bulles_fruitees: 'bulles', bulles_vineuses: 'bulles', bulles_douces: 'bulles',
};
// Goûts qui assument l'ampleur, les tanins ou le sucre (pas de pénalité apéritif sur ces points)
const GOUTS_AMPLES = ['riche_intense', 'rouge_puissant', 'blanc_beurre', 'rose_vineux', 'bulles_vineuses'];
const GOUTS_DOUX = ['doux', 'blanc_moelleux', 'bulles_douces', 'rose_tendre'];

// ── Notoriété des appellations (parcours « À offrir ») ──────────────────────
// Ce n'est PAS une note de qualité d'un vin : c'est la réputation de son
// appellation auprès du grand public, un critère objectif qui compte pour un
// cadeau (la personne qui reçoit reconnaît le nom). Liste à tenir à jour par
// le sommelier. Un classement officiel dans le nom de l'appellation
// (« Grand Cru », « Premier Cru », « 1er Cru ») vaut toujours grand renom.
const APPELLATIONS_RENOM = {
  grand: [
    // Champagne et Bordeaux
    'Champagne', 'Pauillac', 'Margaux', 'Saint-Julien', 'Saint-Estèphe', 'Pomerol',
    'Saint-Émilion Grand Cru', 'Pessac-Léognan', 'Sauternes', 'Barsac',
    // Bourgogne
    'Chablis Grand Cru', 'Chablis Premier Cru', 'Meursault', 'Puligny-Montrachet', 'Chassagne-Montrachet',
    'Corton-Charlemagne', 'Gevrey-Chambertin', 'Vosne-Romanée', 'Chambolle-Musigny', 'Morey-Saint-Denis',
    'Nuits-Saint-Georges', 'Pommard', 'Volnay', 'Beaune', 'Aloxe-Corton', 'Pouilly-Fuissé',
    // Rhône
    'Châteauneuf-du-Pape', 'Hermitage', 'Côte-Rôtie', 'Condrieu', 'Cornas',
    // Loire, Alsace, Jura, Provence
    'Sancerre', 'Pouilly-Fumé', 'Alsace Grand Cru', 'Château-Chalon', 'Bandol',
  ],
  reconnu: [
    // Bordeaux
    'Saint-Émilion', 'Haut-Médoc', 'Listrac', 'Moulis-en-Médoc', 'Lalande-de-Pomerol', 'Fronsac', 'Graves',
    // Bourgogne et Beaujolais
    'Chablis', 'Mercurey', 'Rully', 'Givry', 'Montagny', 'Santenay', 'Savigny-lès-Beaune', 'Pernand-Vergelesses',
    'Ladoix', 'Monthelie', 'Auxey-Duresses', 'Saint-Aubin', 'Marsannay', 'Fixin', 'Saint-Véran',
    'Morgon', 'Moulin-à-Vent', 'Fleurie',
    // Rhône
    'Gigondas', 'Vacqueyras', 'Crozes-Hermitage', 'Saint-Joseph', 'Tavel',
    // Loire
    'Vouvray', 'Savennières', 'Quarts de Chaume', 'Bonnezeaux', 'Menetou-Salon', 'Chinon', 'Saumur-Champigny',
    // Sud, Sud-Ouest, Jura, Corse
    'Cahors', 'Madiran', 'Jurançon', 'Banyuls', 'Collioure', 'Pic Saint-Loup', 'Terrasses du Larzac',
    'Cassis', 'Palette', 'Patrimonio', 'Arbois',
    // Étranger
    'Porto',
  ],
};
const sansAccent = v => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
// Région ramenée à sa forme courte, pour comparer : « Vallée de la Loire » = « Loire »,
// « Vallée du Rhône septentrionale » = « Rhône », « Languedoc-Roussillon » = « Languedoc »...
const regionDe = w => sansAccent(w && w.region)
  .replace(/^vallee (du|de la|de l') ?/, '').replace(/ (septentrionale|meridionale)$/, '')
  .replace(/^languedoc-roussillon$/, 'languedoc').replace(/[^a-z]+/g, ' ').trim() || ('?' + (w && w.id));
const RENOM = {
  grand: new Set(APPELLATIONS_RENOM.grand.map(sansAccent)),
  reconnu: new Set(APPELLATIONS_RENOM.reconnu.map(sansAccent)),
};
// 2 = grand renom, 1 = appellation reconnue, 0 = sinon.
// « Chassagne-Montrachet 1er Cru » ou « Châteauneuf-du-Pape Blanc » : on retrouve l'appellation de base.
function notorieteAppellation(wine) {
  const a = sansAccent(wine.appellation);
  if (!a) return 0;
  if (/\b(grand cru|premier cru|1er cru)\b/.test(a)) return 2;
  const base = a.replace(/\s+(blanc|rouge|rose)$/, '');
  if (RENOM.grand.has(base)) return 2;
  if (RENOM.reconnu.has(base)) return 1;
  return 0;
}

// Marque de distributeur ou premier prix, repérée sur le libellé de caisse (Super U : « ... U 75CL »,
// « U SAV. », « PPX », « 1ERPRIX ») ou sur le nom (« U Saveurs »). Sert seulement à « offrir ».
const MARQUE_DISTRIBUTEUR_CAISSE = /(^|[\s.\/])U($|[\s.\/])|\bU ?SAV|USAV|\bPPX\b|1ER ?PRIX|\bUBIO\b|PREMIER PRIX/;
const marqueDistributeur = w => MARQUE_DISTRIBUTEUR_CAISSE.test(String(w.libelleCaisse || '').toUpperCase()) ||
  /\bU Saveurs\b|premier prix/i.test(String(w.name || ''));

function noterStyle(wine, gout, occasion) {
  const p = wine.profil || (wine.profil = profilerVin(wine));
  const t = wine.type;
  const plus = [], moins = [];
  let s = 40;
  const add = (v, r) => { s += v; if (r) (v >= 0 ? plus : moins).push(r); };
  const tanins = t === 'rouge' ? p.tanins : 0;
  const fruit = p.fruit || 0;
  const sec = () => { if (p.sucrosite >= 2) add(-20, null); else if (p.sucrosite === 1) add(-6, null); };

  if (GOUT_COULEUR[gout] && GOUT_COULEUR[gout] !== t) return { score: -100, plus: [], moins: ['pas la couleur choisie'] };

  if (gout === 'rouge_leger') {
    add([0, 22, 4, -20][p.corps], p.corps === 1 ? 'léger et digeste' : null);
    add(tanins <= 1 ? 12 : tanins === 3 ? -20 : -6, tanins <= 1 ? 'tanins souples' : null);
    if (p.fraicheur === 3) add(10, 'se sert frais');
    if (fruit === 1) add(6, 'fruit croquant');
    if (p.boise === 2) add(-12, null);
    sec();
  } else if (gout === 'rouge_rond') {
    add([0, 2, 20, 4][p.corps], p.corps === 2 ? 'rond et gourmand' : null);
    if (fruit >= 2) add(14, 'fruit mûr');
    add(tanins <= 2 ? 6 : -12, null);
    sec();
  } else if (gout === 'rouge_puissant') {
    add([0, -20, 4, 20][p.corps], p.corps === 3 ? 'puissant, de la matière' : null);
    if (tanins >= 2) add(12, 'belle charpente');
    if (p.intensite === 3) add(8, null);
    if (p.boise >= 1) add(4, null);
    sec();
  } else if (gout === 'blanc_vif') {
    add([0, 8, 12, 2][p.fraicheur], p.fraicheur === 3 ? 'vif et tendu' : null);
    if (p.fraicheur === 3) add(8, null);
    if (p.mineralite >= 2) add(12, 'minéral');
    if (p.texture === 1) add(8, null);
    if (p.aromatique === 3) add(-8, null);
    if (p.boise >= 1) add(-10, null);
    sec();
  } else if (gout === 'blanc_aromatique') {
    add([0, -10, 12, 22][p.aromatique || 0], p.aromatique === 3 ? 'très aromatique' : p.aromatique === 2 ? 'fruité' : null);
    if (p.boise === 2) add(-10, null);
    if (p.oxydatif) add(-15, null);
    if (p.sucrosite >= 2) add(-15, null);
  } else if (gout === 'blanc_beurre') {
    // Le « beurré » des clients : Chardonnay rond, élevé en fût (malolactique, notes de beurre et de brioche)
    if (p.sucrosite >= 2) return { score: -100, plus: [], moins: ['vin doux'] };
    add([0, -15, 10, 16][p.texture || 0], p.texture >= 2 ? 'rond et gras' : null);
    add([0, -10, 4, 8][p.corps], null);
    add([0, 14, 18][p.boise || 0], p.boise >= 1 ? 'élevé en fût, notes beurrées' : null);
    if (/chardonnay/i.test(wine.grape || '')) add(10, p.boise ? null : 'Chardonnay rond');
    if (p.aromatique === 3) add(-15, null);
    if (p.oxydatif || /savagnin/i.test(wine.grape || '')) add(-25, null);   // noix, curry : pas le « beurré » attendu
    if (p.fraicheur === 3 && p.texture === 1) add(-10, null);
    sec();
  } else if (gout === 'blanc_moelleux') {
    if (p.sucrosite === 0) return { score: -100, plus: [], moins: ['vin sec'] };
    add([0, 12, 20, 18][p.sucrosite], 'une douceur comme demandé');
    if (p.fraicheur >= 2) add(6, 'une douceur équilibrée par la fraîcheur');
  } else if (gout === 'rose_pale') {
    add(p.style === 1 ? 24 : p.style === 2 ? 4 : -15, p.style === 1 ? 'pâle et délicat' : null);
    if (p.corps === 1) add(8, null);
    if (p.fraicheur === 3) add(6, 'belle fraîcheur');
    sec();
  } else if (gout === 'rose_fruite') {
    add(p.style === 2 ? 22 : 2, p.style === 2 ? 'fruité et gourmand' : null);
    if (fruit >= 2) add(8, null);
    if (p.sucrosite >= 2) add(-15, null);
  } else if (gout === 'rose_vineux') {
    add(p.style === 3 ? 24 : p.style === 2 ? 4 : -12, p.style === 3 ? 'soutenu, de caractère' : null);
    if (p.corps >= 2) add(8, null);
    sec();
  } else if (gout === 'rose_tendre') {
    // Peu de rosés demi-secs en rayon (Anjou) : ils passent en tête, complétés par les rosés les plus fruités
    if (p.sucrosite >= 1) add(35, 'une pointe de douceur');
    else {
      if (p.style === 2) add(10, 'fruité et tendre');
      if (fruit >= 2) add(6, null);
      if (p.fraicheur === 3) add(-6, null);
      if (p.style === 3) add(-10, null);
    }
  } else if (gout === 'bulles_vives') {
    if (p.dosage >= 2) return { score: -100, plus: [], moins: ['bulles douces'] };
    if (p.fraicheur === 3) add(14, 'vives et désaltérantes');
    add([0, 12, 6, -12][p.vinosite || 0], p.vinosite === 1 ? 'légères' : null);
    if (p.dosage === 0) add(4, null);
  } else if (gout === 'bulles_fruitees') {
    if (p.dosage >= 2) add(p.dosage >= 3 ? -15 : -10, null);   // les bulles douces ont leur propre choix
    if (p.evolution === 1) add(18, 'fruit frais');
    if (p.aromatique >= 2) add(6, null);
    if (p.vinosite === 3) add(-6, null);
  } else if (gout === 'bulles_vineuses') {
    if (p.dosage >= 2) return { score: -100, plus: [], moins: ['bulles douces'] };
    add([0, -15, 6, 20][p.vinosite || 0], p.vinosite === 3 ? 'vineuses, de la matière' : null);
    if (p.evolution === 2) add(14, 'notes briochées');
  } else if (gout === 'bulles_douces') {
    if (p.dosage < 2 && p.sucrosite === 0) return { score: -100, plus: [], moins: ['bulles sèches'] };
    add(20, 'une douceur comme demandé');
    if (p.aromatique >= 2) add(6, null);
  } else if (gout === 'leger_frais') {
    add([0, 20, 6, -15][p.corps], p.corps === 1 ? 'léger comme demandé' : null);
    if (p.fraicheur === 3) add(15, 'belle fraîcheur');
    if (t === 'rouge') add(tanins <= 1 ? 8 : tanins === 3 ? -20 : -5, tanins <= 1 ? 'tanins souples' : null);
    if (p.sucrosite >= 2) add(-20, null);
    if (p.boise === 2) add(-10, null);
  } else if (gout === 'fruite_gourmand') {
    add([0, 4, 18, 4][p.corps], p.corps === 2 ? 'rond et gourmand' : null);
    if ((t === 'rouge' || t === 'rosé') && fruit >= 2) add(12, 'plein de fruit');
    if (t === 'blanc' && p.texture >= 2 && p.aromatique >= 2) add(10, 'fruité et rond');
    if (t === 'bulles' && p.evolution === 1) add(6, 'bulles fruitées');
    if (tanins === 3) add(-10, null);
    if (p.sucrosite >= 2) add(-12, null);
  } else if (gout === 'riche_intense') {
    add([0, -15, 6, 20][p.corps], p.corps === 3 ? 'ample, de la matière' : null);
    if (p.intensite === 3) add(15, 'beaucoup de caractère');
    if (p.boise >= 1) add(4, null);
    if (t === 'bulles' && p.vinosite === 3) add(8, 'bulles vineuses');
    if (p.sucrosite >= 2) add(-10, null);
  } else if (gout === 'doux') {
    if (p.sucrosite === 0) return { score: -100, plus: [], moins: ['vin sec'] };
    add(p.sucrosite === 1 ? 15 : 20, 'une douceur comme demandé');
  } else { // inconnu : des vins consensuels
    if (p.corps <= 2) add(10, 'facile à apprécier');
    if (p.fraicheur >= 2) add(6, null);
    if (tanins <= 2) add(5, null);
    if (p.sucrosite <= 1) add(5, null);
    if (p.intensite === 2) add(5, null);
    if (p.oxydatif) add(-15, null);
  }

  if (occasion === 'aperitif') {
    add({ bulles: 10, blanc: 6, 'rosé': 6, rouge: 0 }[t] || 0, t === 'bulles' ? 'bulles, l\'apéritif par excellence' : null);
    if (tanins === 3) add(gout === 'rouge_puissant' ? -4 : -12, gout === 'rouge_puissant' ? null : 'trop tannique sans rien à manger');
    if (p.boise === 2 && !GOUTS_AMPLES.includes(gout)) add(-8, null);
    if (p.sucrosite === 3 && !GOUTS_DOUX.includes(gout)) add(-12, null);
    if (p.corps === 3 && !GOUTS_AMPLES.includes(gout)) add(-8, null);
  }
  if (occasion === 'offrir') {
    // Goûts inconnus : la notoriété compte davantage (cadeau sans risque) ; goûts connus : le style prime
    const renom = notorieteAppellation(wine);
    const poids = gout === 'inconnu' ? [0, 6, 12] : [0, 3, 6];
    if (renom) add(poids[renom], renom === 2 ? 'une appellation de grand renom, idéale à offrir' : 'une appellation reconnue');
    if (p.source === 'appellation' || p.source === 'manuel') add(4, null);
    if (p.oxydatif && gout === 'inconnu') add(-10, null);
    // Cadeau : une marque de distributeur ou un premier prix passe après un vin de domaine (29 nov. 2026)
    if (marqueDistributeur(wine)) add(-12, null);
  }
  return { score: Math.round(s), plus, moins };
}

// ── Recettes (cuisiner avec) ────────────────────────────────────────────────
const RECETTES = {
  bourguignon: { plat: 'bœuf bourguignon', couleur: 'rouge', region: 'Bourgogne', corps: 2, eviter_tanins: true,
    resume: 'longue cuisson au vin rouge : un rouge fruité, pas trop tannique ni boisé' },
  coq_au_vin:  { plat: 'coq au vin', couleur: 'rouge', region: 'Bourgogne', corps: 2, eviter_tanins: true,
    resume: 'volaille mijotée au vin rouge : un rouge souple et fruité' },
  moules:      { plat: 'moules marinières', couleur: 'blanc', region: 'Loire', corps: 1, eviter_aromatique: true,
    resume: 'cuisson courte au vin blanc : un blanc sec et vif' },
  risotto:     { plat: 'risotto', couleur: 'blanc', region: null, corps: 2, eviter_aromatique: true,
    resume: 'déglaçage au vin blanc : un blanc sec, neutre, sans boisé' },
  fondue:      { plat: 'fondue savoyarde', couleur: 'blanc', region: 'Savoie', corps: 1, eviter_aromatique: true,
    resume: 'le vin blanc fond le fromage : un blanc sec et vif' },
  sauce:       { plat: 'sauce ou déglaçage', couleur: null, region: null, corps: 2, eviter_aromatique: true,
    resume: 'réduction d\'une sauce : un vin sec, simple, ni tannique ni boisé' },
};

const PROMPT_RECETTE =
  'Tu es sommelier et cuisinier. Un client veut acheter du vin POUR CUISINER la recette indiquée. ' +
  'Dis quel vin la recette demande. Réponds UNIQUEMENT en JSON avec EXACTEMENT ces clés :\n' +
  '{\n' +
  '  "plat": "nom court de la recette",\n' +
  '  "contient_vin": true si la recette classique utilise du vin, sinon false,\n' +
  '  "couleur": "rouge|blanc|rosé|doux" (doux = vin moelleux, liquoreux ou vin doux naturel), ou null si indifférent,\n' +
  '  "autre_alcool": "nom" si la recette demande surtout un autre alcool (Madère, Porto, Cognac, bière...), sinon null,\n' +
  '  "region": "région viticole française d\'origine de la recette, sinon null",\n' +
  '  "corps": 1 à 3 (corps du vin souhaité),\n' +
  '  "eviter_tanins": true si un vin tannique rendrait la recette amère,\n' +
  '  "eviter_aromatique": true si un vin très aromatique masquerait la recette,\n' +
  '  "resume": "une phrase : le rôle du vin dans la recette"\n' +
  '}';

async function analyserRecette(texte, appelIA) {
  const cle = 'recette:' + String(texte).toLowerCase().trim();
  if (cacheAnalyse.has(cle)) return cacheAnalyse.get(cle);
  const rep = await appelIA([{ role: 'system', content: PROMPT_RECETTE }, { role: 'user', content: texte }]);
  const m = String(rep || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let r; try { r = JSON.parse(m[0]); } catch (e) { return null; }
  const couleur = r.couleur ? String(r.couleur).toLowerCase().replace(/^rose$/, 'rosé') : null;
  const res = {
    plat: String(r.plat || texte).slice(0, 80),
    contient_vin: r.contient_vin !== false,
    couleur: ['rouge', 'blanc', 'rosé', 'doux'].includes(couleur) ? couleur : null,
    autre_alcool: r.autre_alcool ? String(r.autre_alcool).slice(0, 40) : null,
    region: r.region ? String(r.region).slice(0, 40) : null,
    corps: Math.max(1, Math.min(3, parseInt(r.corps, 10) || 2)),
    eviter_tanins: r.eviter_tanins !== false,
    eviter_aromatique: r.eviter_aromatique === true,
    resume: String(r.resume || '').slice(0, 200),
  };
  cacheAnalyse.set(cle, res);
  return res;
}

function noterRecette(wine, r) {
  const p = wine.profil || (wine.profil = profilerVin(wine));
  const t = wine.type;
  const veto = raison => ({ score: -100, plus: [], moins: [raison] });
  if (t === 'bulles') return veto('pas de bulles en cuisine');
  if (r.couleur === 'doux') { if (p.sucrosite < 2) return veto('la recette demande un vin doux'); }
  else {
    if (r.couleur && t !== r.couleur) return veto('pas la couleur de la recette');
    if (!r.couleur && t === 'rosé') return veto(null);
    if (p.sucrosite >= 1) return veto('trop sucré pour cette recette');
  }
  const plus = [], moins = [];
  let s = 40;
  const add = (v, raison) => { s += v; if (raison) (v >= 0 ? plus : moins).push(raison); };
  if (t === 'rouge') {
    if (p.tanins === 3) add(-20, 'trop tannique : il devient amer en réduisant');
    else if (p.tanins === 2 && r.eviter_tanins) add(-6, null);
    else if (p.tanins === 1) add(8, 'tanins souples, sans amertume à la cuisson');
    if (p.fruit >= 2) add(4, 'fruit qui parfume la sauce');
  }
  if (p.boise === 2) add(-15, 'boisé qui ressort à la cuisson');
  if (t === 'blanc') {
    if (p.aromatique === 3 && r.eviter_aromatique) add(-15, 'trop aromatique pour cette recette');
    if (p.fraicheur === 3) add(8, 'acidité utile en cuisine');
    if (p.oxydatif) add(-12, null);
  }
  const dc = Math.abs(p.corps - r.corps);
  add([10, 3, -8][dc], dc === 0 ? 'le bon corps pour la recette' : null);
  if (r.region && wine.region && String(wine.region).toLowerCase().includes(String(r.region).toLowerCase())) {
    add(18, 'vin de la région de la recette (' + wine.region + ')');
  }
  return { score: Math.round(s), plus, moins };
}

// ── Couleurs conseillées pour un plat (écran « Avez-vous une préférence ? ») ─
// Même calcul que la sélection : pour chaque couleur, les vins retenus dans le budget.
//   conseille : au moins 3 bons accords, au niveau des meilleurs toutes couleurs confondues
//   possible  : accord correct, sans être le meilleur choix
//   compromis : la couleur s'accorde mal avec le plat (la sélection passera en compromis)
function couleursConseillees(wines, plat, budget) {
  const res = {}, meilleurs = {};
  for (const c of ['rouge', 'blanc', 'rosé', 'bulles']) {
    const r = candidatsGuides(wines, { occasion: 'repas', budget, couleur: c, plat, featuredSet: new Set() });
    if (r.compromis) {
      // Compromis faute de références (ex. un seul moelleux sous 8 €) : si le meilleur vin de la
      // couleur est un excellent accord (80 et plus), la couleur reste « possible ».
      const meilleur = Math.max(...[...r.notes.values()].filter(n => n.wine.type === c).map(n => n.score), -Infinity);
      res[c] = meilleur >= 80 ? 'possible' : 'compromis';
      continue;
    }
    const scores = r.candidats.filter(w => w.type === c).map(w => r.notes.get(w.id).score).sort((a, b) => b - a);
    meilleurs[c] = scores.length >= 3 && scores[2] >= REGLAGES.seuilCompatible ? scores[0] : null;
    res[c] = 'possible';
  }
  const top = Math.max(...Object.values(meilleurs).filter(v => v !== null), -Infinity);
  Object.keys(meilleurs).forEach(c => { if (meilleurs[c] !== null && meilleurs[c] >= top - 10) res[c] = 'conseille'; });
  return res;
}

// ── Message factuel du parcours guidé (budget, douceur) ─────────────────────
// Écrit à partir des vins réellement retenus, pour ne jamais affirmer une chose fausse.
function messageFaits(vins, demande) {
  const liste = ws => ws.map(w => w.name).join(ws.length === 2 ? ' et ' : ', ');
  const verbe = (ws, un, plusieurs) => ws.length > 1 ? plusieurs : un;
  const b = demande.budget || { min: 0, max: Infinity };
  const phrases = [];
  if (demande.gout === 'rose_tendre') {
    const doux = vins.filter(w => (w.profil || profilerVin(w)).sucrosite >= 1);
    const secs = vins.filter(w => !doux.includes(w));
    if (doux.length && secs.length) phrases.push(liste(doux) + verbe(doux, ' est le seul rosé demi-sec', ' sont les seuls rosés demi-secs') + ' du rayon ; ' +
      liste(secs) + verbe(secs, ' est un rosé sec, choisi', ' sont des rosés secs, choisis') + ' pour son fruit gourmand.');
    if (doux.some(w => w.price < b.min)) phrases.push('Les rosés tendres sont des vins accessibles : ' + verbe(doux, 'il coûte', 'ils coûtent') + ' moins que votre budget.');
  } else {
    const dessous = vins.filter(w => w.price < b.min);
    const dessus = vins.filter(w => w.price > b.max);
    if (dessus.length) phrases.push('Peu de vins de ce style dans votre budget : ' + liste(dessus) + verbe(dessus, ' le dépasse', ' le dépassent') + '.');
    if (dessous.length) phrases.push(liste(dessous) + verbe(dessous, ' coûte', ' coûtent') + ' moins que votre budget : ce style est souvent plus accessible.');
  }
  return phrases.join(' ');
}

// ── Candidats du parcours guidé ─────────────────────────────────────────────
// demande = { occasion, budget:{min,max}, couleur, plat?, gout?, recette?, featuredSet }
function candidatsGuides(wines, demande) {
  const { occasion, budget, couleur } = demande;
  const featuredSet = demande.featuredSet || new Set();
  const ouvert = budget.max === Infinity;
  // Rosé tendre : les demi-secs sont tous d'entrée de gamme, on les accepte sous la tranche demandée
  const plancher = demande.gout === 'rose_tendre' ? 0 : budget.min;
  const dansBudget = w => w.price >= plancher && (ouvert ? w.price <= 110 : w.price <= budget.max);
  const couleurOk = w => !couleur || w.type === couleur;

  // La couleur choisie à l'écran compte comme une couleur imposée par le client (voir noterVin)
  const platNote = occasion === 'repas' && demande.plat
    ? Object.assign({}, demande.plat, { couleur_demandee: couleur || demande.plat.couleur_demandee || null }) : null;
  const noter = w => occasion === 'repas' ? noterVin(w, platNote)
    : occasion === 'cuisiner' ? noterRecette(w, demande.recette)
    : noterStyle(w, demande.gout || 'inconnu', occasion);

  let notes = wines.filter(w => dansBudget(w) && couleurOk(w))
    .map(w => Object.assign({ wine: w }, noter(w)))
    .filter(n => n.score > -99);

  // Couleur imposée mais (presque) rien d'acceptable dans cette couleur pour ce plat
  // (ex. rouge sur fruits de mer) : on garde les rares vins de la couleur qui passent
  // (rouges légers à servir frais) et on ajoute les meilleurs accords des autres couleurs.
  let compromis = null;
  // … seulement si la couleur s'accorde mal avec le plat : une couleur bien accordée mais
  // absente de la tranche (blanc sur foie gras à 50 € et plus, aucun blanc à ce prix) est
  // complétée plus bas par des vins de SA couleur moins chers. Avant, le client recevait
  // « du blanc se marie mal » et 3 champagnes (Super U, 18 nov. 2026).
  const couleurMalAccordee = () => wines
    .filter(w => w.type === couleur && w.price <= (ouvert ? Infinity : budget.max))
    .map(w => noter(w)).filter(n => n.score >= REGLAGES.seuilAcceptable).length < 3;
  if (occasion === 'repas' && couleur && notes.filter(n => n.score >= REGLAGES.seuilAcceptable).length < 3 && couleurMalAccordee()) {
    const autres = wines.filter(w => dansBudget(w) && w.type !== couleur)
      .map(w => Object.assign({ wine: w }, noter(w)))
      .filter(n => n.score >= REGLAGES.seuilCompatible)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
    if (autres.length) {
      compromis = { couleur };
      notes = notes.concat(autres);
    }
  }

  // Positionnement dans la tranche : cœur de tranche pour boire et offrir (haut de
  // tranche si le magasin a choisi la stratégie « panier moyen »), bas de tranche
  // pour cuisiner (pas besoin d'un grand vin dans la casserole).
  const commercial = demande.commercial || null;
  const strategie = commercial && commercial.strategie;
  const position = occasion === 'cuisiner' ? 0.25 : strategie === 'panier' ? 0.75 : 0.5;
  const ref = ouvert ? null : budget.min + (budget.max - budget.min) * position;
  const span = ouvert ? 1 : Math.max(1, budget.max - budget.min);
  const bonusCom = bonusStrategie(commercial, notes.map(n => n.wine));
  // Rotation (29 nov. 2026) : entre vins presque à égalité, un petit tirage au sort (moins de
  // REGLAGES.rotation points) change l'ordre d'une recherche à l'autre ; le rayon est mieux
  // exploré, et un vin nettement mieux accordé passe toujours devant.
  const alea = new Map();
  const rotation = n => { if (!alea.has(n.wine.id)) alea.set(n.wine.id, Math.random() * (demande.rotation != null ? demande.rotation : REGLAGES.rotation)); return alea.get(n.wine.id); };
  const val = n => n.score + (featuredSet.has(n.wine.id) ? 8 : 0) + ((compromis && n.wine.type === compromis.couleur) ? 30 : 0) +
    (ref === null ? 0 : Math.max(0, 1 - Math.abs(n.wine.price - ref) / span) * 8) + bonusCom(n.wine) + rotation(n);
  notes.sort((a, b) => val(b) - val(a));

  let retenus = vivier(notes, compromis ? compromis.couleur : null).slice(0, 14);

  // Diversité des prix (boire ou offrir) : le vivier contient toujours, s'ils existent,
  // une BELLE AFFAIRE (meilleur accord de la moitié basse de la tranche) et un vin bien
  // accordé du HAUT de la tranche, pour que le sommelier puisse varier ses 3 propositions.
  let belle = null;
  if (occasion !== 'cuisiner') {
    const hi = ouvert ? budget.min * 2 : budget.max;
    const b = choisirBelleAffaire(notes, budget.min, hi);
    if (b) { belle = b.wine; if (!retenus.includes(b)) retenus.push(b); }
    const hautes = notes.filter(n => n.wine.price >= budget.min + (hi - budget.min) * 0.75 && n.wine.price <= hi && n.score >= REGLAGES.seuilCompatible);
    if (hautes.length && !retenus.some(n => hautes.includes(n))) retenus.push([...hautes].sort((x, y) => y.score - x.score)[0]);
  }

  // Diversité de style (29 nov. 2026, demande d'Alexandre : « un blanc avec accord asiatique, il
  // faudrait aussi proposer un sec parmi les moelleux ») : quand le plat se prête aux deux styles
  // (sucré-salé, épicé, foie gras, bleu) et que le client n'a pas demandé de douceur précise,
  // le vivier contient le meilleur vin sec ET le meilleur vin avec de la douceur, et les 3 vins
  // proposés doivent comporter au moins un de chaque (voir stylesVaries dans selectionGuidee).
  let stylesVaries = false;
  const plat = demande.plat;
  if (occasion === 'repas' && plat && plat.sucrosite_demandee == null && plat.proteine !== 'dessert' &&
      (plat.sucre === 1 || plat.affinite_moelleux)) {
    const douceur = n => ((n.wine.profil || profilerVin(n.wine)).sucrosite || 0) >= 1;
    const bons = notes.filter(n => n.score >= REGLAGES.seuilAcceptable);
    const sec = bons.find(n => !douceur(n)), doux = bons.find(douceur);
    if (sec && doux) {
      stylesVaries = true;
      if (!retenus.some(n => !douceur(n))) retenus.push(sec);
      if (!retenus.some(douceur)) retenus.push(doux);
    }
  }

  // Filet de sécurité : jamais moins de 3 vins. Si la tranche est trop pauvre pour ce plat,
  // on prend les mieux accordés MOINS CHERS que la tranche (le client en est averti) :
  // on ne dépasse jamais le plafond du client.
  // Priorité aux vins proches du budget (au moins 70 % du minimum), classés par accord ;
  // au-delà, le plus proche du budget d'abord. Sans cela, « 50 € et plus » sur un rayon
  // qui n'a que 2 rouges à ce prix ajoutait le meilleur accord du rayon… à 7,88 €.
  let horsBudget = false;
  // Repas : des vins de la tranche sous le seuil acceptable ne comptent pas comme des
  // propositions (ex. bleu à 50 € et plus au Super U : Côte-Rôtie à 54 sur 100). On garde
  // les acceptables et le filet de sécurité complète avec de bons accords moins chers.
  // Seulement sans couleur choisie : une couleur imposée et mal accordée (blanc sur bœuf)
  // reste servie dans la tranche plutôt que par des vins bien moins chers.
  if (occasion === 'repas' && !couleur && !compromis && retenus.filter(n => n.score >= REGLAGES.seuilAcceptable).length < 3) {
    retenus = retenus.filter(n => n.score >= REGLAGES.seuilAcceptable);
  }
  if (retenus.length < 3) {
    const deja = new Set(notes.map(n => n.wine.id));
    const plafond = ouvert ? Infinity : budget.max;
    const cible = budget.min;
    const proche = n => n.wine.price >= cible * 0.7;
    const tries = wines
      .filter(w => !deja.has(w.id) && w.price <= plafond && (couleurOk(w) || compromis))
      .map(w => Object.assign({ wine: w }, noter(w)))
      .filter(n => n.score >= REGLAGES.seuilAcceptable)
      .sort((a, b) => (proche(b) - proche(a)) ||
        (proche(a) ? (b.score - a.score) || (Math.abs(a.wine.price - cible) - Math.abs(b.wine.price - cible))
                   : (Math.abs(a.wine.price - cible) - Math.abs(b.wine.price - cible)) || (b.score - a.score)));
    const k = 3 - retenus.length;
    const extra = tries.slice(0, k);
    // Au moins 2 places à compléter et la dernière loin du budget : elle revient au meilleur
    // accord du reste s'il est nettement meilleur (le plus cher des « accords idéaux » d'abord).
    // Ex. blanc sur foie gras à 50 € et plus au Super U : le Sauternes à 16,89 € plutôt qu'un
    // troisième blanc sec. Avec 1 seule place, rien ne change (cas du Larzac à 7,88 €).
    if (k >= 2 && extra.length === k && !proche(extra[k - 1])) {
      const palier = n => n.score >= 88 ? 0 : n.score >= 75 ? 1 : 2;
      const meilleur = tries.slice(k).filter(n => n.score >= REGLAGES.seuilCompatible)
        .sort((a, b) => (palier(a) - palier(b)) || (b.wine.price - a.wine.price))[0];
      if (meilleur && meilleur.score >= extra[k - 1].score + 10) extra[k - 1] = meilleur;
    }
    if (extra.length) {
      horsBudget = true;
      notes = notes.concat(extra);
      retenus = retenus.concat(extra);
    }
  }
  // Dernier repli (ex. apéritif « blanc doux » à moins de 8 €) : les vins de la couleur
  // demandée compatibles avec le goût, les plus proches du budget, d'abord sous le plafond ;
  // au-dessus seulement si le rayon n'a vraiment rien d'autre (jamais de liste vide).
  for (const plafondRepli of [ouvert ? Infinity : budget.max, Infinity]) {
    if (retenus.length >= 3) break;
    const deja = new Set(retenus.map(n => n.wine.id));
    const cible = ouvert ? budget.min : budget.max;
    const extra = wines
      .filter(w => !deja.has(w.id) && w.price <= plafondRepli && (couleurOk(w) || compromis))
      .map(w => Object.assign({ wine: w }, noter(w)))
      .filter(n => n.score > -99)
      .sort((a, b) => Math.abs(a.wine.price - cible) - Math.abs(b.wine.price - cible) || (b.score - a.score))
      .slice(0, 3 - retenus.length);
    if (extra.length) {
      horsBudget = true;
      notes = notes.concat(extra.filter(n => !notes.find(x => x.wine.id === n.wine.id)));
      retenus = retenus.concat(extra);
    }
  }
  // Recette sans couleur imposée (sauce, déglaçage) : on garde des rouges ET des blancs
  if (occasion === 'cuisiner' && !demande.recette.couleur && !couleur) {
    const rouges = notes.filter(n => n.wine.type === 'rouge').slice(0, 7);
    const blancs = notes.filter(n => n.wine.type === 'blanc').slice(0, 7);
    retenus = [];
    for (let i = 0; i < 7; i++) { if (rouges[i]) retenus.push(rouges[i]); if (blancs[i]) retenus.push(blancs[i]); }
  }

  let decouverte = null;
  if (occasion === 'repas' && demande.plat) {
    const d = Object.assign({}, demande.plat, { couleur_demandee: couleur || null });
    const dec = choisirDecouverte([...notes].sort((a, b) => b.score - a.score), d);
    if (dec) {
      decouverte = dec.wine;
      if (!retenus.find(n => n.wine.id === dec.wine.id)) retenus.push(dec);
    }
  }
  const sousBudget = plancher < budget.min && retenus.some(n => n.wine.price < budget.min);
  // Le filet de sécurité a pu remplacer le vivier : la diversité de style ne vaut que si les deux styles y sont
  if (stylesVaries) {
    const douceur = w => ((w.profil || profilerVin(w)).sucrosite || 0) >= 1;
    stylesVaries = retenus.some(n => douceur(n.wine)) && retenus.some(n => !douceur(n.wine));
  }
  return { candidats: retenus.map(n => n.wine), notes: new Map(notes.map(n => [n.wine.id, n])), decouverte, compromis, horsBudget, sousBudget, belle, stylesVaries };
}


// ═══════════════════════════════════════════════════════════════════════════
//  BRANCHEMENT DANS serveur.js
//  Tout le code du moteur vit ici : serveur.js ne contient que quelques
//  lignes d'appel (installées par maj-serveur.js), pour ne jamais écraser
//  le reste du serveur.
// ═══════════════════════════════════════════════════════════════════════════

// Appel court à Mistral qui renvoie seulement le texte (analyses en JSON)
async function appelMistral(callApi, config, messages) {
  const payload = JSON.stringify({
    model: config.model, max_tokens: 400, temperature: 0,
    response_format: { type: 'json_object' }, messages,
  });
  const raw = await callApi({
    hostname: 'api.mistral.ai', path: '/v1/chat/completions',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + config.apiKey,
      'Content-Length': Buffer.byteLength(payload),
    },
    payload,
  });
  const data = JSON.parse(raw);
  if (data.error || !data.choices) throw new Error((data.error && data.error.message) || data.message || 'réponse API inattendue');
  return data.choices[0].message.content;
}

// Chat (/sommelier) : si un plat est évoqué, renvoie { finalSystem, tierWines, available }.
// Renvoie null si aucun plat n'est évoqué ou si l'analyse échoue → le serveur
// garde alors son ancien tri par catégorie.
async function preparerSommelier(env) {
  const { messages, system, budget, featuredSet, catalogue, callApi, config } = env;
  if (!catalogue || !catalogue.length) return null;
  let plat;
  try { plat = await analyserPlat(messages, msgs => appelMistral(callApi, config, msgs)); }
  catch (e) { console.warn('⚠️  Analyse du plat impossible (' + e.message + ') → ancien tri par catégorie'); return null; }
  if (!plat || !plat.present) return null;
  console.log('🍽  Plat analysé:', decrirePlat(plat));

  const texteClient = messages.filter(m => m.role === 'user').map(m => m.content).join(' ');
  const c = construireCandidats(catalogue, plat, budget, featuredSet, texteClient, undefined, env.commercial);
  const tierWines = c.tierWines, available = c.available;
  if (c.decouverte) console.log('✨ Découverte proposée:', c.decouverte.name, '(' + c.decouverte.type + ')');
  const fmt = w => ligneCandidat(w, c.notes.get(w.id), featuredSet, c.decouverte);

  let inject = '\n\n>>> CONTRAINTES OBLIGATOIRES <<<';
  if (budget && tierWines && env.consigneBudget) {
    inject += env.consigneBudget(budget);
  } else if (budget && env.plafond && !c.horsBudget) {
    // Compromis de couleur (pas de paliers) : le plafond reste absolu
    inject += '\nBUDGET DU CLIENT : ' + budget.label + '. Ne dépasse JAMAIS ' + Math.round(env.plafond * 100) / 100 + '€.';
  }
  if (budget && c.horsBudget) {
    inject += '\nAUCUN vin adapté à ce plat dans le budget annoncé (' + budget.label + ') : dis-le honnêtement en une phrase, puis propose les plus proches ci-dessous en annonçant clairement leur prix.';
  }
  if (budget && c.sousBudget && !c.horsBudget) {
    inject += '\nPeu de vins adaptés dans ce budget : certains candidats coûtent MOINS que la fourchette du client. Dis-le simplement en une phrase et annonce leur prix exact.';
  }
  inject += consigneOrdre(env.commercial);
  inject += '\nPLAT DU CLIENT : ' + decrirePlat(plat) + (plat.resume ? '. ' + plat.resume : '');
  inject += '\nLes vins ci-dessous ont été présélectionnés pour leur accord avec CE plat : chaque ligne donne le profil du vin ' +
    'et les raisons de l\'accord. Appuie tes explications sur ces raisons et sur la recette réelle du client (sauce, cuisson, ' +
    'garniture), en mots simples. Ne parle jamais de « note » ni de score.';
  if (c.compromis) {
    const col = c.compromis.couleur;
    const nb = available.filter(w => w.type === col).length;
    console.log('⚖️  Compromis couleur :', col, '→', nb, 'vin(s) de cette couleur retenu(s)');
    inject += nb
      ? '\nLe client veut ' + ARTICLE[col] + ', qui s\'accorde mal avec ce plat. On respecte son choix : les ' + PLURIEL[col] + ' de la liste sont les seuls acceptables' + precisionCompromis(col) + '. Propose-en EXACTEMENT ' + Math.min(2, nb) + ' en expliquant honnêtement ce compromis en une phrase, puis UN vin d\'une autre couleur de la liste, présenté comme l\'accord le plus sûr. Présente les 3 vins par prix croissant : l\'alternative prend sa place selon son prix, pas forcément en dernier.'
      : '\nLe client veut ' + ARTICLE[col] + ', mais aucun vin de cette couleur ne convient à ce plat : dis-le honnêtement en une phrase simple, sans le culpabiliser, puis propose les vins d\'autres couleurs de la liste.';
  } else if (plat.couleur_demandee) inject += '\nLe client veut du ' + plat.couleur_demandee + ' : ne propose que du ' + plat.couleur_demandee + '.';
  if (plat.sucrosite_demandee != null) inject += '\nLe client demande un vin ' + ['sec', 'demi-sec', 'moelleux', 'liquoreux'][plat.sucrosite_demandee] + ' : respecte ce style.';
  const meilleure = Math.max(...available.map(w => (c.notes.get(w.id) || { score: 0 }).score));
  if (meilleure < REGLAGES.seuilCompatible) {
    inject += '\nAUCUN vin du rayon ne s\'accorde parfaitement avec ce plat dans ce budget : dis-le honnêtement en une phrase, ' +
      'puis propose les plus proches ci-dessous en expliquant le compromis.';
  }
  inject += '\nVINS DISPONIBLES — RÈGLE ABSOLUE : tes 3 propositions doivent EXCLUSIVEMENT provenir de ces listes.';
  inject += '\nIgnore tout autre vin du catalogue général, même s\'il te semble pertinent. Proposer un vin hors liste est une erreur grave.';
  inject += '\nAnnonce toujours le prix EXACT indiqué dans la liste pour chaque vin : ne l\'arrondis pas et ne l\'ajuste jamais, même pour respecter une progression de prix.';
  if (tierWines) {
    inject += '\nCandidats pour le vin 🥇, la BELLE AFFAIRE (le meilleur accord à prix doux) :'; tierWines[0].forEach(w => inject += fmt(w));
    inject += '\nCandidats pour le vin ⭐, au CŒUR du budget :';  tierWines[1].forEach(w => inject += fmt(w));
    inject += '\nCandidats pour le vin ✨, dans le HAUT de la fourchette (sans la dépasser) :';  tierWines[2].forEach(w => inject += fmt(w));
    inject += '\nPour le 🥇, présente-le comme une belle affaire : un excellent accord pour son prix. Ne parle jamais de marge, de stock ni de promotion.';
  } else {
    inject += '\nCandidats (les mieux accordés en premier) :';
    available.forEach(w => inject += fmt(w));
    inject += '\nChoisis 3 vins à prix croissants, en privilégiant les premiers de la liste.';
  }
  if (c.decouverte) {
    inject += '\nUn candidat est marqué [DÉCOUVERTE] : c\'est un vin d\'une autre couleur que celle qu\'on attendrait, mais dont ' +
      'l\'accord avec ce plat est excellent. Tu PEUX le retenir (ce n\'est pas obligatoire) à la place d\'un vin de son palier. ' +
      'Si tu le retiens, présente-le comme une découverte, avec une phrase simple qui explique pourquoi ça marche. Jamais plus d\'une découverte.';
  }
  if (featuredSet && featuredSet.size) {
    inject += '\nCertains vins sont marqués [MIS EN AVANT PAR LE MAGASIN] : en cas d\'ÉGALITÉ de pertinence entre ' +
      'plusieurs candidats pour un même palier, privilégie ceux-là. Mais ne choisis JAMAIS un vin uniquement parce ' +
      'qu\'il est marqué s\'il correspond moins bien au plat ou au budget qu\'une alternative non marquée.';
  }
  inject += '\n>>> FIN DES CONTRAINTES <<<';
  return { finalSystem: system + inject, tierWines, available };
}

// ── Parcours guidé « Je cherche un vin pour… » ────────────────────────────────
// Occasion (apéritif, repas, offrir, cuisiner) → vins notés par le moteur
// d'accords → le sommelier choisit 3 vins parmi les mieux notés et leur attribue un
// rôle (valeur sûre, coup de cœur, découverte), avec une raison courte.
const OCCASIONS = ['aperitif', 'repas', 'offrir', 'cuisiner'];

// ── Pertinence affichée au client ───────────────────────────────────────────
// Un libellé en mots, calculé à partir de la note d'accord (ou de style, ou de
// recette) : il qualifie l'accord avec LA recherche du client, jamais le vin en soi.
// Seuils tirés de la répartition réelle des notes sur le catalogue de démo
// (les 3 vins retenus : médiane autour de 80, 1 sur 10 au-dessus de 90).
function niveauAccord(score, occasion, gout) {
  const LIBELLES = {
    repas:    ['Accord idéal', 'Très bon accord', 'Bon accord', 'Accord délicat'],
    cuisiner: ['Idéal pour la recette', 'Très adapté à la recette', 'Adapté à la recette', 'Solution de dépannage'],
    gouts:    ['Tout à fait vos goûts', 'Très proche de vos goûts', 'Proche de vos goûts', 'Un pas de côté'],
    offrir:   ['Idéal à offrir', 'Très bon choix à offrir', 'Bon choix à offrir', 'Choix original'],
  };
  const l = occasion === 'repas' ? LIBELLES.repas
    : occasion === 'cuisiner' ? LIBELLES.cuisiner
    : occasion === 'offrir' && (!gout || gout === 'inconnu') ? LIBELLES.offrir
    : LIBELLES.gouts;
  return score >= 88 ? l[0] : score >= 75 ? l[1] : score >= 60 ? l[2] : l[3];
}

async function selectionGuidee(body, bracket, featuredSet, res, env) {
  const WINES_CATALOG = env.catalogue, callApi = env.callApi, CONFIG = env.config;
  const appelMistralTexte = msgs => appelMistral(callApi, CONFIG, msgs);
  const ACCORDS = module.exports;
  const occasion = OCCASIONS.includes(body.occasion) ? body.occasion : 'repas';
  const couleurs = ['rouge', 'blanc', 'rosé', 'bulles'];
  const demande = { occasion, budget: bracket, couleur: couleurs.includes(body.couleur) ? body.couleur : null, featuredSet, commercial: env.commercial };
  let contexte = '';

  if (occasion === 'repas') {
    let plat = null;
    if (body.platLibre) {
      try { plat = await ACCORDS.analyserPlat([{ role: 'user', content: 'Mon plat : ' + body.platLibre }], appelMistralTexte); }
      catch (e) { console.warn('⚠️  Analyse du plat impossible (' + e.message + ')'); }
    }
    if (!plat || !plat.present) plat = ACCORDS.platDepuisCategorie(body.pairing, body.detail);
    if (!plat) plat = ACCORDS.nettoyer({ present: true, plat: body.platLibre || 'un repas', corps: 2, intensite: 2 });
    if (plat.couleur_demandee && !demande.couleur) demande.couleur = plat.couleur_demandee;
    demande.plat = plat;
    console.log('🍽  Parcours guidé (repas):', ACCORDS.decrirePlat(plat));
    contexte = 'Le client cherche un vin pour ACCOMPAGNER UN REPAS. Son plat : ' + ACCORDS.decrirePlat(plat) +
      (plat.resume ? '. ' + plat.resume : '') + '. Chaque raison doit citer un élément concret du plat.';
  } else if (occasion === 'cuisiner') {
    let recette = body.recette && ACCORDS.RECETTES[body.recette];
    if (!recette && body.recetteLibre) {
      try { recette = await ACCORDS.analyserRecette(body.recetteLibre, appelMistralTexte); }
      catch (e) { console.warn('⚠️  Analyse de la recette impossible (' + e.message + ')'); }
    }
    if (!recette) recette = Object.assign({}, ACCORDS.RECETTES.sauce, { plat: body.recetteLibre || 'votre recette' });
    if (recette.contient_vin === false) {
      console.log('🍳 Recette sans vin :', recette.plat);
      return res.json({ ids: [], info: 'sansVin', plat: recette.plat });
    }
    demande.recette = recette;
    console.log('🍳 Parcours guidé (cuisiner):', recette.plat, recette.couleur ? '(' + recette.couleur + ')' : '');
    contexte = 'Le client cherche un vin POUR CUISINER : ' + recette.plat + '. ' + recette.resume + '. ' +
      'Chaque raison explique le rôle du vin dans la recette, en mots simples. Pas besoin d\'un grand vin pour cuisiner.' +
      (recette.autre_alcool ? ' ATTENTION : cette recette demande surtout du ' + recette.autre_alcool +
        ', qui n\'est pas au rayon vin : dis-le honnêtement dans "message" et présente ces vins comme la solution la plus proche.' : '');
  } else {
    const gout = ACCORDS.GOUTS[body.gout] ? body.gout : 'inconnu';
    demande.gout = gout;
    console.log('🥂 Parcours guidé (' + occasion + '):', ACCORDS.GOUTS[gout]);
    contexte = occasion === 'aperitif'
      ? 'Le client cherche un vin pour L\'APÉRITIF (un verre, avec ou sans grignotage). Ce qu\'il aime : ' + ACCORDS.GOUTS[gout] + '.'
      : 'Le client cherche une bouteille À OFFRIR. Goûts de la personne : ' + (gout === 'inconnu'
        ? 'inconnus. Vise des vins consensuels et reconnus, qui font plaisir sans prendre de risque.'
        : ACCORDS.GOUTS[gout] + '.');
  }

  const c = ACCORDS.candidatsGuides(WINES_CATALOG, demande);
  const candidates = c.candidats;
  // « 3 autres vins » : seulement s'il reste 3 vins qui répondent vraiment à la recherche.
  // Le moteur sortirait sinon de la tranche (filet de sécurité de la première sélection) :
  // le client garde alors les vins déjà proposés, avec un message. Même chose si la couleur
  // choisie n'a plus assez de vins (le compromis ferait entrer d'autres couleurs).
  const autres = Array.isArray(body.exclureIds) && body.exclureIds.length > 0;
  if (autres && (c.horsBudget || c.compromis || candidates.length < 3)) {
    console.log('🔁 Autres vins : plus assez de vins qui répondent à la recherche');
    return res.json({ ids: [], info: 'plusDAutres' });
  }
  let messageInfo = '';
  if (c.compromis) {
    const col = c.compromis.couleur;
    const nb = candidates.filter(w => w.type === col).length;
    console.log('⚖️  Compromis couleur :', col, '→', nb, 'vin(s) de cette couleur retenu(s)');
    contexte += nb
      ? ' ATTENTION : le client a demandé ' + ARTICLE[col] + ', qui s\'accorde mal avec ce plat. On respecte son choix : les ' + PLURIEL[col] + ' de la liste sont les seuls acceptables' + precisionCompromis(col) + '. Retiens-en EXACTEMENT ' + Math.min(2, nb) + ', et complète avec UN vin d\'une autre couleur, l\'accord le plus sûr, avec le rôle "decouverte".'
      : ' ATTENTION : le client a demandé ' + ARTICLE[col] + ', mais aucun vin de cette couleur ne convient à ce plat : choisis parmi les autres couleurs de la liste.';
    contexte += ' Dans "message", explique ce choix au client en une phrase simple et bienveillante.';
    messageInfo = nb
      ? (col === 'rouge'
        ? 'Avec ce plat, ' + ARTICLE[col] + ' doit rester très léger et servi bien frais : voici les plus adaptés, et en découverte, l\'accord le plus sûr.'
        : 'Peu de ' + PLURIEL[col] + ' de cette tranche conviennent à ce plat : voici les plus adaptés, et en découverte, l\'accord le plus sûr.')
      : 'Avec ce plat, ' + ARTICLE[col] + ' se marie mal : voici les accords les plus justes dans d\'autres couleurs.';
  }
  // Compromis : combien de vins de la couleur demandée dans les 3 (2, ou 1 s'il n'y en a qu'un)
  const nbGardes = c.compromis ? Math.min(2, candidates.filter(w => w.type === c.compromis.couleur).length) : 0;
  if (c.horsBudget) {
    contexte += ' Certains vins de la liste sont un peu hors de la tranche choisie, faute de mieux : si tu en retiens un, signale-le dans "message" en nommant le vin (jamais son ID).';
    // Le filet de sécurité descend sous la tranche (jamais au-dessus, sauf rayon vide) : on le dit
    const auDessus = candidates.some(w => bracket.max !== Infinity ? w.price > bracket.max : false);
    const precision = auDessus ? 'certains sont hors de votre budget.' : 'certains coûtent moins que votre budget.';
    if (!messageInfo) messageInfo = occasion === 'repas'
      ? (demande.couleur ? 'Peu de ' + PLURIEL[demande.couleur] + ' de cette tranche au rayon pour ce plat : ' : 'Peu de vins de cette tranche conviennent à ce plat : ') + precision
      : 'Peu de vins de ce style dans cette tranche : ' + precision;
  }
  if (c.sousBudget) {
    contexte += ' Les rosés tendres (demi-secs) sont des vins d\'entrée de gamme : certains vins de la liste coûtent moins que la tranche choisie. Retiens en priorité les demi-secs et dis-le simplement dans "message" en nommant les vins (jamais leur ID).';
    if (!messageInfo) messageInfo = 'Les rosés tendres sont des vins accessibles : certains coûtent moins que votre budget.';
  }
  if (c.decouverte) console.log('✨ Découverte possible:', c.decouverte.name, '(' + c.decouverte.type + ')');

  // Diversité de style : au moins un vin sec et un vin avec de la douceur parmi les 3
  const avecDouceur = w => ((w.profil || profilerVin(w)).sucrosite || 0) >= 1;
  const stylesOk = ws => !c.stylesVaries || (ws.some(avecDouceur) && ws.some(w => !avecDouceur(w)));
  if (c.stylesVaries) contexte += ' Ce plat se prête aux deux styles : parmi les 3 vins, retiens AU MOINS UN vin sec et AU MOINS UN vin avec de la douceur (demi-sec ou moelleux), pour laisser le choix au client.';
  // Diversité des régions (29 nov. 2026) : jamais 3 vins de la même région quand la liste en offre d'autres
  // (hors compromis de couleur et cuisine, où la liste est déjà contrainte)
  const regionsVariees = !c.compromis && occasion !== 'cuisiner' && new Set(candidates.map(regionDe)).size >= 2;
  const regionsOk = ws => !regionsVariees || new Set(ws.map(regionDe)).size >= 2;
  if (regionsVariees) contexte += ' Les 3 vins ne doivent PAS venir tous de la même région : au moins deux régions différentes.';

  // Repli sans IA : les 3 mieux notés, présentés à prix croissants
  // (compromis : les vins de la couleur demandée, puis le meilleur accord d'une autre couleur en découverte)
  let fallbackWines = candidates.slice(0, 3);
  let fallbackAutre = null;
  if (nbGardes) {
    const autres = candidates.filter(w => w.type !== c.compromis.couleur)
      .sort((a, b) => c.notes.get(b.id).score - c.notes.get(a.id).score);
    fallbackAutre = autres[0] || null;
    fallbackWines = candidates.filter(w => w.type === c.compromis.couleur).slice(0, nbGardes).concat(autres.slice(0, 3 - nbGardes));
  } else if (fallbackWines.length === 3 && !stylesOk(fallbackWines)) {
    // Les 3 premiers sont du même style : le troisième cède sa place au meilleur vin de l'autre style
    const manque = fallbackWines.every(avecDouceur) ? (w => !avecDouceur(w)) : avecDouceur;
    const autre = candidates.find(w => manque(w) && !fallbackWines.includes(w));
    if (autre) fallbackWines = fallbackWines.slice(0, 2).concat(autre);
  }
  if (!nbGardes && fallbackWines.length === 3 && !regionsOk(fallbackWines)) {
    // Même région pour les 3 : le troisième cède sa place au meilleur vin d'une autre région (même style s'il le faut)
    const autre = candidates.find(w => !fallbackWines.includes(w) && regionDe(w) !== regionDe(fallbackWines[0]) &&
      stylesOk(fallbackWines.slice(0, 2).concat(w)));
    if (autre) fallbackWines = fallbackWines.slice(0, 2).concat(autre);
  }
  fallbackWines.sort((a, b) => a.price - b.price);
  const fallbackIds = fallbackWines.map(w => w.id);
  const fallbackRoles = {};
  if (fallbackWines.length === 3) {
    const byScore = [...fallbackWines].sort((a, b) => c.notes.get(b.id).score - c.notes.get(a.id).score);
    if (fallbackAutre) byScore.push(byScore.splice(byScore.indexOf(fallbackAutre), 1)[0]);
    fallbackRoles[byScore[0].id] = 'coup_de_coeur';
    fallbackRoles[byScore[1].id] = 'valeur_sure';
    fallbackRoles[byScore[2].id] = 'decouverte';
  }
  // Raison écrite par le moteur d'accords (sans IA) : la plus parlante, en évitant
  // les raisons génériques (corps, intensité) si mieux existe
  const raisonMoteur = id => {
    const n = c.notes.get(id);
    const generiques = ['corps à la hauteur du plat', 'corps proche du plat', 'même intensité que le plat'];
    const r = n && (n.plus.find(x => !generiques.includes(x)) || n.plus[0]);
    return r ? r.charAt(0).toUpperCase() + r.slice(1) : null;
  };
  // Trois raisons différentes (29 nov. 2026 : « Sa douceur répond au sucré-salé » deux fois) :
  // une raison déjà donnée à un autre vin est remplacée par une autre raison du moteur propre à
  // ce vin, sinon par ce qui le distingue (cépage et région), sinon par ses notes de dégustation.
  const normRaison = t => sansAccent(t).replace(/[^a-z0-9]+/g, ' ').trim();
  const distinguer = (ids, raisons) => {
    const vues = new Set();
    ids.forEach(id => {
      const t = raisons[id];
      if (t && !vues.has(normRaison(t))) { vues.add(normRaison(t)); return; }
      const n = c.notes.get(id), w = WINES_CATALOG.find(x => x.id === id) || {};
      const propres = (n ? n.plus : []).map(r => r.charAt(0).toUpperCase() + r.slice(1));
      const cepage = w.grape ? String(w.grape).split(',')[0].trim() : '';
      const alt = propres.find(r => !vues.has(normRaison(r)) && !RAISON_CREUSE.test(r)) ||
        (cepage && w.region ? cepage + ', ' + w.region + ' : ' + String(w.tastingNotes || 'un autre profil').toLowerCase() : null) ||
        (w.tastingNotes ? String(w.tastingNotes) : null);
      if (alt && !vues.has(normRaison(alt))) { raisons[id] = alt; vues.add(normRaison(alt)); }
      else if (t) delete raisons[id];   // l'écran affiche alors les notes de dégustation
    });
    return raisons;
  };
  const fallbackReasons = {};
  fallbackWines.forEach(w => { const r = raisonMoteur(w.id); if (r) fallbackReasons[w.id] = r; });
  distinguer(fallbackIds, fallbackReasons);
  // Libellé de pertinence de chaque vin proposé (voir niveauAccord)
  const niveaux = ids => {
    const out = {};
    ids.forEach(id => { const n = c.notes.get(id); if (n) out[id] = niveauAccord(n.score, occasion, demande.gout); });
    return out;
  };
  if (candidates.length < 3) return res.json({ ids: fallbackIds, roles: fallbackRoles, reasons: fallbackReasons, message: messageInfo, niveaux: niveaux(fallbackIds) });

  const system = 'Tu es le sommelier de la borne WineSelect, dans un magasin (sans prénom). Ton sobre, pédagogique et factuel : ' +
    'tu n\'incites jamais à consommer davantage et ne présentes jamais l\'alcool comme festif.\n' +
    contexte + '\n' +
    (demande.couleur ? 'Le client a choisi : ' + demande.couleur + '.\n' : '') +
    'Budget choisi : ' + body.budget + '€.\n' +
    'Voici les vins présélectionnés pour lui (profil du vin et raisons de l\'accord) :' +
    candidates.map(w => ACCORDS.ligneCandidat(w, c.notes.get(w.id), featuredSet, c.decouverte, c.belle)).join('') +
    '\n\nChoisis EXACTEMENT 3 vins parmi ces IDs, de préférence parmi les mieux accordés, avec des profils ou des prix différents ' +
    'pour offrir un vrai choix, et des prix croissants du premier au troisième.\n' +
    (featuredSet.size ? 'En cas d\'ÉGALITÉ de pertinence, privilégie les vins [MIS EN AVANT PAR LE MAGASIN], mais jamais au détriment de l\'accord.\n' : '') +
    (consigneOrdre(demande.commercial) ? consigneOrdre(demande.commercial).slice(1) + '\n' : '') +
    'Attribue à CHAQUE vin un rôle, chacun utilisé UNE SEULE fois :\n' +
    '  - "valeur_sure" : vin fiable, typique, bon rapport qualité-prix, le choix sans surprise.\n' +
    '  - "coup_de_coeur" : le meilleur accord, ou le plus séduisant.\n' +
    '  - "decouverte" : parmi les trois, celui qui change le plus des deux autres (autre cépage, autre région ou autre style), quel que soit son prix. Ce rôle ne dit rien de la rareté du vin.' +
    (c.decouverte ? ' Le vin marqué [DÉCOUVERTE] est d\'une autre couleur que celle qu\'on attendrait, avec un excellent accord : ' +
      'tu peux le retenir pour ce rôle, sans obligation.' : '') + '\n' +
    (occasion !== 'cuisiner' ? 'Varie les prix dans la tranche : idéalement un vin au cœur de la tranche, un dans le haut de la tranche, et une belle affaire' +
      (c.belle ? ' (le vin marqué [BELLE AFFAIRE] : le meilleur accord à prix doux, qui fait souvent une bonne "valeur_sure")' : ' (un excellent accord à prix doux)') +
      ', sans jamais sacrifier l\'accord pour autant.\n' : '') +
    'Pour chaque vin, une raison courte (12 mots maximum), en français simple, sans jamais parler de note ni de score, et DIFFÉRENTE pour chacun des 3 vins (ce qui distingue ce vin des deux autres). ' +
    'Elle dit concrètement pourquoi CE vin convient à la demande (accord avec le plat, arômes, fraîcheur, tanins, corps, cépage), ' +
    'jamais pourquoi il a son rôle (le rôle est affiché à part). N\'emploie jamais « original », « originale », « atypique », « rare », ' +
    '« méconnu », « insolite », « surprenant » ni « inattendu », et ne présente jamais une appellation classique (Pouilly-Fumé, Sancerre, Chablis…) comme inhabituelle.\n' +
    (occasion === 'cuisiner'
      ? 'Dans "message", une phrase courte et utile sur la cuisson (par exemple : ce vin pourra aussi accompagner le plat à table).\n'
      : 'Laisse "message" vide, sauf information importante pour le client.\n') +
    'Réponds UNIQUEMENT en JSON, sans aucun texte avant ou après, sous cette forme exacte :\n' +
    '{"ids":[id1,id2,id3],"roles":{"id1":"valeur_sure|coup_de_coeur|decouverte","id2":"...","id3":"..."},' +
    '"reasons":{"id1":"...","id2":"...","id3":"..."},"message":""}';

  const askOnce = async (extra) => {
    const payload = JSON.stringify({
      model: CONFIG.model, max_tokens: 600, temperature: 0.4,
      messages: [{ role: 'system', content: system + (extra || '') }, { role: 'user', content: 'Choisis mes 3 vins.' }],
    });
    const raw = await callApi({
      hostname: 'api.mistral.ai', path: '/v1/chat/completions',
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
    // Mistral laisse parfois une virgule avant } ou ] : on la retire plutôt que de tout rejeter
    return JSON.parse((m ? m[0] : text).replace(/,\s*([}\]])/g, '$1'));
  };

  const candidateIds = new Set(candidates.map(w => w.id));
  const VALID_ROLES = new Set(['valeur_sure', 'coup_de_coeur', 'decouverte']);
  const validate = (p) => {
    if (!p || !Array.isArray(p.ids) || p.ids.length !== 3) return false;
    if (!p.ids.every(id => candidateIds.has(id))) return false;
    if (!p.roles || typeof p.roles !== 'object') return false;
    const r = p.ids.map(id => p.roles[id]);
    if (!(r.every(x => VALID_ROLES.has(x)) && new Set(r).size === 3)) return false;
    // Compromis couleur : la demande du client est respectée (2 vins de sa couleur, ou 1 s'il n'y en a qu'un)
    if (nbGardes) {
      const byId = new Map(candidates.map(w => [w.id, w]));
      if (p.ids.filter(id => byId.get(id).type === c.compromis.couleur).length !== nbGardes) return false;
    }
    // Diversité de style demandée : sinon, nouvelle demande avec la consigne de correction
    if (!stylesOk(p.ids.map(id => candidates.find(w => w.id === id)))) return false;
    if (!regionsOk(p.ids.map(id => candidates.find(w => w.id === id)))) return false;
    return true;
  };

  try {
    let parsed = await askOnce();
    if (!validate(parsed)) {
      console.warn('⚠️  Parcours guidé : réponse non conforme → retry correctif');
      parsed = await askOnce('\n\n>>> CORRECTION : choisis STRICTEMENT 3 IDs parmi la liste ci-dessus, et assigne les 3 rôles ' +
        '"valeur_sure"/"coup_de_coeur"/"decouverte" chacun une seule fois, dans le champ "roles".' +
        (nbGardes ? ' Retiens EXACTEMENT ' + nbGardes + ' ' + (nbGardes > 1 ? PLURIEL[c.compromis.couleur] : c.compromis.couleur) + ' de la liste, comme demandé par le client.' : '') +
        (c.stylesVaries ? ' Retiens au moins UN vin sec et au moins UN vin avec de la douceur (demi-sec ou moelleux).' : '') +
        (regionsVariees ? ' Les 3 vins ne doivent pas venir tous de la même région.' : '') + ' <<<');
    }
    if (!validate(parsed)) {
      console.warn('⚠️  Parcours guidé toujours non conforme → sélection automatique');
      return res.json({ ids: fallbackIds, roles: fallbackRoles, reasons: fallbackReasons, message: messageInfo, niveaux: niveaux(fallbackIds) });
    }
    console.log('✅ Parcours guidé →', parsed.ids.map(id => id + ':' + parsed.roles[id]).join(', '));
    // Les numéros internes (« ID:81 ») ne doivent jamais s'afficher : on les remplace par le nom du vin
    const sansIds = t => String(t)
      .replace(/\s*\([^()]*\bID\s*:?\s*\d+[^()]*\)/gi, '')          // « (ID:81 et ID:218) » : supprimé
      .replace(/\bID\s*:?\s*(\d+)/gi, (m, id) => {                   // « le vin ID:245 » : le nom du vin
        const w = WINES_CATALOG.find(x => x.id === Number(id));
        return w ? w.name : '';
      }).replace(/\s{2,}/g, ' ').replace(/\s+([,.])/g, '$1').trim();
    const reasons = {};
    // Raison creuse ou fausse (« origine originale », « Pouilly-Fumé, original pour la Loire ») :
    // remplacée par celle du moteur d'accords, sinon retirée (l'écran affiche alors les notes de dégustation).
    // Seul le texte change, jamais le vin choisi.
    Object.keys(parsed.reasons || {}).forEach(k => {
      let t = sansIds(parsed.reasons[k]);
      t = t.charAt(0).toUpperCase() + t.slice(1);   // l'IA commence parfois par une minuscule
      if (!RAISON_CREUSE.test(t)) { reasons[k] = t; return; }
      const r = raisonMoteur(Number(k));
      console.warn('⚠️  Raison creuse remplacée (' + k + ') : « ' + t + ' »' + (r ? ' → « ' + r + ' »' : ''));
      if (r) reasons[k] = r;
    });
    distinguer(parsed.ids, reasons);
    let message = (typeof parsed.message === 'string' && parsed.message.trim()) ? sansIds(parsed.message).slice(0, 220) : messageInfo;
    // Budget ou douceur : message écrit par le serveur à partir des vrais prix et profils
    // (l'IA s'y trompait : vin sec présenté comme demi-sec, prix « hors budget » qui ne l'était pas).
    if (!c.compromis && (c.horsBudget || c.sousBudget)) message = messageFaits(parsed.ids.map(id => WINES_CATALOG.find(w => w.id === id)).filter(Boolean), demande);
    return res.json({ ids: parsed.ids, roles: parsed.roles, reasons: reasons, message: message, niveaux: niveaux(parsed.ids) });
  } catch (e) {
    console.error('Erreur parcours guidé:', e.message, '→ sélection automatique');
    return res.json({ ids: fallbackIds, roles: fallbackRoles, reasons: fallbackReasons, message: messageInfo, niveaux: niveaux(fallbackIds) });
  }
}

module.exports = {
  STRATEGIES, bonusStrategie, consigneOrdre,
  analyserPlat, noterVin, choisirDecouverte, construireCandidats, ligneCandidat,
  decrireProfil, decrirePlat, nettoyer, REGLAGES, APPELLATIONS_RENOM, notorieteAppellation,
  platDepuisCategorie, noterStyle, noterRecette, analyserRecette, candidatsGuides, GOUTS, RECETTES,
  appelMistral, preparerSommelier, selectionGuidee, couleursConseillees, niveauAccord,
};
