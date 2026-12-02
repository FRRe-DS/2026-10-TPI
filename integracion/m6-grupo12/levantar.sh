#!/usr/bin/env bash
# Levanta M8 (Grupo 10) junto con el M6 real (Grupo 12) en esta máquina.
#
# Uso (desde cualquier carpeta):
#   integracion/m6-grupo12/levantar.sh            # clona/actualiza M6 y levanta todo
#   integracion/m6-grupo12/levantar.sh estado     # estado de los contenedores
#   integracion/m6-grupo12/levantar.sh logs [svc] # logs (por ejemplo: m6-backend, backend)
#   integracion/m6-grupo12/levantar.sh bajar      # detiene todo (conserva los datos)
#
# Variables opcionales:
#   M6_REF         commit o rama de FRRe-DS/2026-12-TPI (por defecto, el probado)
#   POSTGRES_PORT  puerto de la base de M8 en el host (5433 si ya tenés un Postgres en 5432)
#   KEYCLOAK_PORT  puerto de Keycloak en el host (8081)
#   M6_PORT        puerto de la API de M6 en el host (3006)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIR="$ROOT/integracion/m6-grupo12"
REPO="$DIR/.m6-repo"
M6_REPO_URL="https://github.com/FRRe-DS/2026-12-TPI.git"
# Último commit de M6 verificado con este entorno
M6_REF="${M6_REF:-e6c8e39}"

SERVICES=(postgres redis rabbitmq mailpit backend frontend keycloak keycloak-config m6-db m6-backend)
compose=(docker compose -f "$ROOT/docker-compose.yml" -f "$DIR/docker-compose.yml")

preparar_m6() {
  if [ ! -d "$REPO/.git" ]; then
    echo "→ Clonando M6 del Grupo 12 en $REPO"
    git clone --quiet "$M6_REPO_URL" "$REPO"
  fi
  # Sin internet (aula) sigue funcionando si el commit ya está descargado.
  if ! git -C "$REPO" cat-file -e "${M6_REF}^{commit}" 2>/dev/null; then
    git -C "$REPO" fetch --quiet origin
  fi
  git -C "$REPO" checkout --quiet --detach "$M6_REF"
  echo "→ M6 en el commit $(git -C "$REPO" rev-parse --short HEAD)"

  # El secreto del cliente grupo-12 es público en el realm del repo de M6 (solo desarrollo).
  M6_AUTH_CLIENT_SECRET="$(node -e '
    const realm = require(process.argv[1]);
    const client = realm.clients.find((c) => c.clientId === "grupo-12");
    if (!client || !client.secret) process.exit(1);
    console.log(client.secret);
  ' "$REPO/keycloak/realm-config/ds-2026-realm.json")"
  export M6_AUTH_CLIENT_SECRET
}

esperar() {
  local nombre="$1" url="$2"
  for _ in $(seq 1 90); do
    if curl -sf -o /dev/null "$url"; then
      echo "   ✔ $nombre"
      return 0
    fi
    sleep 2
  done
  echo "   ✘ $nombre no respondió en $url" >&2
  return 1
}

case "${1:-levantar}" in
  levantar|up)
    preparar_m6
    echo "→ Construyendo y levantando ${SERVICES[*]}"
    "${compose[@]}" up -d --build "${SERVICES[@]}"
    echo "→ Esperando a los servicios"
    esperar "Keycloak (M1)" "http://localhost:${KEYCLOAK_PORT:-8081}/realms/ds-2026-realm/.well-known/openid-configuration"
    esperar "M8 API" "http://localhost:3000/api/v1/health"
    esperar "M6 API" "http://localhost:${M6_PORT:-3006}/health"
    if [ "$(docker inspect -f '{{.State.ExitCode}}' tpi_keycloak_config 2>/dev/null)" != "0" ]; then
      echo "   ✘ La configuración del realm falló: revisá 'levantar.sh logs keycloak-config'" >&2
      exit 1
    fi
    echo "   ✔ Realm configurado (claim email en tokens de persona)"
    cat <<EOF

Listo. Servicios:
  M8 API + Swagger   http://localhost:3000/api/docs
  Panel de M8        http://localhost:5173
  M6 API (Grupo 12)  http://localhost:${M6_PORT:-3006}
  Keycloak (M1)      http://localhost:${KEYCLOAK_PORT:-8081}  (admin / ${KEYCLOAK_ADMIN_PASSWORD:-ds2026})
  RabbitMQ           http://localhost:15672  (guest / guest)
  Mailpit            http://localhost:8025

Recorrido completo de un viaje:  node integracion/m6-grupo12/demo.mjs
EOF
    ;;
  estado|ps)
    "${compose[@]}" ps
    ;;
  logs)
    shift
    "${compose[@]}" logs --tail=100 -f "$@"
    ;;
  bajar|down)
    "${compose[@]}" stop "${SERVICES[@]}"
    ;;
  *)
    echo "Uso: $0 [levantar|estado|logs [servicio]|bajar]" >&2
    exit 2
    ;;
esac
