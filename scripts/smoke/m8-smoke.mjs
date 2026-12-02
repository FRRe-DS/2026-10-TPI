#!/usr/bin/env node
/**
 * Smoke test de M8 contra un stack levantado (docker compose up -d --build).
 *
 * Recorre los requerimientos funcionales por API y por RabbitMQ y reporta
 * PASS/FAIL por chequeo. No requiere dependencias (Node >= 20, fetch nativo).
 *
 *   node scripts/smoke/m8-smoke.mjs
 *
 * Variables opcionales:
 *   M8_API_URL   (default http://localhost:3000/api/v1)
 *   RABBITMQ_API (default http://localhost:15672)   usuario/clave: RABBITMQ_USER / RABBITMQ_PASS (guest/guest)
 *   MAILPIT_URL  (default http://localhost:8025)
 *   M8_TOKEN_SERVICIO / M8_TOKEN_OPERADOR / M8_TOKEN_CLIENTE: JWT reales (p. ej. de Keycloak).
 *     Si faltan, se piden al proveedor local /auth/dev/token (sólo desarrollo).
 */
import { randomUUID } from 'node:crypto';

const API = (process.env.M8_API_URL ?? 'http://localhost:3000/api/v1').replace(/\/$/, '');
const RMQ = (process.env.RABBITMQ_API ?? 'http://localhost:15672').replace(/\/$/, '');
const RMQ_AUTH = Buffer.from(`${process.env.RABBITMQ_USER ?? 'guest'}:${process.env.RABBITMQ_PASS ?? 'guest'}`).toString('base64');
const MAILPIT = (process.env.MAILPIT_URL ?? 'http://localhost:8025').replace(/\/$/, '');

// Usuarios de desarrollo alineados con el realm de Keycloak del consorcio (M6 / Grupo 12).
const CLIENTE_ID = 'c1e00000-0000-4000-8000-000000000001';
const CONDUCTOR_ID = 'c0d00000-0000-4000-8000-000000000001';
const CLIENTE_EMAIL = 'cliente1@movilidad.local';

let passed = 0;
let failed = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

async function call(method, path, { token, body, headers = {}, base = API } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json().catch(() => null) : await res.arrayBuffer();
  return { status: res.status, data, type };
}

async function devToken(role, sub, email) {
  const { status, data } = await call('POST', '/auth/dev/token', {
    body: { role, sub, ...(email ? { email } : {}) },
  });
  if (status !== 200 || !data?.access_token) {
    throw new Error(
      `No se pudo obtener un JWT ${role} del proveedor local (HTTP ${status}). ` +
        'Definí M8_TOKEN_* con tokens reales o habilitá AUTH_DEV_TOKEN_PROVIDER_ENABLED=true.',
    );
  }
  return data.access_token;
}

function items(data) {
  return data?.items ?? data?.elementos ?? (Array.isArray(data) ? data : []);
}

async function section(title, fn) {
  console.log(`\n▶ ${title}`);
  try {
    await fn();
  } catch (err) {
    check(`${title} (excepción)`, false, err instanceof Error ? err.message : String(err));
  }
}

console.log(`M8 smoke test → ${API}`);

let SVC;
let OP;
let CLI;
const viajeId = randomUUID();

await section('Salud y autenticación (RNF-12, RNF-14)', async () => {
  const health = await call('GET', '/health');
  check('GET /health = 200 con Postgres y Redis activos', health.status === 200 &&
    health.data?.dependencias?.postgres === 'activo' && health.data?.dependencias?.redis === 'activo',
    JSON.stringify(health.data?.dependencias ?? health.status));
  SVC = process.env.M8_TOKEN_SERVICIO ?? (await devToken('SERVICIO', 'grupo-12'));
  OP = process.env.M8_TOKEN_OPERADOR ?? (await devToken('OPERADOR', 'operador1'));
  CLI = process.env.M8_TOKEN_CLIENTE ?? (await devToken('CLIENTE', CLIENTE_ID));
  check('JWT de SERVICIO, OPERADOR y CLIENTE disponibles', Boolean(SVC && OP && CLI));
  const anon = await call('GET', '/tickets');
  check('Sin token → 401', anon.status === 401, `HTTP ${anon.status}`);
  check('401 en formato RFC 9457 (problem+json)', anon.type.includes('application/problem+json') || anon.data?.title !== undefined);
});

