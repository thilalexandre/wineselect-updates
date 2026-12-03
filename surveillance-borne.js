#!/usr/bin/env node
'use strict';

// ═══════════════════════════════════════════════════════════════════════════
//  SURVEILLANCE-BORNE.JS — relance le serveur de la borne s'il ne répond plus
//  (3 déc. 2026)
//
//  Constat : une tablette peut garder l'écran WineSelect affiché (et proposer
//  des vins avec son repli local) alors que son serveur (serveur.js) est arrêté
//  ou bloqué : plus de synchronisation, plus de mesures, et personne ne le voit.
//
//  Lancé en arrière-plan par serveur.js au démarrage (un seul à la fois : il
//  occupe le port local PORT_VERROU). Chaque minute, il interroge
//  http://localhost:3000/version. Après ECHECS_MAX échecs de suite :
//   • un programme occupe encore le port 3000 (serveur bloqué) : il est arrêté,
//     la fenêtre « Wine Select Serveur » d'INSTALLER.bat le relance (5 s) ;
//   • plus rien sur le port 3000 et plus de fenêtre serveur (fermée) : elle est
//     rouverte (INSTALLER.bat serveur).
//  Puis il attend PAUSE_APRES_RELANCE avant de recommencer à compter.
//  Journal : cache-central/surveillance.log (200 dernières lignes).
//  S'arrête de lui-même si ce fichier change (mise à jour) : le serveur relancé
//  démarre la nouvelle version.
//  Windows seulement ; jamais sur un poste de développement (serveur.js ne le lance pas).
// ═══════════════════════════════════════════════════════════════════════════

const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFile, spawn } = require('child_process');

const PORT_BORNE = 3000;
const PORT_VERROU = 3099;             // un seul surveillant à la fois
// Délais raccourcis par les tests seulement (WS_SURVEILLANCE_ACCELERE=1 : 1 s au lieu d'1 min).
const ECHELLE = process.env.WS_SURVEILLANCE_ACCELERE === '1' ? 1 / 60 : 1;
const INTERVALLE_MS = 60 * 1000 * ECHELLE;
const DELAI_REPONSE_MS = Math.max(2000, 15 * 1000 * ECHELLE);
const ECHECS_MAX = 3;                 // 3 minutes sans réponse
const PAUSE_APRES_RELANCE = 3 * 60 * 1000 * ECHELLE;
const TITRE_FENETRE = 'Wine Select Serveur - Ne pas fermer';   // titre donné à la fenêtre rouverte
const JOURNAL = path.join(__dirname, 'cache-central', 'surveillance.log');
const MOI = __filename;
const VERSION_FICHIER = (() => { try { return fs.statSync(MOI).mtimeMs; } catch (e) { return 0; } })();

function noter(texte) {
  const ligne = new Date().toLocaleString('fr-FR') + ' — ' + texte;
  try {
    fs.mkdirSync(path.dirname(JOURNAL), { recursive: true });
    const avant = fs.existsSync(JOURNAL) ? fs.readFileSync(JOURNAL, 'utf-8').split('\n').filter(Boolean) : [];
    fs.writeFileSync(JOURNAL, avant.concat([ligne]).slice(-200).join('\n') + '\n', 'utf-8');
  } catch (e) { /* le journal n'est jamais bloquant */ }
}
const commande = (cmd, args) => new Promise(ok => execFile(cmd, args, { windowsHide: true, timeout: 20000 }, (err, sortie) => ok(err ? '' : String(sortie))));

async function serveurRepond() {
  try {
    const r = await fetch('http://localhost:' + PORT_BORNE + '/version', { signal: AbortSignal.timeout(DELAI_REPONSE_MS) });
    return r.status === 200;
  } catch (e) { return false; }
}

