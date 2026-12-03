import { createIntegrationApp, IntegrationApp } from './support/integration-app';

/**
 * Pruebas de INTEGRACIÓN del flujo de tickets de soporte (RF-8.7): HTTP + Prisma +
 * PostgreSQL temporal (Testcontainers). Requieren Docker: `npm run test:integration`.
 *
 * Cobertura CRUD sobre endpoints EXISTENTES:
 *   Create (POST) · Read (GET lista / GET detalle) · Update (PATCH estado).
 * No existe un endpoint DELETE en producción (y no se agregó solo para esta demo):
 * el borrado de datos entre pruebas lo hace el arnés con TRUNCATE protegido por el guardián.
 */
describe('Tickets de soporte — API + Prisma + PostgreSQL temporal (CRUD sobre endpoints existentes)', () => {
  let ctx: IntegrationApp;
  let operadorJwt: string;
  let clienteJwt: string;

  const TICKETS = '/api/v1/tickets';
  const CLIENTE = 'usr-it-001';
  const ticketNuevo = (id = 'trip-it-ticket') => ({
    referencia: { tipo: 'VIAJE', id },
    titulo: 'Tarifa debitada incorrecta',
    descripcion: 'Se cobró un recargo que no figuraba en la cotización del viaje.',
  });

  const crear = (body: object = ticketNuevo(), jwt = clienteJwt) =>
    ctx.http().post(TICKETS).set('Authorization', jwt).send(body);
  const leer = (path = '', jwt = operadorJwt) =>
    ctx.http().get(`${TICKETS}${path}`).set('Authorization', jwt);
  const cambiar = (ticketId: string, body: object) =>
    ctx.http().patch(`${TICKETS}/${ticketId}`).set('Authorization', operadorJwt).send(body);
  const estadoEnBase = async (id: string) =>
    (await ctx.prisma.supportTicket.findUniqueOrThrow({ where: { id } })).status;

  beforeAll(async () => {
    ctx = await createIntegrationApp();
    operadorJwt = ctx.issueBearerToken({ sub: 'operador-it-1', role: 'OPERADOR' });
    clienteJwt = ctx.issueBearerToken({ sub: CLIENTE, role: 'CLIENTE' });
  }, 120_000);

  beforeEach(async () => {
    await ctx.database.reset();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('CREATE: crea un ticket (201) ABIERTO a nombre del usuario del token y lo persiste', async () => {
    // El usuario sale del token: un usuarioId ajeno en el cuerpo no cambia el dueño.
    const res = await crear({ ...ticketNuevo(), usuarioId: 'otro-usuario' }).expect(201);

    expect(res.body).toMatchObject({
      ticketId: expect.any(String),
      codigoTicket: expect.stringMatching(/^TCK-2026-[0-9A-F]{6}$/),
      referencia: { tipo: 'VIAJE', id: 'trip-it-ticket' },
      estado: 'ABIERTO',
      usuarioId: CLIENTE,
    });

    const row = await ctx.prisma.supportTicket.findUniqueOrThrow({ where: { id: res.body.ticketId } });
    expect(row.ticketNumber).toBe(res.body.codigoTicket);
    expect(row.status).toBe('OPEN');
    expect(row.createdBy).toBe(CLIENTE);
  });

  it('CREATE: rechaza con 400 un ticket inválido y no persiste nada', async () => {
    await crear({ ...ticketNuevo(), titulo: '' }).expect(400);

    expect(await ctx.prisma.supportTicket.count()).toBe(0);
  });

  it('READ: obtiene por UUID y por código, lista con filtros y responde 404 si no existe', async () => {
    const a = await crear(ticketNuevo('trip-it-A')).expect(201);
    await crear(ticketNuevo('trip-it-B')).expect(201);

    const byId = await leer(`/${a.body.ticketId}`).expect(200);
    expect(byId.body.codigoTicket).toBe(a.body.codigoTicket);

    const byNumber = await leer(`/${a.body.codigoTicket}`).expect(200);
    expect(byNumber.body.ticketId).toBe(a.body.ticketId);

    const all = await leer().expect(200);
    expect(all.body.totalElementos).toBe(2);

    const filtered = await leer('?referenciaId=trip-it-A').expect(200);
    expect(filtered.body.items).toHaveLength(1);
    expect(filtered.body.items[0].ticketId).toBe(a.body.ticketId);

    await leer('/00000000-0000-0000-0000-000000000000').expect(404);
  });

  it('PERMISOS: un conductor no ve los tickets de otro usuario, ni en la lista ni por id', async () => {
    const conductorJwt = ctx.issueBearerToken({ sub: 'conductor-it-1', role: 'CONDUCTOR' });
    const ajeno = await crear().expect(201);

    const lista = await leer('', conductorJwt).expect(200);
    expect(lista.body.totalElementos).toBe(0);
    // Filtrar por el dueño tampoco los muestra.
    const filtrada = await leer(`?usuarioId=${CLIENTE}`, conductorJwt).expect(200);
    expect(filtrada.body.totalElementos).toBe(0);

    await leer(`/${ajeno.body.ticketId}`, conductorJwt).expect(403);
    await leer(`/${ajeno.body.ticketId}/historial`, conductorJwt).expect(403);
    // La ruta vieja, que no verificaba el dueño, ya no existe.
    await ctx.http().get('/api/v1/support/tickets').set('Authorization', conductorJwt).expect(404);
  });

  it('UPDATE: recorre ABIERTO → EN_REVISION → RESUELTO → CERRADO y persiste cada estado', async () => {
    const { ticketId } = (await crear().expect(201)).body;

    await cambiar(ticketId, { estado: 'EN_REVISION' }).expect(200);
    expect(await estadoEnBase(ticketId)).toBe('IN_PROGRESS');

    await cambiar(ticketId, { estado: 'RESUELTO', resolucion: 'Reintegro emitido.' }).expect(200);
    const resolved = await ctx.prisma.supportTicket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.resolutionNote).toBe('Reintegro emitido.');

    await cambiar(ticketId, { estado: 'CERRADO' }).expect(200);
    expect(await estadoEnBase(ticketId)).toBe('CLOSED');
  });

  it('UPDATE: 409 en una transición inválida o un ticket CERRADO, 422 sin resolución y 404 si no existe', async () => {
    const { ticketId } = (await crear().expect(201)).body;

    // ABIERTO → RESUELTO no está permitido (debe pasar por EN_REVISION).
    await cambiar(ticketId, { estado: 'RESUELTO', resolucion: 'Listo.' }).expect(409);
    expect(await estadoEnBase(ticketId)).toBe('OPEN');

    await cambiar(ticketId, { estado: 'EN_REVISION' }).expect(200);
    await cambiar(ticketId, { estado: 'RESUELTO' }).expect(422);
    await cambiar(ticketId, { estado: 'RESUELTO', resolucion: 'Listo.' }).expect(200);
    await cambiar(ticketId, { estado: 'CERRADO' }).expect(200);
    await cambiar(ticketId, { estado: 'ABIERTO' }).expect(409); // CERRADO es final

    await cambiar('00000000-0000-0000-0000-000000000000', { estado: 'EN_REVISION' }).expect(404);
  });

  it('CANÓNICO (/api/v1/tickets): crea, resuelve, reabre (RESUELTO -> EN_REVISION) y persiste historial paginado en PostgreSQL', async () => {
    const operadorJwt = ctx.issueBearerToken({ sub: 'operador-canon-1', role: 'OPERADOR' });

    const created = await ctx
      .http()
      .post('/api/v1/tickets')
      .set('Authorization', clienteJwt)
      .set('Idempotency-Key', 'idem-it-ticket-01')
      .send({
        referencia: { tipo: 'VIAJE', id: 'trip-canon-reopen-01' },
        titulo: 'Objeto olvidado en el vehículo',
        descripcion: 'Dejé una mochila en el asiento trasero al bajar.',
      })
      .expect(201);

    const ticketId = created.body.ticketId;
    expect(created.body.estado).toBe('ABIERTO');

    await ctx
      .http()
      .patch(`/api/v1/tickets/${ticketId}`)
      .set('Authorization', operadorJwt)
      .send({ estado: 'EN_REVISION', motivo: 'Contactando al conductor' })
      .expect(200);

    await ctx
      .http()
      .patch(`/api/v1/tickets/${ticketId}`)
      .set('Authorization', operadorJwt)
      .send({ estado: 'RESUELTO', resolucion: 'Conductor confirmó entrega en base' })
      .expect(200);

    // Reapertura RESUELTO -> EN_REVISION (RF-8.7 / PR #12)
    const reopened = await ctx
      .http()
      .patch(`/api/v1/tickets/${ticketId}`)
      .set('Authorization', operadorJwt)
      .send({ estado: 'EN_REVISION', motivo: 'Pasajero indica que aún no retiró el objeto' })
      .expect(200);

    expect(reopened.body.estado).toBe('EN_REVISION');

    const historialPage0 = await ctx
      .http()
      .get(`/api/v1/tickets/${ticketId}/historial?page=0&size=2`)
      .set('Authorization', clienteJwt)
      .expect(200);

    expect(historialPage0.body).toMatchObject({
      page: 0,
      size: 2,
      totalElementos: 3,
      totalPaginas: 2,
    });
    expect(historialPage0.body.items).toHaveLength(2);

    const historialPage1 = await ctx
      .http()
      .get(`/api/v1/tickets/${ticketId}/historial?page=1&size=2`)
      .set('Authorization', clienteJwt)
      .expect(200);

    expect(historialPage1.body.items).toHaveLength(1);
    expect(historialPage1.body.items[0]).toMatchObject({
      estadoAnterior: 'RESUELTO',
      estadoNuevo: 'EN_REVISION',
      actorId: 'operador-canon-1',
      motivo: 'Pasajero indica que aún no retiró el objeto',
    });

    const msgRows = await ctx.prisma.ticketMessage.findMany({
      where: { ticketId, senderRole: 'HISTORIAL_ESTADO' },
    });
    expect(msgRows).toHaveLength(3);
  });
});