await section('RF-8.3 QR temporal de un solo uso (Redis TTL, idempotencia)', async () => {
  const gen = () =>
    call('POST', `/viajes/${viajeId}/qr`, {
      token: SVC,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { clienteId: CLIENTE_ID, validezSegundos: 300 },
    });
  const first = await gen();
  check('Generar QR → 201 con token', first.status === 201 && typeof first.data?.token === 'string', `HTTP ${first.status}`);
  const second = await gen();
  check('Regenerar QR del mismo viaje → 201', second.status === 201, `HTTP ${second.status}`);
  check('El token no expone datos sensibles (sin email ni clienteId)',
    !String(second.data?.token).includes(CLIENTE_ID) && !String(second.data?.token).includes('@'));

  const validate = (token, tripId, token_ = SVC, idem = randomUUID()) =>
    call('POST', '/qr/validaciones', {
      token: token_,
      headers: idem ? { 'Idempotency-Key': idem } : {},
      body: { token, viajeId: tripId },
    });
  const replaced = await validate(first.data?.token, viajeId);
  check('QR anterior → 409 /errores/qr-reemplazado', replaced.status === 409 && replaced.data?.type === '/errores/qr-reemplazado', `HTTP ${replaced.status} ${replaced.data?.type ?? ''}`);
  const wrongTrip = await validate(second.data?.token, randomUUID());
  check('QR de otro viaje → 422 /errores/qr-viaje-invalido', wrongTrip.status === 422 && wrongTrip.data?.type === '/errores/qr-viaje-invalido', `HTTP ${wrongTrip.status}`);
  const forbidden = await validate(second.data?.token, viajeId, OP);
  check('Validar con rol OPERADOR → 403', forbidden.status === 403, `HTTP ${forbidden.status}`);
  const noKey = await validate(second.data?.token, viajeId, SVC, null);
  check('Validar sin Idempotency-Key → 400', noKey.status === 400, `HTTP ${noKey.status}`);
  const idem = randomUUID();
  const ok = await validate(second.data?.token, viajeId, SVC, idem);
  check('QR vigente → 200 (consumo atómico)', ok.status === 200 && Boolean(ok.data?.usadoEn), `HTTP ${ok.status}`);
  const replay = await validate(second.data?.token, viajeId, SVC, idem);
  check('Replay con la misma Idempotency-Key → 200 idéntico', replay.status === 200 && replay.data?.usadoEn === ok.data?.usadoEn, `HTTP ${replay.status}`);
  const reused = await validate(second.data?.token, viajeId);
  check('Reuso con otra Idempotency-Key → 409 /errores/qr-usado', reused.status === 409 && reused.data?.type === '/errores/qr-usado', `HTTP ${reused.status}`);
  const missing = await validate('qr-inexistente-smoke', viajeId);
  check('Token inexistente → 404', missing.status === 404, `HTTP ${missing.status}`);
});

await section('RF-8.7 Tickets de soporte (máquina de estados e historial)', async () => {
  const idem = randomUUID();
  const body = {
    referencia: { tipo: 'VIAJE', id: viajeId },
    titulo: 'Smoke test: cobro duplicado',
    descripcion: 'Ticket creado por scripts/smoke/m8-smoke.mjs',
  };
  const created = await call('POST', '/tickets', { token: CLI, headers: { 'Idempotency-Key': idem }, body });
  const ticketId = created.data?.ticketId;
  check('CLIENTE crea ticket → 201 ABIERTO', created.status === 201 && created.data?.estado === 'ABIERTO', `HTTP ${created.status}`);
  check('El autor sale del JWT (usuarioId = sub)', created.data?.usuarioId === CLIENTE_ID, created.data?.usuarioId);
  const replay = await call('POST', '/tickets', { token: CLI, headers: { 'Idempotency-Key': idem }, body });
  check('Replay con la misma Idempotency-Key → mismo ticket', replay.data?.ticketId === ticketId);
  const opCreate = await call('POST', '/tickets', { token: OP, headers: { 'Idempotency-Key': randomUUID() }, body });
  check('OPERADOR no puede crear por /tickets → 403', opCreate.status === 403, `HTTP ${opCreate.status}`);
  const toReview = await call('PATCH', `/tickets/${ticketId}`, { token: OP, body: { estado: 'EN_REVISION' } });
  check('OPERADOR: ABIERTO → EN_REVISION', toReview.status === 200 && toReview.data?.estado === 'EN_REVISION', `HTTP ${toReview.status}`);
  const illegal = await call('PATCH', `/tickets/${ticketId}`, { token: OP, body: { estado: 'CERRADO' } });
  check('Transición ilegal EN_REVISION → CERRADO rechazada (4xx)', illegal.status >= 400 && illegal.status < 500, `HTTP ${illegal.status}`);
  const history = await call('GET', `/tickets/${ticketId}/historial`, { token: OP });
  check('Historial registra la transición', items(history.data).some((h) => h.estadoNuevo === 'EN_REVISION'));
});