// Programmes qui occupent le port 3000 (adresse locale « …:3000 », quelle que soit la langue de Windows).
// (Sans « -p TCP », qui omet l'IPv6 : Node écoute sur [::]:3000.)
async function pidsSurLePort() {
  const sortie = await commande('netstat', ['-aon']);
  const pids = new Set();
  for (const l of sortie.split(/\r?\n/)) {
    const c = l.trim().split(/\s+/);
    if (c.length >= 5 && /^TCP/i.test(c[0]) && new RegExp(':' + PORT_BORNE + '$').test(c[1]) && /^\d+$/.test(c[4]) && c[4] !== '0' && Number(c[4]) !== process.pid) pids.add(c[4]);
  }
  return [...pids];
}
// Fenêtre serveur d'INSTALLER.bat : reconnue à sa ligne de commande (« INSTALLER.bat" serveur »).
// Pas par son titre : sous Windows 11, tasklist ne donne pas le titre des fenêtres de commande.
async function fenetreServeurOuverte() {
  const sortie = await commande('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" | ForEach-Object { $_.CommandLine }"]);
  return /INSTALLER\.bat"?\s+serveur/i.test(sortie);
}

async function relancer() {
  const pids = await pidsSurLePort();
  if (pids.length) {
    noter('serveur sans réponse depuis ' + ECHECS_MAX + ' min : arrêt du programme bloqué (' + pids.join(', ') + '), la fenêtre serveur le relance.');
    // Sans /T : la surveillance est elle-même lancée par le serveur, elle s'arrêterait avec lui.
    for (const pid of pids) await commande('taskkill', ['/PID', pid, '/F']);
    // Fenêtre serveur fermée entre-temps : personne ne relancerait.
    await new Promise(r => setTimeout(r, 10000 * ECHELLE + 500));
    if (await serveurRepond() || await fenetreServeurOuverte()) return;
  } else if (await fenetreServeurOuverte()) {
    noter('serveur arrêté, fenêtre serveur ouverte : elle le relance d\'elle-même.');
    return;
  }
  if (!fs.existsSync(path.join(__dirname, 'INSTALLER.bat'))) { noter('INSTALLER.bat introuvable : relance impossible.'); return; }
  noter('serveur arrêté et fenêtre serveur fermée : réouverture (INSTALLER.bat serveur).');
  // Chemin complet (même forme qu'INSTALLER.bat) : un Windows réglé pour ne pas
  // chercher les programmes dans le dossier courant ne trouverait pas « INSTALLER.bat ».
  spawn('cmd.exe', ['/c', 'start', '"' + TITRE_FENETRE + '"', '/min', 'cmd', '/c', '""' + path.join(__dirname, 'INSTALLER.bat') + '" serveur"'], {
    cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
  }).unref();
}

async function boucle() {
  let echecs = 0;
  let pauseJusqua = Date.now() + PAUSE_APRES_RELANCE; // le serveur vient de démarrer
  for (;;) {
    await new Promise(r => setTimeout(r, INTERVALLE_MS));
    // Nouvelle version de ce fichier : on laisse la place (le serveur la relancera).
    try { if (fs.statSync(MOI).mtimeMs !== VERSION_FICHIER) { noter('nouvelle version de la surveillance : arrêt de l\'ancienne.'); process.exit(0); } } catch (e) {}
    if (Date.now() < pauseJusqua) continue;
    if (await serveurRepond()) { echecs = 0; continue; }
    echecs++;
    if (echecs < ECHECS_MAX) continue;
    echecs = 0;
    try { await relancer(); } catch (e) { noter('relance impossible : ' + e.message); }
    pauseJusqua = Date.now() + PAUSE_APRES_RELANCE;
  }
}

// Verrou : si le port est déjà pris, un surveillant tourne déjà.
const verrou = net.createServer();
verrou.once('error', () => process.exit(0));
verrou.listen(PORT_VERROU, '127.0.0.1', () => {
  noter('surveillance démarrée (PID ' + process.pid + ').');
  boucle();
});
