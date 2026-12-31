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
ECART=0
for f in index.js calls.js matching.js screening.js; do
  tr -d '\r' < "$TMP/src/$f" > "$TMP/en-ligne"
  # Version du dépôt la plus proche du code en ligne (0 ligne d'écart = identique)
  MEILLEUR=999999; VERSION=""
  for c in $(git log --all --format=%h -- "functions/$f"); do
    git show "$c:functions/$f" 2>/dev/null | tr -d '\r' > "$TMP/depot" || continue
    N=$(diff "$TMP/depot" "$TMP/en-ligne" | grep -c '^[<>]' || true)
    if [ "$N" -lt "$MEILLEUR" ]; then MEILLEUR=$N; VERSION=$c; cp "$TMP/depot" "$TMP/proche"; fi
    [ "$N" -eq 0 ] && break
  done
  echo "    $f : version $VERSION du $(git log -1 --format=%cs "$VERSION"), $MEILLEUR ligne(s) d'écart"
  if [ "$MEILLEUR" -ne 0 ]; then ECART=1; diff "$TMP/proche" "$TMP/en-ligne" | head -40 || true; fi
done
if [ "$ECART" -ne 0 ]; then echo "ARRÊT : le code en ligne contient des lignes absentes du dépôt (< dépôt, > en ligne)."; exit 1; fi

if [ "${1:-}" = "--verifier" ]; then echo "VERIFICATION OK, rien n'a été déployé"; exit 0; fi

echo "3/3 Déploiement"
npm ci --prefix functions --no-audit --no-fund --loglevel=error
npx --yes firebase-tools@15 deploy --only functions --project "$PROJET" --non-interactive
echo "DEPLOIEMENT TERMINE"
