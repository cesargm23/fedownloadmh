#!/bin/sh
set -eu

ROOT=$(cd "$(dirname "$0")" && pwd)
cd "$ROOT"

VERSION=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' manifest.json | head -n1)
[ -n "$VERSION" ] || VERSION=0.0
NAME=qr-scanner-api
OUT=dist
STAGE="$OUT/stage"

FILES="manifest.json background.js popup.html popup.css popup.js scanner.html scanner.css scanner.js vendor icons INSTALL.md"

rm -rf "$OUT"
mkdir -p "$STAGE"

for f in $FILES; do
  cp -R "$f" "$STAGE/"
done

# Clave estable (opcional): si hay openssl, genera key.pem y embebe la clave
# pública en el manifest del paquete para que el ID no dependa de la ruta.
if command -v openssl >/dev/null 2>&1; then
  if [ ! -f key.pem ]; then
    openssl genrsa 2048 > key.pem 2>/dev/null || rm -f key.pem
  fi
  if [ -f key.pem ]; then
    KEY=$(openssl rsa -in key.pem -pubout -outform DER 2>/dev/null \
      | { base64 -w0 2>/dev/null || base64 | tr -d '\n'; } || true)
    if [ -n "$KEY" ]; then
      awk -v key="$KEY" 'NR==1 { print; printf "  \"key\": \"%s\",\n", key; next } { print }' \
        "$STAGE/manifest.json" > "$STAGE/manifest.tmp"
      mv "$STAGE/manifest.tmp" "$STAGE/manifest.json"
      echo "ID estable: clave embebida en el manifest del paquete."
    fi
  fi
fi

PKG="$NAME-v$VERSION"

if command -v zip >/dev/null 2>&1; then
  (cd "$STAGE" && zip -qr "../$PKG.zip" .)
  echo "Generado: dist/$PKG.zip"
else
  (cd "$STAGE" && tar -czf "../$PKG.tar.gz" .)
  echo "Generado: dist/$PKG.tar.gz  (zip no disponible; usa tar/7-Zip para extraer)"
fi

rm -rf "$STAGE"
