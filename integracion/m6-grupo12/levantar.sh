#!/usr/bin/env bash
# Atajo para Linux/macOS/Git Bash: la lógica está en levantar.mjs (Node puro, también
# funciona en Windows). Uso: integracion/m6-grupo12/levantar.sh [levantar|estado|logs [svc]|bajar]
set -euo pipefail
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/levantar.mjs" "$@"
