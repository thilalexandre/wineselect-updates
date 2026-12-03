// Vérifie automatiquement si une nouvelle version de WineSelect.html et
// serveur.js est disponible sur GitHub, et les remplace si besoin.
//
// À lancer AVANT de démarrer le serveur (voir instructions d'intégration
// dans INSTALLER.bat, section plus bas).
//
// Usage : node check-update.js

const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const FILES = [
  // Bibliothèques et polices de l'écran (octobre 2026), servies par la borne
  // pour qu'elle démarre sans Internet. Fichiers figés : pas de sauvegarde .bak.
  {
    name: 'vendor/react.production.min.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/react.production.min.js',
    minLength: 5000,
    checkSyntax: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/react-dom.production.min.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/react-dom.production.min.js',
    minLength: 50000,
    checkSyntax: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/babel.min.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/babel.min.js',
    minLength: 1000000,
    checkSyntax: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices.css',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices.css',
    minLength: 500,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/cormorant-garamond-latin-400-italic.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/cormorant-garamond-latin-400-italic.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/cormorant-garamond-latin-400-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/cormorant-garamond-latin-400-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/cormorant-garamond-latin-500-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/cormorant-garamond-latin-500-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/cormorant-garamond-latin-600-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/cormorant-garamond-latin-600-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/cormorant-garamond-latin-700-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/cormorant-garamond-latin-700-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/montserrat-latin-400-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/montserrat-latin-400-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/montserrat-latin-500-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/montserrat-latin-500-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/montserrat-latin-600-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/montserrat-latin-600-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/polices/montserrat-latin-700-normal.woff2',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/polices/montserrat-latin-700-normal.woff2',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/LICENCES.txt',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/LICENCES.txt',
    minLength: 1000,
    sansSauvegarde: true,
  },
  // Photos culinaires des accords et du Menu de Noël (Unsplash, licence libre)
  {
    name: 'vendor/accords/asiatique.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/asiatique.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/barbecue.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/barbecue.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/buche.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/buche.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/chapon.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/chapon.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/charcuterie.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/charcuterie.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/dessert.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/dessert.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/foiegras.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/foiegras.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/fromage.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/fromage.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/fruits-de-mer.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/fruits-de-mer.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/huitres.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/huitres.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/mediterraneen.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/mediterraneen.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/noel.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/noel.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/poisson.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/poisson.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/saumon.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/saumon.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/stjacques.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/stjacques.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/viande.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/viande.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/volaille.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/volaille.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/viande-blanche.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/viande-blanche.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  // Photos de l'écran « Je cherche un vin pour… » en portrait (Unsplash, licence libre)
  {
    name: 'vendor/accords/occasion-aperitif.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/occasion-aperitif.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/occasion-repas.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/occasion-repas.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/occasion-offrir.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/occasion-offrir.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/occasion-cuisiner.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/occasion-cuisiner.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  // Images de l'écran du type de vin en portrait (créées avec Gemini, même prise de vue pour les quatre)
  {
    name: 'vendor/accords/couleur-rouge.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/couleur-rouge.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/couleur-blanc.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/couleur-blanc.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/couleur-rose.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/couleur-rose.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/couleur-bulles.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/couleur-bulles.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  // Image de l'accueil en portrait (quatre verres, même série)
  {
    name: 'vendor/accords/accueil-verres.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/accueil-verres.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  // Goûts et précisions du plat en photos (tablette debout, 29/11/2026 ; créées avec Gemini, même série que les verres)
  {
    name: 'vendor/accords/gout-blanc-aromatique.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-blanc-aromatique.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-blanc-beurre.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-blanc-beurre.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-blanc-moelleux.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-blanc-moelleux.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-blanc-vif.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-blanc-vif.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-bulles-douces.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-bulles-douces.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-bulles-fruitees.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-bulles-fruitees.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-bulles-vineuses.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-bulles-vineuses.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-bulles-vives.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-bulles-vives.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rose-fruite.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rose-fruite.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rose-pale.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rose-pale.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rose-tendre.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rose-tendre.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rose-vineux.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rose-vineux.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rouge-leger.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rouge-leger.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rouge-puissant.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rouge-puissant.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/gout-rouge-rond.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/gout-rouge-rond.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fromage-bleu.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fromage-bleu.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fromage-dure.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fromage-dure.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fromage-fondu.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fromage-fondu.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fromage-plateau.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fromage-plateau.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fromage-frais.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fromage-frais.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fromage-molle.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fromage-molle.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fruits-de-mer-cru.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fruits-de-mer-cru.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-fruits-de-mer-cuit.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-fruits-de-mer-cuit.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-poisson-cru.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-poisson-cru.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-poisson-grille.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-poisson-grille.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-poisson-sauce.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-poisson-sauce.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-viande-agneau.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-viande-agneau.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-viande-blanche-porc.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-viande-blanche-porc.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-viande-blanche-veau.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-viande-blanche-veau.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-viande-boeuf.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-viande-boeuf.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-viande-canard.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-viande-canard.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-viande-gibier.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-viande-gibier.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-volaille-dinde.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-volaille-dinde.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'vendor/accords/prep-volaille-poulet.webp',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/vendor/accords/prep-volaille-poulet.webp',
    minLength: 5000,
    binaire: true,
    sansSauvegarde: true,
  },
  {
    name: 'WineSelect.html',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/WineSelect.html',
    minLength: 50000, // garde-fou : un téléchargement vide/coupé ne doit jamais écraser le fichier local
  },
  // Logique du sommelier (octobre 2026), chargée par serveur.js : placée AVANT
  // lui, pour qu'un serveur.js neuf ne démarre jamais sans elle.
  {
    name: 'sommelier.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/sommelier.js',
    minLength: 5000,
    checkSyntax: true,
  },
  {
    name: 'serveur.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/serveur.js',
    minLength: 1000,
    checkSyntax: true, // fichier exécutable : on vérifie qu'il est syntaxiquement valide avant de l'appliquer
  },
  // Surveillance (3 déc. 2026) : lancée par serveur.js, relance le serveur s'il ne répond plus.
  {
    name: 'surveillance-borne.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/surveillance-borne.js',
    minLength: 1000,
    checkSyntax: true,
  },
  // Moteur d'accords (septembre 2026) : chargés par serveur.js. S'ils manquent,
  // le serveur fonctionne quand même, avec l'ancien tri par catégorie.
  {
    name: 'accords.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/accords.js',
    minLength: 5000,
    checkSyntax: true,
  },
  {
    name: 'profils-reference.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/profils-reference.js',
    minLength: 5000,
    checkSyntax: true,
  },
  // Ce script se met à jour lui-même (la nouvelle version sert au prochain démarrage).
  {
    name: 'check-update.js',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/check-update.js',
    minLength: 3000,
    checkSyntax: true,
  },
  // Démarrage de la borne (octobre 2026). Jamais remplacé sur place : Windows lit
  // un .bat au fil de son exécution, et INSTALLER.bat tourne pendant cette
  // vérification. On dépose INSTALLER.bat.nouveau, qu'INSTALLER.bat met en place
  // lui-même juste après. Les marqueurs garantissent que la nouvelle version
  // sait encore se mettre à jour et relancer le serveur.
  {
    name: 'INSTALLER.bat',
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/INSTALLER.bat',
    minLength: 2000,
    enAttente: true,
    marqueurs: ['@echo off', 'INSTALLER.bat.nouveau', ':boucleServeur', 'check-update.js'],
  },
  // Catalogue de démonstration : installé comme wines-data.js UNIQUEMENT si la
  // borne tourne déjà sur la démo (ou n'a pas encore de catalogue). Le catalogue
  // d'un magasin (sans la mention de démonstration) n'est jamais écrasé.
  {
    name: 'wines-data-demo.js',
    cible: 'wines-data.js',
    seulementDemo: true,
    url: 'https://raw.githubusercontent.com/thilalexandre/wineselect-updates/refs/heads/main/wines-data-demo.js',
    minLength: 100000,
    checkSyntax: true,
  },
];

// Note : le catalogue d'un magasin (wines-data.js) n'est jamais publié ni écrasé
// par une mise à jour générique poussée à toutes les bornes. Seul le catalogue
// de démonstration circule, et seulement vers les bornes en démo.
const MARQUE_DEMO = 'Catalogue de DÉMONSTRATION';

function fetchUrl(url, redirectsLeft = 5, binaire = false) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'WineSelect-Updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        fetchUrl(res.headers.location, redirectsLeft - 1, binaire).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      // Polices (binaires) : octets bruts. Textes : UTF-8, sans couper un accent entre deux paquets.
      if (binaire) {
        const morceaux = [];
        res.on('data', (chunk) => { morceaux.push(chunk); });
        res.on('end', () => resolve(Buffer.concat(morceaux)));
        return;
      }
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

function hash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function checkAndUpdate(file) {
  const localPath = path.join(__dirname, file.cible || file.name);

  if (file.seulementDemo && fs.existsSync(localPath) &&
      !fs.readFileSync(localPath, 'utf-8').slice(0, 300).includes(MARQUE_DEMO)) {
    console.log('✓ ' + path.basename(localPath) + ' : catalogue du magasin, jamais remplacé automatiquement.');
    return;
  }

  let remoteContent;
  try {
    remoteContent = await fetchUrl(file.url, 5, !!file.binaire);
  } catch (e) {
    console.log('⚠️  ' + file.name + ' : vérification impossible (' + e.message + '). On garde la version locale.');
    return;
  }

  if (!remoteContent || remoteContent.length < file.minLength) {
    console.log('⚠️  ' + file.name + ' : le fichier distant semble incomplet. On garde la version locale par sécurité.');
    return;
  }
  if (file.seulementDemo && !remoteContent.slice(0, 300).includes(MARQUE_DEMO)) {
    console.log('⚠️  ' + file.name + ' : le fichier distant n\'est pas un catalogue de démonstration. Ignoré par sécurité.');
    return;
  }
  if (file.enAttente) return preparerRemplacement(file, localPath, remoteContent);

  let localContent = null;
  try {
    localContent = file.binaire ? fs.readFileSync(localPath) : fs.readFileSync(localPath, 'utf-8');
  } catch (e) {
    // Pas de fichier local — première installation, on écrit directement plus bas.
  }

  if (localContent !== null && hash(localContent) === hash(remoteContent)) {
    console.log('✓ ' + file.name + ' déjà à jour.');
    return;
  }

  fs.mkdirSync(path.dirname(localPath), { recursive: true }); // ex. vendor/ : avant la vérification de syntaxe
  if (file.checkSyntax) {
    // Le fichier de vérification doit finir par .js : depuis Node 22/24,
    // « node --check » refuse une extension inconnue (ex. .tmp-check).
    const tmpPath = localPath + '.tmp-check.js';
    try {
      fs.writeFileSync(tmpPath, remoteContent, 'utf-8');
      execFileSync(process.execPath, ['--check', tmpPath]);
    } catch (e) {
      console.log('⚠️  ' + file.name + ' : le fichier téléchargé contient une erreur de syntaxe (' + e.message.split('\n')[0] + ').');
      console.log('   Mise à jour ANNULÉE par sécurité — on garde la version locale actuelle.');
      try { fs.unlinkSync(tmpPath); } catch (e2) {}
      return;
    }
    try { fs.unlinkSync(tmpPath); } catch (e2) {}
  }

  if (localContent !== null && !file.sansSauvegarde) {
    const backupPath = localPath + '.bak-' + Date.now();
    fs.copyFileSync(localPath, backupPath);
    cleanOldBackups(file.name, 5);
  }
  fs.mkdirSync(path.dirname(localPath), { recursive: true }); // ex. vendor/polices/
  // Écriture atomique : un fichier à moitié écrit (borne éteinte) ne casse jamais l'écran.
  fs.writeFileSync(localPath + '.tmp', remoteContent, file.binaire ? undefined : 'utf-8');
  fs.renameSync(localPath + '.tmp', localPath);
  console.log('⬆️  ' + file.name + ' mis à jour depuis GitHub.');
}

// Fichier en cours d'utilisation (INSTALLER.bat) : la nouvelle version est déposée
// à côté (<nom>.nouveau) ; c'est le fichier lui-même qui se remplace ensuite.
function preparerRemplacement(file, localPath, contenu) {
  const attente = localPath + '.nouveau';
  // Fins de ligne Windows obligatoires : sans elles, un .bat saute mal vers ses étiquettes.
  contenu = contenu.replace(/\r?\n/g, '\r\n');
  const manquants = (file.marqueurs || []).filter(m => !contenu.includes(m));
  if (manquants.length) {
    console.log('⚠️  ' + file.name + ' : le fichier distant ne contient pas ' + manquants.join(', ') + '. On garde la version locale par sécurité.');
    return;
  }
  let localContent = null;
  try { localContent = fs.readFileSync(localPath, 'utf-8'); } catch (e) {}
  if (localContent !== null && hash(localContent) === hash(contenu)) {
    try { fs.unlinkSync(attente); } catch (e) {} // reste d'une mise en place manquée
    console.log('✓ ' + file.name + ' déjà à jour.');
    return;
  }
  fs.writeFileSync(attente + '.tmp', contenu, 'utf-8');
  fs.renameSync(attente + '.tmp', attente);
  console.log('⬆️  ' + file.name + ' : nouvelle version téléchargée, mise en place juste après.');
}

// Ne garde que les N sauvegardes .bak-<timestamp> les plus récentes pour ce
// fichier, pour éviter qu'elles s'accumulent indéfiniment au fil des mises
// à jour (des mois de démarrages quotidiens = des dizaines de fichiers).
function cleanOldBackups(fileName, keep) {
  try {
    const prefix = fileName + '.bak-';
    const backups = fs.readdirSync(__dirname)
      .filter(f => f.startsWith(prefix))
      .sort(); // le timestamp dans le nom trie déjà du plus ancien au plus récent
    const toDelete = backups.slice(0, Math.max(0, backups.length - keep));
    for (const f of toDelete) {
      try { fs.unlinkSync(path.join(__dirname, f)); } catch (e) {}
    }
  } catch (e) {}
}

async function main() {
  console.log('🔍 Vérification des mises à jour Wine Select...');
  for (const file of FILES) {
    await checkAndUpdate(file);
  }
  checkWinesDataPresent();
  console.log('✓ Vérification terminée.\n');
}

// wines-data.js est le catalogue de CE magasin — il n'est jamais téléchargé
// automatiquement (voir commentaire sur FILES plus haut). S'il manque, la
// borne démarrera avec un catalogue vide sans que ce soit évident : on
// avertit clairement ici pour éviter une découverte en pleine démo.
function checkWinesDataPresent() {
  // Borne connectée au serveur central : le catalogue vient de lui, pas de ce fichier.
  if (fs.existsSync(path.join(__dirname, 'borne-jeton.txt'))) return;
  const p = path.join(__dirname, 'wines-data.js');
  if (!fs.existsSync(p)) {
    console.log('');
    console.log('❌ wines-data.js est introuvable dans ce dossier !');
    console.log('   Sans ce fichier, la borne démarrera avec un catalogue VIDE.');
    console.log('   Copie le fichier wines-data.js de ce magasin à côté de serveur.js avant de continuer.');
    console.log('');
  }
}

main().catch((e) => {
  console.error('⚠️  Erreur inattendue lors de la vérification des mises à jour:', e.message);
  console.error('   Démarrage avec la version locale actuelle.');
});
