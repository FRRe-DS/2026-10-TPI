#!/usr/bin/env node
/**
 * Deja cargados los datos de prueba para la presentación, como pide el TP final
 * ("el entorno, los servicios y los datos de prueba deberán estar preparados antes").
 * Todo pasa por las APIs reales con tokens del Keycloak compartido; nada se inserta
 * directamente en la base.
 *
 *   node integracion/m6-grupo12/preparar-presentacion.mjs
 *
 * Correrlo una vez, después de levantar.mjs y antes de presentar. Guarda los IDs
 * generados en integracion/m6-grupo12/.presentacion.json (ignorado por git).
 *
 * Qué deja listo:
 *  - Agenda: email de cliente1 y conductor1 (tomado de su propio token).
 *  - Un viaje real completo en M6 (avisos de llegada, inicio y fin ENVIADOS).
 *  - El pago de ese viaje informado por M7 (solo id y rol) → comprobante PDF (RF-8.4/8.5).
 *  - Una reserva de M9 creada y confirmada (RF-8.2).
 *  - Tres tickets de soporte en distintos estados (RF-8.7).
 *  - Un aviso FALLIDO de un cliente que M8 no conoce, para reintentar en vivo (RF-8.6).
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLIENTE,
  CONDUCTOR,
  CUENTAS,
  HERE,
  M8,
  OPERADOR,
  call,
  check,
  crearViaje,
  esperarServicios,
  finalizar,
  generarQr,
  iniciar,
  items,
  llegar,
  personToken,
  publicarEvento,
  serviceToken,
  sleep,
  terminar,
} from './lib.mjs';

const ids = { generadoEn: new Date().toISOString() };
const seccion = (titulo) => console.log(`\n▶ ${titulo}`);
const soloIdYRol = (u, rol) => [{ usuarioId: u.id, rol, canalesPreferidos: ['EMAIL'] }];

try {
  await esperarServicios();
  const clienteJwt = await personToken(CLIENTE);
  const conductorJwt = await personToken(CONDUCTOR);
  const operadorJwt = await personToken(OPERADOR);
  const m5Jwt = await serviceToken(CUENTAS.M5);
  const m7Jwt = await serviceToken(CUENTAS.M7);
  const m9Jwt = await serviceToken(CUENTAS.M9);

  seccion('Agenda de contactos: cliente1 y conductor1 entran a M8 con su token');
  for (const [nombre, jwt] of [['cliente1', clienteJwt], ['conductor1', conductorJwt]]) {
    const res = await call(M8, 'GET', '/api/v1/tickets?page=0&size=1', { bearer: jwt });
    check(`${nombre} usó M8`, res.status === 200, `HTTP ${res.status}`);
  }

  seccion('Viaje real completo en M6 (llegada → QR → inicio → fin)');
  const viaje = await crearViaje(m5Jwt);
  ids.viajeCompleto = viaje.tripId;
  check('M5 creó el viaje en M6', viaje.status === 201, `HTTP ${viaje.status} ${viaje.tripId ?? ''}`);
  check('Llegada del conductor', (await llegar(conductorJwt, viaje.tripId)).status === 200);
  const qr = await generarQr(clienteJwt, viaje.tripId);
  check('Inicio con QR validado por M8', (await iniciar(conductorJwt, viaje.tripId, qr.data?.token)).status === 200);
  check('Fin del viaje', (await finalizar(conductorJwt, viaje.tripId)).status === 200);

  seccion('M7 informa el pago del viaje (solo usuarioId y rol) → comprobante');
  ids.pagoId = randomUUID();
  const pago = await publicarEvento(m7Jwt, {
    tipo: 'PAGO_CAPTURADO',
    origen: 'M7',
    viajeId: viaje.tripId,
    pagoId: ids.pagoId,
    destinatarios: soloIdYRol(CLIENTE, 'CLIENTE'),
    detalle: { importe: { monto: 5200, moneda: 'ARS' } },
  });
  check('PAGO_CAPTURADO aceptado (token grupo-06, rol tarifas-be)', pago.status === 202, `HTTP ${pago.status}`);
  await sleep(3000);
  const comprobante = items((await call(M8, 'GET', `/api/v1/comprobantes?viajeId=${viaje.tripId}`, { bearer: operadorJwt })).data)[0];
  ids.comprobanteId = comprobante?.comprobanteId;
  check('Comprobante GENERADO', comprobante?.estado === 'GENERADO', comprobante?.codigoComprobante ?? 'sin comprobante');

  seccion('M9 informa una reserva creada y confirmada');
  ids.reservaId = randomUUID();
  for (const tipo of ['RESERVA_CREADA', 'RESERVA_CONFIRMADA']) {
    const res = await publicarEvento(m9Jwt, {
      tipo,
      origen: 'M9',
      reservaId: ids.reservaId,
      destinatarios: soloIdYRol(CLIENTE, 'CLIENTE'),
    });
    check(`${tipo} aceptado (token grupo-09, rol reservas-be)`, res.status === 202, `HTTP ${res.status}`);
  }

  seccion('Tickets de soporte de cliente1 sobre el viaje');
  const tickets = [
    ['Me cobraron dos veces el viaje', 'En el resumen de la tarjeta aparecen dos cargos por el mismo viaje.', []],
    ['Olvidé un paraguas en el vehículo', 'Lo dejé en el asiento trasero, es de color azul.', ['EN_REVISION']],
    ['El conductor no esperó en el punto de encuentro', 'Llegué un minuto tarde y ya no estaba.', ['EN_REVISION', 'RESUELTO']],
  ];
  // Regla de negocio: pasar a RESUELTO exige informar la resolución (si no, 422).
  const resoluciones = {
    RESUELTO: 'Se contactó al conductor y se reintegró la tarifa mínima de espera.',
  };
  ids.tickets = [];
  for (const [titulo, descripcion, transiciones] of tickets) {
    const creado = await call(M8, 'POST', '/api/v1/tickets', {
      bearer: clienteJwt,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { referencia: { tipo: 'VIAJE', id: viaje.tripId }, titulo, descripcion },
    });
    const ticketId = creado.data?.ticketId;
    let estado = creado.data?.estado;
    for (const nuevo of transiciones) {
      const body = { estado: nuevo, ...(resoluciones[nuevo] ? { resolucion: resoluciones[nuevo] } : {}) };
      const res = await call(M8, 'PATCH', `/api/v1/tickets/${ticketId}`, { bearer: operadorJwt, body });
      estado = res.data?.estado ?? estado;
    }
    ids.tickets.push({ ticketId, titulo, estado });
    check(`Ticket "${titulo}"`, creado.status === 201 && estado === (transiciones.at(-1) ?? 'ABIERTO'), estado);
  }

  seccion('Aviso FALLIDO: viaje real de un cliente que M8 todavía no conoce');
  ids.clienteSinContacto = randomUUID();
  const viajeSinContacto = await crearViaje(m5Jwt, { clientId: ids.clienteSinContacto });
  ids.viajeSinContacto = viajeSinContacto.tripId;
  check('M5 creó el viaje en M6', viajeSinContacto.status === 201, viajeSinContacto.tripId ?? `HTTP ${viajeSinContacto.status}`);
  check('Llegada del conductor (DriverArrived)', (await llegar(conductorJwt, viajeSinContacto.tripId)).status === 200);
  await sleep(3000);
  const avisos = items((await call(M8, 'GET', `/api/v1/notificaciones?referenciaId=${viajeSinContacto.tripId}&size=10`, { bearer: operadorJwt })).data);
  const fallida = avisos.find((n) => n.destinatarioId === ids.clienteSinContacto);
  ids.notificacionFallida = fallida?.notificacionId;
  check('Aviso al cliente sin contacto: FALLIDA', fallida?.estado === 'FALLIDA', fallida?.ultimoError ?? fallida?.estado ?? 'sin registro');
  check(
    'Aviso al conductor del mismo viaje: ENVIADA',
    avisos.some((n) => n.destinatarioId === CONDUCTOR.id && n.estado === 'ENVIADA'),
  );

  const archivo = join(HERE, '.presentacion.json');
  writeFileSync(archivo, `${JSON.stringify(ids, null, 2)}\n`);
  console.log(`
Datos de la presentación (guardados en ${archivo}):
  Viaje completo ............ ${ids.viajeCompleto}
  Comprobante ............... ${ids.comprobanteId ?? '—'}
  Reserva ................... ${ids.reservaId}
  Tickets ................... ${ids.tickets.map((t) => t.estado).join(', ')}
  Aviso FALLIDO ............. ${ids.notificacionFallida ?? '—'}
  Cliente sin contacto ...... ${ids.clienteSinContacto}

Para reintentar en vivo el aviso FALLIDO (RF-8.6), ver docs/PRESENTACION.md.`);
} catch (error) {
  check('Preparación interrumpida', false, error instanceof Error ? error.message : String(error));
}

terminar();