await section('RF-8.1 / RF-8.6 Notificación por evento REST + Mailpit', async () => {
  const before = await call('GET', '/api/v1/messages', { base: MAILPIT });
  const evento = {
    eventoId: randomUUID(),
    tipo: 'VIAJE_ASIGNADO',
    origen: 'M5',
    ocurridoEn: new Date().toISOString(),
    viajeId,
    destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: CLIENTE_EMAIL, canalesPreferidos: ['EMAIL'] }],
  };
  const accepted = await call('POST', '/eventos', { token: SVC, body: evento });
  check('POST /eventos → 202', accepted.status === 202, `HTTP ${accepted.status}`);
  const duplicate = await call('POST', '/eventos', { token: SVC, body: evento });
  check('Mismo eventoId reenviado → aceptado sin duplicar (idempotencia)', duplicate.status === 202 || duplicate.status === 200, `HTTP ${duplicate.status}`);
  await sleep(2500);
  const notifs = items((await call('GET', `/notificaciones?referenciaId=${viajeId}&size=50`, { token: OP })).data)
    .filter((n) => n.estado === 'ENVIADA');
  check('Seguimiento: 1 notificación ENVIADA (no duplicada)', notifs.length === 1, `${notifs.length} ENVIADA(s)`);
  const after = await call('GET', '/api/v1/messages', { base: MAILPIT });
  check('Mailpit recibió el email', (after.data?.total ?? 0) > (before.data?.total ?? 0), `${before.data?.total ?? '?'} → ${after.data?.total ?? '?'}`);
  if (notifs[0]) {
    const attempts = await call('GET', `/notificaciones/${notifs[0].notificacionId}/intentos`, { token: OP });
    check('GET /notificaciones/:id/intentos lista el intento EXITO', attempts.status === 200 && JSON.stringify(attempts.data).includes('EXITO'), `HTTP ${attempts.status}`);
  }
});

await section('RF-8.2 Notificación de reserva (evento de M9)', async () => {
  const reservaId = randomUUID();
  const accepted = await call('POST', '/eventos', {
    token: SVC,
    body: {
      eventoId: randomUUID(),
      tipo: 'RESERVA_CONFIRMADA',
      origen: 'M9',
      ocurridoEn: new Date().toISOString(),
      reservaId,
      destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: CLIENTE_EMAIL, canalesPreferidos: ['EMAIL'] }],
    },
  });
  check('RESERVA_CONFIRMADA → 202', accepted.status === 202, `HTTP ${accepted.status}`);
  await sleep(2500);
  const notifs = items((await call('GET', `/notificaciones?referenciaId=${reservaId}&size=50`, { token: OP })).data);
  check('Notificación de la reserva ENVIADA', notifs.some((n) => n.estado === 'ENVIADA'), `${notifs.length} registro(s)`);
});

await section('RF-8.4 / RF-8.5 Comprobante PDF y reenvío', async () => {
  const pago = {
    eventoId: randomUUID(),
    tipo: 'PAGO_CAPTURADO',
    origen: 'M7',
    ocurridoEn: new Date().toISOString(),
    viajeId,
    pagoId: randomUUID(),
    destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: CLIENTE_EMAIL, canalesPreferidos: ['EMAIL'] }],
    detalle: { importe: { monto: 5200, moneda: 'ARS' } },
  };
  const accepted = await call('POST', '/eventos', { token: SVC, body: pago });
  check('PAGO_CAPTURADO con importe → 202', accepted.status === 202, `HTTP ${accepted.status}`);
  await sleep(2500);
  const receipts = items((await call('GET', `/comprobantes?viajeId=${viajeId}`, { token: OP })).data);
  const receipt = receipts[0];
  check('Comprobante GENERADO para el viaje', receipt?.estado === 'GENERADO', receipt?.codigoComprobante ?? 'sin comprobante');
  if (!receipt) return;
  const pdf = await call('GET', `/comprobantes/${receipt.comprobanteId}/pdf`, { token: OP });
  const header = Buffer.from(pdf.data instanceof ArrayBuffer ? pdf.data : new ArrayBuffer(0)).subarray(0, 5).toString();
  check('GET /comprobantes/:id/pdf → application/pdf', pdf.status === 200 && pdf.type.includes('application/pdf') && header === '%PDF-', `HTTP ${pdf.status}`);
  const resend = await call('POST', `/comprobantes/${receipt.comprobanteId}/reenvios`, {
    token: OP,
    headers: { 'Idempotency-Key': randomUUID() },
    body: { canal: 'EMAIL' },
  });
  check('Reenvío por EMAIL → 202 ENVIADA', resend.status === 202 && resend.data?.estado === 'ENVIADA', `HTTP ${resend.status}`);
});

