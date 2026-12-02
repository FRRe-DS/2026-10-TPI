#!/usr/bin/env node
/**
 * Recorrido completo de un viaje entre el M6 real (Grupo 12) y M8 (Grupo 10),
 * con tokens reales del Keycloak compartido (M1). Es el guion de la presentación.
 *
 *   node integracion/m6-grupo12/demo.mjs             # corre de punta a punta
 *   node integracion/m6-grupo12/demo.mjs --pausado   # espera Enter antes de cada paso
 *
 * Pasos:
 *  1. El cliente y el conductor usan la app de M8 con su token (M8 recuerda su email).
 *  2. M5 (cuenta de servicio grupo-13) crea el viaje en M6.
 *  3. El conductor marca su llegada en M6  → M6 publica DriverArrived  → M8 avisa.
 *  4. El cliente genera su QR en M8 (RF-8.3).
 *  5. El conductor inicia el viaje en M6 con ese QR → M6 lo valida contra M8 → TripStarted.
 *  6. Un segundo intento con el mismo QR es rechazado (QR de un solo uso).
 *  7. El conductor finaliza el viaje → TripCompleted → M8 avisa el fin del viaje.
 *  8. Verificación en M8 (notificaciones) y en Mailpit (correos reales).
 */
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import {
  CLIENTE,
  CONDUCTOR,
  CUENTAS,
  KEYCLOAK,
  M6,
  M8,
  OPERADOR,
  call,
  check,
  claims,
  crearViaje,
  esperarServicios,
  finalizar,
  generarQr,
  iniciar,
  items,
  llegar,
  mailsTo,
  personToken,
  serviceToken,
  sleep,
  terminar,
} from './lib.mjs';

const PAUSADO = process.argv.includes('--pausado');
const consola = PAUSADO ? createInterface({ input: process.stdin, output: process.stdout }) : null;

async function step(title) {
  if (consola) await consola.question(`\n⏎  ${title}`);
  else console.log(`\n▶ ${title}`);
}

console.log(`Integración M6 (Grupo 12) ↔ M8 (Grupo 10)\n  Keycloak ${KEYCLOAK}\n  M6       ${M6}\n  M8       ${M8}`);

