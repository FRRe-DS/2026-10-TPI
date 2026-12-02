#!/usr/bin/env node
/**
 * RF-8.6 en vivo: reintento de un aviso FALLIDO cuando M8 ya conoce el contacto.
 * Usa el aviso que dejó preparar-presentacion.mjs (archivo .presentacion.json).
 *
 *   node integracion/m6-grupo12/reintento-en-vivo.mjs
 *
 * 1. Muestra el aviso FALLIDO: M6 informó la llegada de un cliente que M8 no conocía.
 * 2. M5 informa el email de ese cliente en un evento (como manda el contrato) y M8
 *    lo guarda en su agenda de contactos.
 * 3. El operador reintenta: desde el panel (Notificaciones → Reintentar) o desde acá.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { CUENTAS, HERE, M8, OPERADOR, call, check, mailsTo, personToken, publicarEvento, serviceToken, sleep, terminar } from './lib.mjs';

const archivo = process.env.PRESENTACION_JSON ?? join(HERE, '.presentacion.json');
if (!existsSync(archivo)) {
  console.error('Falta .presentacion.json: corré antes node integracion/m6-grupo12/preparar-presentacion.mjs');
  process.exit(2);
}
const ids = JSON.parse(readFileSync(archivo, 'utf8'));
const email = `cliente-${ids.clienteSinContacto.slice(0, 8)}@ejemplo.test`;
const consola = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const pausa = async (texto) => (consola ? consola.question(`\n⏎  ${texto}`) : console.log(`\n▶ ${texto}`));

try {
  const operadorJwt = await personToken(OPERADOR);
  const estado = async () =>
    (await call(M8, 'GET', `/api/v1/notificaciones/${ids.notificacionFallida}`, { bearer: operadorJwt })).data;

  await pausa('1. Estado actual del aviso al cliente sin contacto');
  const antes = await estado();
  console.log(`   ${antes?.asunto} → ${antes?.estado}\n   Motivo: ${antes?.ultimoError ?? '—'}`);
  if (antes?.estado !== 'FALLIDA') {
    console.log('   (Ya no está FALLIDA: corré preparar-presentacion.mjs para generar uno nuevo.)');
  }

  await pausa(`2. M5 informa el email del cliente (${email}) en un evento del viaje`);
  const evento = await publicarEvento(await serviceToken(CUENTAS.M5), {
    tipo: 'VIAJE_ASIGNADO',
    origen: 'M5',
    viajeId: ids.viajeSinContacto,
    destinatarios: [{ usuarioId: ids.clienteSinContacto, rol: 'CLIENTE', email, canalesPreferidos: ['EMAIL'] }],
  });
  check('Evento de M5 aceptado: M8 guarda el contacto en su agenda', evento.status === 202, `HTTP ${evento.status}`);
  await sleep(2000);

  await pausa('3. Reintentar (o hacelo desde el panel: Notificaciones → Reintentar, y después Enter)');
  let despues = await estado();
  if (despues?.estado === 'FALLIDA') {
    const retry = await call(M8, 'POST', `/api/v1/notificaciones/${ids.notificacionFallida}/reintentos`, {
      bearer: operadorJwt,
      headers: { 'Idempotency-Key': randomUUID() },
    });
    console.log(`   POST /notificaciones/{id}/reintentos → HTTP ${retry.status}`);
    despues = await estado();
  }
  check('El aviso pasó a ENVIADA usando el contacto conocido', despues?.estado === 'ENVIADA', `intentos: ${despues?.intentos ?? '?'}`);
  check('Mailpit recibió el correo del reintento', (await mailsTo(email)) >= 1, email);
} catch (error) {
  check('Reintento interrumpido', false, error instanceof Error ? error.message : String(error));
} finally {
  consola?.close();
}

terminar();