async function publishM6(eventType, routingKey, tripId, payload) {
  const envelope = {
    eventId: randomUUID(),
    eventType,
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    tripId,
    payload,
  };
  const res = await fetch(`${RMQ}/api/exchanges/%2F/m6.events/publish`, {
    method: 'POST',
    headers: { Authorization: `Basic ${RMQ_AUTH}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      properties: { content_type: 'application/json', message_id: envelope.eventId },
      routing_key: routingKey,
      payload: JSON.stringify(envelope),
      payload_encoding: 'string',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const published = await res.json().catch(() => ({}));
  return res.status === 200 && published.routed === true;
}

async function mailpitMessagesTo(address) {
  const res = await call('GET', `/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`, { base: MAILPIT });
  return res.data?.messages ?? [];
}

await section('RF-8.8 Consumo asíncrono de evento nativo de M6 por RabbitMQ (sin contacto conocido)', async () => {
  // Usuarios nuevos: M8 nunca recibió su contacto, así que no puede inventar una dirección.
  const tripId = randomUUID();
  const clienteNuevo = randomUUID();
  const conductorNuevo = randomUUID();
  const routed = await publishM6('DriverArrived', 'trip.arrived', tripId, {
    clientId: clienteNuevo,
    driverId: conductorNuevo,
  });
  check('Publicado en m6.events / trip.arrived y enrutado', routed);
  await sleep(2500);
  const notifs = items((await call('GET', `/notificaciones?referenciaId=${tripId}&size=50`, { token: OP })).data);
  const recipients = new Set(notifs.map((n) => n.destinatarioId));
  check('M8 registró entregas para CLIENTE y CONDUCTOR', recipients.has(clienteNuevo) && recipients.has(conductorNuevo), `${notifs.length} registro(s)`);
  check('Sin contacto conocido → FALLIDA con motivo (no inventa direcciones)', notifs.length > 0 && notifs.every((n) => n.estado === 'FALLIDA'));
});

await section('Agenda de contactos de M8: M6 y M7 informan solo usuarioId y rol', async () => {
  const clienteX = randomUUID();
  const conductorX = randomUUID();
  const emailCliente = `cliente-${clienteX.slice(0, 8)}@ejemplo.test`;
  const emailConductor = `conductor-${conductorX.slice(0, 8)}@ejemplo.test`;
  const tripId = randomUUID();

  // Cuentas de servicio con los roles del realm de la cátedra (no traen SERVICIO)
  const M5 = await devToken('solicitud-be', 'grupo-13');
  const M7 = await devToken('tarifas-be', 'grupo-06');

  // 1. M5 informa el contacto del cliente en VIAJE_SOLICITADO (como hace el Grupo 13)
  const solicitado = await call('POST', '/eventos', {
    token: M5,
    body: {
      eventoId: randomUUID(),
      tipo: 'VIAJE_SOLICITADO',
      origen: 'M5',
      ocurridoEn: new Date().toISOString(),
      viajeId: tripId,
      destinatarios: [{ usuarioId: clienteX, rol: 'CLIENTE', email: emailCliente, canalesPreferidos: ['PUSH', 'EMAIL'] }],
      detalle: { tipoVehiculo: 'AUTO' },
    },
  });
  check('Token con rol solicitud-be (realm cátedra) → 202 en POST /eventos', solicitado.status === 202, `HTTP ${solicitado.status}`);

  // 2. El conductor usa M8 con su propio token (claim email)
  const conductorToken = await devToken('CONDUCTOR', conductorX, emailConductor);
  const tickets = await call('GET', '/tickets?page=0&size=1', { token: conductorToken });
  check('El conductor consulta M8 con su token (informa su email)', tickets.status === 200, `HTTP ${tickets.status}`);
  await sleep(500);

  // 3. M6 publica DriverArrived solo con clientId y driverId
  const routed = await publishM6('DriverArrived', 'trip.arrived', tripId, { clientId: clienteX, driverId: conductorX });
  check('M6 DriverArrived (solo IDs) publicado en m6.events', routed);
  await sleep(2500);
  const arrival = items((await call('GET', `/notificaciones?referenciaId=${tripId}&size=50`, { token: OP })).data);
  const byUser = (id) => arrival.filter((n) => n.destinatarioId === id);
  check('Aviso de M6 al CLIENTE ENVIADO con el email que informó M5', byUser(clienteX).some((n) => n.estado === 'ENVIADA'), JSON.stringify(byUser(clienteX).map((n) => n.estado)));
  check('Aviso de M6 al CONDUCTOR ENVIADO con el email de su token', byUser(conductorX).some((n) => n.estado === 'ENVIADA'), JSON.stringify(byUser(conductorX).map((n) => n.estado)));
  check('Mailpit recibió el aviso en el email del cliente', (await mailpitMessagesTo(emailCliente)).length >= 1);
  check('Mailpit recibió el aviso en el email del conductor', (await mailpitMessagesTo(emailConductor)).length >= 1);

  // 4. M7 informa PAGO_CAPTURADO solo con usuarioId y rol (acuerdo con M7)
  const pago = await call('POST', '/eventos', {
    token: M7,
    body: {
      eventoId: randomUUID(),
      tipo: 'PAGO_CAPTURADO',
      origen: 'M7',
      ocurridoEn: new Date().toISOString(),
      viajeId: tripId,
      pagoId: randomUUID(),
      destinatarios: [{ usuarioId: clienteX, rol: 'CLIENTE' }],
      detalle: { importe: { monto: 4850.5, moneda: 'ARS' } },
    },
  });
  check('Token con rol tarifas-be (M7) → 202 en POST /eventos', pago.status === 202, `HTTP ${pago.status}`);
  await sleep(2500);
  const receipt = items((await call('GET', `/comprobantes?viajeId=${tripId}`, { token: OP })).data)[0];
  check('Comprobante GENERADO a partir del pago de M7', receipt?.estado === 'GENERADO', receipt?.codigoComprobante ?? 'sin comprobante');
  const withPdf = (await mailpitMessagesTo(emailCliente)).filter((m) => (m.Attachments ?? 0) > 0);
  check('El cliente recibió el comprobante PDF por email', withPdf.length >= 1, `${withPdf.length} correo(s) con adjunto`);

  // 5. Reenvío: al contacto registrado, con enlace de descarga (contrato) y PDF adjunto
  if (receipt) {
    const resend = await call('POST', `/comprobantes/${receipt.comprobanteId}/reenvios`, {
      token: OP,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { canal: 'EMAIL' },
    });
    check('Reenvío → 202 ENVIADA al contacto registrado', resend.status === 202 && resend.data?.estado === 'ENVIADA', `HTTP ${resend.status}`);
    await sleep(1000);
    const latest = (await mailpitMessagesTo(emailCliente))[0];
    const body = latest ? (await call('GET', `/api/v1/message/${latest.ID}`, { base: MAILPIT })).data : null;
    const text = `${body?.Text ?? ''} ${body?.HTML ?? ''}`;
    check('El reenvío incluye el enlace de descarga del comprobante', text.includes(`/api/v1/comprobantes/${receipt.comprobanteId}/pdf`));
  }
});

await section('Reintento manual con un contacto conocido después de la falla (RF-8.6)', async () => {
  const clienteZ = randomUUID();
  const emailZ = `cliente-${clienteZ.slice(0, 8)}@ejemplo.test`;
  const tripId = randomUUID();
  await publishM6('DriverArrived', 'trip.arrived', tripId, { clientId: clienteZ, driverId: randomUUID() });
  await sleep(2500);
  const failedNotif = items((await call('GET', `/notificaciones?referenciaId=${tripId}&size=50`, { token: OP })).data)
    .find((n) => n.destinatarioId === clienteZ);
  check('Sin contacto: la notificación del cliente queda FALLIDA', failedNotif?.estado === 'FALLIDA', failedNotif?.estado ?? 'sin registro');
  if (!failedNotif) return;

  // El cliente entra a M8 con su token (por ejemplo, para generar su QR)
  const clienteToken = await devToken('CLIENTE', clienteZ, emailZ);
  await call('GET', '/tickets?page=0&size=1', { token: clienteToken });
  await sleep(500);

  const retry = await call('POST', `/notificaciones/${failedNotif.notificacionId}/reintentos`, {
    token: OP,
    headers: { 'Idempotency-Key': randomUUID() },
  });
  check('Reintento del operador → ENVIADA usando el contacto conocido', retry.status === 202 && retry.data?.estado === 'ENVIADA', `HTTP ${retry.status} ${retry.data?.estado ?? ''}`);
  check('Mailpit recibió el reintento en el email del cliente', (await mailpitMessagesTo(emailZ)).length >= 1);
});

console.log(`\nResultado: ${passed} PASS, ${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
