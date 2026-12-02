#!/usr/bin/env node
/**
 * Imprime un token real del Keycloak del entorno integrado, para probar a mano en Swagger
 * (botón Authorize) o en el panel. Sin salto de línea al final, para poder copiarlo directo:
 *
 *   node integracion/m6-grupo12/token.mjs operador1 | clip      (Windows: queda en el portapapeles)
 *   node integracion/m6-grupo12/token.mjs cliente1
 *
 * Cuentas de persona: cliente1, conductor1, operador1.
 * Cuentas de servicio de otros módulos: M5 (grupo-13), M6 (grupo-12), M7 (grupo-06), M9 (grupo-09).
 * Solo para el entorno local: las contraseñas y secretos son los de desarrollo del realm.
 */
import { CLIENTE, CONDUCTOR, CUENTAS, OPERADOR, personToken, serviceToken } from './lib.mjs';

const PERSONAS = { cliente1: CLIENTE, conductor1: CONDUCTOR, operador1: OPERADOR };
const cuenta = (process.argv[2] ?? '').trim();

try {
  if (PERSONAS[cuenta.toLowerCase()]) {
    process.stdout.write(await personToken(PERSONAS[cuenta.toLowerCase()]));
  } else if (CUENTAS[cuenta.toUpperCase()]) {
    process.stdout.write(await serviceToken(CUENTAS[cuenta.toUpperCase()]));
  } else {
    console.error('Uso: node integracion/m6-grupo12/token.mjs <cliente1|conductor1|operador1|M5|M6|M7|M9>');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`No se pudo obtener el token: ${error instanceof Error ? error.message : String(error)}`);
  console.error('¿Está levantado el entorno? node integracion/m6-grupo12/levantar.mjs');
  process.exitCode = 1;
}
