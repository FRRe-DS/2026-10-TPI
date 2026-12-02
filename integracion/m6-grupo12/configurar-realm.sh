#!/bin/bash
# Configuración del realm ds-2026-realm para el entorno de integración (idempotente).
#
# Agrega el claim estándar OIDC `email` a los tokens de persona emitidos por el cliente
# `m6-desarrollo`. El realm del Grupo 12 no lo emite y lo necesitan:
#   - M5, que lee el email del cliente desde su JWT para informarlo a M8;
#   - la agenda de contactos de M8, que recuerda el email del token del propio usuario.
# No cambia roles, clientes ni secretos.
set -euo pipefail

KCADM=/opt/keycloak/bin/kcadm.sh
REALM=ds-2026-realm
CLIENT=m6-desarrollo

for i in $(seq 1 30); do
  if "$KCADM" config credentials --server http://keycloak:8080 --realm master \
      --user "$KEYCLOAK_ADMIN" --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null 2>&1; then
    break
  fi
  echo "Esperando a Keycloak ($i)..."
  sleep 2
done

CLIENT_UUID=$("$KCADM" get clients -r "$REALM" -q clientId="$CLIENT" --fields id --format csv --noquotes)
if [ -z "$CLIENT_UUID" ]; then
  echo "No existe el cliente $CLIENT en el realm $REALM" >&2
  exit 1
fi

if "$KCADM" get "clients/$CLIENT_UUID/protocol-mappers/models" -r "$REALM" --fields name --format csv --noquotes \
    | grep -qx 'email'; then
  echo "El cliente $CLIENT ya emite el claim email."
  exit 0
fi

"$KCADM" create "clients/$CLIENT_UUID/protocol-mappers/models" -r "$REALM" \
  -s name=email \
  -s protocol=openid-connect \
  -s protocolMapper=oidc-usermodel-property-mapper \
  -s 'config."user.attribute"=email' \
  -s 'config."claim.name"=email' \
  -s 'config."jsonType.label"=String' \
  -s 'config."access.token.claim"=true' \
  -s 'config."id.token.claim"=true' \
  -s 'config."userinfo.token.claim"=true'

echo "Claim email agregado a los tokens del cliente $CLIENT."