try {
  await esperarServicios();

  await step('0. Tokens reales emitidos por el Keycloak compartido (M1)');
  const clienteJwt = await personToken(CLIENTE);
  const conductorJwt = await personToken(CONDUCTOR);
  const operadorJwt = await personToken(OPERADOR);
  const m5Jwt = await serviceToken(CUENTAS.M5);
  check('cliente1, conductor1 y operador1 obtuvieron su token', Boolean(clienteJwt && conductorJwt && operadorJwt));
  check('El token de persona trae el claim email', claims(clienteJwt).email === CLIENTE.email, claims(clienteJwt).email ?? 'sin email');
  check('M5 (grupo-13) obtuvo su token de servicio', Boolean(m5Jwt), [...new Set(claims(m5Jwt).roles ?? [])].join(', '));

  await step('1. El cliente y el conductor usan la app de M8 (M8 recuerda su contacto)');
  const mailsClienteAntes = await mailsTo(CLIENTE.email);
  const mailsConductorAntes = await mailsTo(CONDUCTOR.email);
  for (const [nombre, jwt] of [['cliente1', clienteJwt], ['conductor1', conductorJwt]]) {
    const res = await call(M8, 'GET', '/api/v1/tickets?page=0&size=1', { bearer: jwt });
    check(`${nombre} → GET M8 /tickets`, res.status === 200, `HTTP ${res.status}`);
  }

  await step('2. M5 crea el viaje en M6 (POST /api/v1/trips)');
  const created = await crearViaje(m5Jwt);
  const { tripId } = created;
  if (!check('Viaje creado en PENDING_ARRIVAL', created.status === 201 && Boolean(tripId), `HTTP ${created.status} ${tripId ?? JSON.stringify(created.data)}`)) {
    throw new Error('No se pudo crear el viaje en M6');
  }
  console.log(`   viajeId = ${tripId}`);

  await step('3. El conductor llega (M6 publica DriverArrived en m6.events)');
  const arrived = await llegar(conductorJwt, tripId);
  check('M6 → DRIVER_ARRIVED', arrived.status === 200, `HTTP ${arrived.status} ${arrived.data?.state ?? ''}`);

  await step('4. El cliente genera su QR en M8 (POST /api/v1/viajes/{viajeId}/qr)');
  const qr = await generarQr(clienteJwt, tripId);
  const qrToken = qr.data?.token;
  check('QR vigente generado por M8', qr.status === 201 && Boolean(qrToken), `HTTP ${qr.status}`);

  await step('5. El conductor inicia el viaje en M6 con el QR (M6 lo valida contra M8)');
  const started = await iniciar(conductorJwt, tripId, qrToken);
  check('M6 → IN_PROGRESS tras validar el QR en M8', started.status === 200, `HTTP ${started.status} ${started.data?.state ?? JSON.stringify(started.data)}`);

  await step('6. Reutilizar el mismo QR (un solo uso, RF-8.3)');
  const reuse = await call(M8, 'POST', '/api/v1/qr/validaciones', {
    bearer: await serviceToken(CUENTAS.M6),
    headers: { 'Idempotency-Key': randomUUID() },
    body: { token: qrToken, viajeId: tripId },
  });
  check('M8 rechaza el QR ya usado con 409 /errores/qr-usado', reuse.status === 409 && String(reuse.data?.type).includes('qr-usado'), `HTTP ${reuse.status} ${reuse.data?.type ?? ''}`);

  await step('7. El conductor finaliza el viaje (M6 publica TripCompleted)');
  const completed = await finalizar(conductorJwt, tripId);
  check('M6 → COMPLETED', completed.status === 200, `HTTP ${completed.status} ${completed.data?.state ?? ''}`);

  await step('8. Verificación en M8 y en Mailpit');
  await sleep(4000);
  const notifs = await call(M8, 'GET', `/api/v1/notificaciones?referenciaId=${tripId}&size=50`, { bearer: operadorJwt });
  check('operador1 (token real) consulta las notificaciones del viaje', notifs.status === 200, `HTTP ${notifs.status}`);
  const lista = items(notifs.data);
  const quien = (n) => (n.destinatarioId === CLIENTE.id ? 'cliente' : n.destinatarioId === CONDUCTOR.id ? 'conductor' : n.destinatarioId);
  lista.forEach((n) => console.log(`     · ${n.asunto} → ${quien(n)}: ${n.estado}`));
  const hitos = [
    ['Llegada del conductor (DriverArrived)', /llegó/i],
    ['Inicio del viaje (TripStarted)', /comenzó/i],
    ['Fin del viaje (TripCompleted)', /finalizado/i],
  ];
  for (const [nombre, patron] of hitos) {
    const delHito = lista.filter((n) => patron.test(n.asunto ?? ''));
    const destinatarios = new Set(delHito.map(quien));
    check(
      `${nombre}: aviso ENVIADO a cliente y conductor`,
      destinatarios.has('cliente') && destinatarios.has('conductor') && delHito.every((n) => n.estado === 'ENVIADA'),
      delHito.map((n) => `${quien(n)} ${n.estado}`).join(', ') || 'sin avisos',
    );
  }
  const mailsCliente = (await mailsTo(CLIENTE.email)) - mailsClienteAntes;
  const mailsConductor = (await mailsTo(CONDUCTOR.email)) - mailsConductorAntes;
  check('Mailpit: correos nuevos para cliente1', mailsCliente >= 3, `${mailsCliente} nuevo(s)`);
  check('Mailpit: correos nuevos para conductor1', mailsConductor >= 3, `${mailsConductor} nuevo(s)`);

  const history = await call(M6, 'GET', `/api/v1/trips/${tripId}/history`, { bearer: operadorJwt });
  const estados = (history.data?.transitions ?? []).map((t) => t.to);
  check(
    'Historial de M6 con todas las transiciones',
    history.status === 200 && estados.join(',') === 'PENDING_ARRIVAL,DRIVER_ARRIVED,IN_PROGRESS,COMPLETED',
    estados.join(' → '),
  );
} catch (error) {
  check('Recorrido interrumpido', false, error instanceof Error ? error.message : String(error));
} finally {
  consola?.close();
}

terminar();
