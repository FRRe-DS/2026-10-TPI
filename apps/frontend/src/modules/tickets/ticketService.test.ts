import { afterEach, beforeEach, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { clearDevTokenCache, setManualBearerToken } from '../../auth';
import {
  buildTicketFilterQuery,
  createTicket,
  getAllowedTransitions,
  getStatusBadgeConfig,
  normalizeStatus,
  formatTicketDate,
  updateTicketStatus,
  listTickets,
  getTicketDetail,
  getTicketHistory,
  TicketApiError,
} from './ticketService';

const API = 'http://localhost:3000/api/v1';

/** Respuesta de /auth/dev/token que refleja el rol y sub pedidos, para verificar la identidad usada. */
function devTokenResponse(init?: RequestInit): Response {
  const body = JSON.parse(String(init?.body ?? '{}'));
  return new Response(
    JSON.stringify({ access_token: `dev-${body.role}-${body.sub}`, expires_in: 900 }),
    { status: 200 },
  );
}

describe('Ticket Service & State Machine Unit Tests (RNF-15)', () => {
  // Aísla el caché de tokens y el token manual entre pruebas.
  beforeEach(() => {
    setManualBearerToken('');
    clearDevTokenCache();
  });
  afterEach(() => {
    setManualBearerToken('');
    clearDevTokenCache();
  });

  describe('buildTicketFilterQuery', () => {
    it('retorna string vacío cuando no hay filtros activos ni paginación', () => {
      const q = buildTicketFilterQuery({});
      assert.equal(q, '');
    });

    it('no incluye estado cuando es TODOS', () => {
      const q = buildTicketFilterQuery({ estado: 'TODOS' });
      assert.equal(q, '');
    });

    it('serializa correctamente estado, referenciaId, page y size', () => {
      const q = buildTicketFilterQuery({
        estado: 'EN_REVISION',
        referenciaId: 'trip-9921',
        page: 2,
        size: 15,
      });

      assert.match(q, /estado=EN_REVISION/);
      assert.match(q, /referenciaId=trip-9921/);
      assert.match(q, /page=2/);
      assert.match(q, /size=15/);
    });

    it('recorta espacios en blanco en referenciaId', () => {
      const q = buildTicketFilterQuery({ referenciaId: '   res-501   ' });
      assert.equal(q, '?referenciaId=res-501');
    });
  });

  describe('getAllowedTransitions y normalizeStatus', () => {
    it('normaliza correctamente estados en español e inglés', () => {
      assert.equal(normalizeStatus('OPEN'), 'ABIERTO');
      assert.equal(normalizeStatus('abierto'), 'ABIERTO');
      assert.equal(normalizeStatus('IN_PROGRESS'), 'EN_REVISION');
      assert.equal(normalizeStatus('EN_REVISION'), 'EN_REVISION');
      assert.equal(normalizeStatus('RESOLVED'), 'RESUELTO');
      assert.equal(normalizeStatus('resuelto'), 'RESUELTO');
      assert.equal(normalizeStatus('CLOSED'), 'CERRADO');
      assert.equal(normalizeStatus('cerrado'), 'CERRADO');
    });

    it('ABIERTO solo puede avanzar a EN_REVISION', () => {
      assert.deepEqual(getAllowedTransitions('ABIERTO'), ['EN_REVISION']);
      assert.deepEqual(getAllowedTransitions('OPEN'), ['EN_REVISION']);
    });

    it('EN_REVISION solo puede avanzar a RESUELTO', () => {
      assert.deepEqual(getAllowedTransitions('EN_REVISION'), ['RESUELTO']);
      assert.deepEqual(getAllowedTransitions('IN_PROGRESS'), ['RESUELTO']);
    });

    it('RESUELTO puede reabrirse (EN_REVISION) o cerrarse definitivamente (CERRADO)', () => {
      assert.deepEqual(getAllowedTransitions('RESUELTO'), ['EN_REVISION', 'CERRADO']);
      assert.deepEqual(getAllowedTransitions('RESOLVED'), ['EN_REVISION', 'CERRADO']);
    });

    it('CERRADO es un estado terminal que no admite transiciones', () => {
      assert.deepEqual(getAllowedTransitions('CERRADO'), []);
      assert.deepEqual(getAllowedTransitions('CLOSED'), []);
    });
  });

  describe('updateTicketStatus', () => {
    it('falla con 422 si se intenta pasar a RESUELTO sin resolución de al menos 5 letras', async () => {
      await assert.rejects(
        async () => {
          await updateTicketStatus('http://localhost:3000/api/v1', 'tck-123', {
            estado: 'RESUELTO',
            resolucion: 'ok',
          });
        },
        (err: unknown) => {
          assert(err instanceof TicketApiError);
          assert.equal(err.statusCode, 422);
          assert.match(err.message, /mínimo 5 caracteres/);
          return true;
        },
      );
    });

    it('falla con 400 si el ID de ticket está vacío', async () => {
      await assert.rejects(
        async () => {
          await updateTicketStatus('http://localhost:3000/api/v1', '   ', {
            estado: 'EN_REVISION',
          });
        },
        (err: unknown) => {
          assert(err instanceof TicketApiError);
          assert.equal(err.statusCode, 400);
          return true;
        },
      );
    });

    it('envía petición PATCH con estado y resolución válidos', async () => {
      const originalFetch = globalThis.fetch;
      let requestedUrl = '';
      let requestedMethod = '';
      let requestedBody = '';

      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(input);
        if (urlStr.includes('/auth/dev/token')) {
          return new Response(JSON.stringify({ access_token: 'fake-jwt', expires_in: 3600 }), {
            status: 200,
          });
        }
        requestedUrl = urlStr;
        requestedMethod = init?.method || 'GET';
        requestedBody = String(init?.body || '');
        return new Response(
          JSON.stringify({
            ticketId: 'tck-123',
            codigoTicket: 'TCK-2026-0001',
            estado: 'RESUELTO',
            resolucion: 'Reembolso acreditado satisfactoriamente',
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const result = await updateTicketStatus('http://localhost:3000/api/v1', 'tck-123', {
          estado: 'RESUELTO',
          resolucion: 'Reembolso acreditado satisfactoriamente',
        });

        assert.equal(requestedMethod, 'PATCH');
        assert.match(requestedUrl, /\/tickets\/tck-123/);
        const parsed = JSON.parse(requestedBody);
        assert.equal(parsed.estado, 'RESUELTO');
        assert.equal(parsed.resolucion, 'Reembolso acreditado satisfactoriamente');
        assert.equal(result.estado, 'RESUELTO');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('propaga error 409 Conflict si el backend rechaza una transición ilegal', async () => {
      const originalFetch = globalThis.fetch;

      globalThis.fetch = (async (input: string | URL | Request) => {
        const urlStr = String(input);
        if (urlStr.includes('/auth/dev/token')) {
          return new Response(JSON.stringify({ access_token: 'fake-jwt', expires_in: 3600 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            title: 'Transición de estado inválida',
            detail: 'Un ticket cerrado no puede modificarse.',
          }),
          { status: 409 },
        );
      }) as typeof fetch;

      try {
        await assert.rejects(
          async () => {
            await updateTicketStatus('http://localhost:3000/api/v1', 'tck-closed', {
              estado: 'EN_REVISION',
              motivo: 'Intento de reapertura ilegal',
            });
          },
          (err: unknown) => {
            assert(err instanceof TicketApiError);
            assert.equal(err.statusCode, 409);
            assert.match(err.message, /Un ticket cerrado no puede modificarse/);
            return true;
          },
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('listTickets, getTicketDetail y getTicketHistory', () => {
    it('listTickets maneja respuesta paginada unificada', async () => {
      const originalFetch = globalThis.fetch;

      globalThis.fetch = (async (input: string | URL | Request) => {
        const urlStr = String(input);
        if (urlStr.includes('/auth/dev/token')) {
          return new Response(JSON.stringify({ access_token: 'fake-jwt', expires_in: 3600 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            page: 0,
            size: 10,
            totalElementos: 1,
            totalPaginas: 1,
            items: [
              {
                ticketId: 'tck-1',
                codigoTicket: 'TCK-2026-0001',
                estado: 'ABIERTO',
                titulo: 'Cobro duplicado',
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const res = await listTickets('http://localhost:3000/api/v1', { estado: 'ABIERTO' });
        assert.equal(res.totalElementos, 1);
        assert.equal(res.items.length, 1);
        assert.equal(res.items[0].codigoTicket, 'TCK-2026-0001');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('getTicketHistory consulta el endpoint /tickets/:id/historial', async () => {
      const originalFetch = globalThis.fetch;
      let requestedUrl = '';

      globalThis.fetch = (async (input: string | URL | Request) => {
        const urlStr = String(input);
        if (urlStr.includes('/auth/dev/token')) {
          return new Response(JSON.stringify({ access_token: 'fake-jwt', expires_in: 3600 }), {
            status: 200,
          });
        }
        requestedUrl = urlStr;
        return new Response(
          JSON.stringify({
            page: 0,
            size: 50,
            totalElementos: 2,
            totalPaginas: 1,
            items: [
              {
                estadoAnterior: 'ABIERTO',
                estadoNuevo: 'EN_REVISION',
                actorId: 'operador-1',
                cambiadoEn: '2026-11-29T12:00:00Z',
              },
              {
                estadoAnterior: 'EN_REVISION',
                estadoNuevo: 'RESUELTO',
                actorId: 'operador-1',
                motivo: 'Solucionado con nota',
                cambiadoEn: '2026-11-29T12:30:00Z',
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const res = await getTicketHistory('http://localhost:3000/api/v1', 'tck-audit');
        assert.match(requestedUrl, /\/tickets\/tck-audit\/historial\?page=0&size=50/);
        assert.equal(res.items.length, 2);
        assert.equal(res.items[1].estadoNuevo, 'RESUELTO');
        assert.equal(res.items[1].motivo, 'Solucionado con nota');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('getTicketDetail', () => {
    it('consulta /tickets/:id con JWT de OPERADOR y devuelve el ticket', async () => {
      const originalFetch = globalThis.fetch;
      const seen: { url: string; auth: string | null }[] = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/auth/dev/token')) return devTokenResponse(init);
        seen.push({ url, auth: new Headers(init?.headers).get('Authorization') });
        return new Response(JSON.stringify({ ticketId: 'tck-1', estado: 'ABIERTO' }), { status: 200 });
      }) as typeof fetch;

      try {
        const ticket = await getTicketDetail(API, ' TCK-2026-000123 ');
        assert.equal(ticket.ticketId, 'tck-1');
        assert.equal(seen[0].url, `${API}/tickets/TCK-2026-000123`);
        assert.equal(seen[0].auth, 'Bearer dev-OPERADOR-m8-dashboard-operator');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('propaga 404 como TicketApiError con el detalle RFC 9457', async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith('/auth/dev/token')) return devTokenResponse(init);
        return new Response(JSON.stringify({ detail: 'Ticket inexistente' }), { status: 404 });
      }) as typeof fetch;

      try {
        await assert.rejects(getTicketDetail(API, 'tck-x'), (err: unknown) => {
          assert.ok(err instanceof TicketApiError);
          assert.equal(err.statusCode, 404);
          assert.equal(err.message, 'Ticket inexistente');
          return true;
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('falla con 400 si el ID está vacío', async () => {
      await assert.rejects(getTicketDetail(API, '   '), (err: unknown) => {
        assert.ok(err instanceof TicketApiError);
        assert.equal(err.statusCode, 400);
        return true;
      });
    });
  });

  describe('createTicket', () => {
    const validPayload = {
      referenciaId: '550e8400-e29b-41d4-a716-446655440010',
      referenciaTipo: 'VIAJE' as const,
      titulo: 'Cobro duplicado',
      descripcion: 'Se cobró dos veces el mismo viaje.',
      usuarioId: 'c1e00000-0000-4000-8000-000000000001',
      rol: 'CLIENTE' as const,
      idempotencyKey: 'idem-ticket-1',
    };

    it('envía JWT del usuario (rol + sub), Idempotency-Key y un cuerpo TicketNuevo estricto', async () => {
      const originalFetch = globalThis.fetch;
      let captured: { url: string; headers: Headers; body: any } | null = null;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/auth/dev/token')) return devTokenResponse(init);
        captured = { url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
        return new Response(JSON.stringify({ ticketId: 'tck-new', estado: 'ABIERTO' }), { status: 201 });
      }) as typeof fetch;

      try {
        const created = await createTicket(API, validPayload);
        assert.equal(created.ticketId, 'tck-new');
        assert.ok(captured);
        const req = captured as { url: string; headers: Headers; body: any };
        assert.equal(req.url, `${API}/tickets`);
        assert.equal(req.headers.get('Authorization'), 'Bearer dev-CLIENTE-c1e00000-0000-4000-8000-000000000001');
        assert.equal(req.headers.get('Idempotency-Key'), 'idem-ticket-1');
        assert.deepEqual(req.body, {
          referencia: { tipo: 'VIAJE', id: '550e8400-e29b-41d4-a716-446655440010' },
          titulo: 'Cobro duplicado',
          descripcion: 'Se cobró dos veces el mismo viaje.',
        });
        assert.equal('usuarioId' in req.body, false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('usa el rol CONDUCTOR cuando se reporta como conductor', async () => {
      const originalFetch = globalThis.fetch;
      let auth: string | null = null;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith('/auth/dev/token')) return devTokenResponse(init);
        auth = new Headers(init?.headers).get('Authorization');
        return new Response(JSON.stringify({ ticketId: 'tck-c' }), { status: 201 });
      }) as typeof fetch;

      try {
        await createTicket(API, { ...validPayload, rol: 'CONDUCTOR', usuarioId: 'c0d00000-0000-4000-8000-000000000001' });
        assert.equal(auth, 'Bearer dev-CONDUCTOR-c0d00000-0000-4000-8000-000000000001');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('rechaza tipos de referencia fuera del enum oficial sin llamar al backend', async () => {
      const originalFetch = globalThis.fetch;
      let called = false;
      globalThis.fetch = (async () => {
        called = true;
        return new Response(null, { status: 500 });
      }) as typeof fetch;
      try {
        await assert.rejects(
          createTicket(API, { ...validPayload, referenciaTipo: 'OTRO' as any }),
          /VIAJE, RESERVA o PAGO/,
        );
        await assert.rejects(createTicket(API, { ...validPayload, titulo: 'x'.repeat(151) }), /150/);
        await assert.rejects(createTicket(API, { ...validPayload, idempotencyKey: ' ' }), /Idempotency-Key/);
        assert.equal(called, false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('explica el 403 cuando el JWT manual es de OPERADOR', async () => {
      const originalFetch = globalThis.fetch;
      setManualBearerToken('Bearer jwt-operador-keycloak');
      let auth: string | null = null;
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        auth = new Headers(init?.headers).get('Authorization');
        return new Response(JSON.stringify({ title: 'Forbidden' }), { status: 403 });
      }) as typeof fetch;

      try {
        await assert.rejects(createTicket(API, validPayload), (err: unknown) => {
          assert.ok(err instanceof TicketApiError);
          assert.equal(err.statusCode, 403);
          assert.match(err.message, /no admite OPERADOR/);
          return true;
        });
        assert.equal(auth, 'Bearer jwt-operador-keycloak');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('getStatusBadgeConfig', () => {
    it('devuelve etiqueta y colores por estado canónico, en español o inglés', () => {
      assert.equal(getStatusBadgeConfig('ABIERTO').label, 'Abierto');
      assert.equal(getStatusBadgeConfig('IN_PROGRESS').label, 'En Revisión');
      assert.equal(getStatusBadgeConfig('resolved').label, 'Resuelto');
      assert.equal(getStatusBadgeConfig('CLOSED').label, 'Cerrado');
      const cfg = getStatusBadgeConfig('RESUELTO');
      assert.match(cfg.bg, /emerald/);
      assert.match(cfg.text, /emerald/);
      assert.match(cfg.border, /emerald/);
    });
  });

  describe('formatTicketDate', () => {
    it('retorna guión largo para fecha vacía o undefined', () => {
      assert.equal(formatTicketDate(undefined), '—');
      assert.equal(formatTicketDate(''), '—');
    });

    it('formatea fecha ISO válida', () => {
      const res = formatTicketDate('2026-11-29T14:30:00Z');
      assert.match(res, /29/);
      assert.match(res, /11/);
      assert.match(res, /2026/);
    });
  });
});
