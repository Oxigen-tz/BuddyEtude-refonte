#!/usr/bin/env bash
# Déploie les Cloud Functions depuis Google Cloud Shell, sans le PC de développement.
#   1. reprend les réglages (non secrets) des fonctions en ligne : le fichier .env n'est pas versionné ;
#   2. s'arrête si le code en ligne ne correspond à aucune version du dépôt (travail jamais poussé) ;
#   3. déploie. Aucune fonction n'est supprimée.
# Vérifier sans déployer : bash scripts/deployer-fonctions.sh --verifier
set -euo pipefail
cd "$(dirname "$0")/.."
PROJET=buddyetude
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "1/3 Réglages des fonctions en ligne"
gcloud functions describe deliverMail --v2 --region europe-west1 --project "$PROJET" --format=json > "$TMP/fn.json"
jq -r '(.serviceConfig.environmentVariables // {}) | to_entries[]
  | select(.key | IN("APP_URL", "SMTP_HOST", "SMTP_USER", "MAIL_FROM")) | "\(.key)=\(.value | @json)"' \
  "$TMP/fn.json" > "functions/.env.$PROJET"
grep -q '^SMTP_USER=' "functions/.env.$PROJET" || { echo "ARRÊT : SMTP_USER introuvable, les e-mails ne partiraient plus."; exit 1; }
echo "    repris : $(cut -d= -f1 "functions/.env.$PROJET" | xargs)"

echo "2/3 Comparaison du code en ligne avec le dépôt"
SRC=$(jq -r '.buildConfig.source.storageSource | "gs://\(.bucket)/\(.object)"' "$TMP/fn.json")
gcloud storage cp "$SRC" "$TMP/src.zip" > /dev/null 2>&1
unzip -qo "$TMP/src.zip" -d "$TMP/src"
for f in index.js calls.js matching.js screening.js; do
  EMPREINTE=$(tr -d '\r' < "$TMP/src/$f" | git hash-object --stdin)
  if git log --all --format= --raw --no-abbrev -- "functions/$f" | grep -q "$EMPREINTE"; then
    echo "    $f : connu du dépôt"
  else
    echo "ARRÊT : $f en ligne n'existe dans aucune version du dépôt."; exit 1
  fi
done

if [ "${1:-}" = "--verifier" ]; then echo "VERIFICATION OK, rien n'a été déployé"; exit 0; fi

echo "3/3 Déploiement"
npm ci --prefix functions --no-audit --no-fund --loglevel=error
npx --yes firebase-tools@15 deploy --only functions --project "$PROJET" --non-interactive
echo "DEPLOIEMENT TERMINE"
