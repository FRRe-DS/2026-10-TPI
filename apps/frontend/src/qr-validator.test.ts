import { afterEach, beforeEach, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { clearDevTokenCache } from './auth';
import {
  classifyQrValidationResponse,
  generateTripQr,
  mergeQrHistory,
  validateDriverQr,
  validateQrTtl,
  type GeneratedQrState,
} from './qr-validator';

describe('Validador de QR Conductor y Pasajero (RNF-15)', () => {
  beforeEach(() => clearDevTokenCache());
  afterEach(() => clearDevTokenCache());

  it('clasifica 200 OK como VALIDO con metadatos del viaje', () => {
    const result = classifyQrValidationResponse(200, {
      qrId: 'qr-1',
      viajeId: 'trip-100',
      usadoEn: '2026-12-01T15:00:00.000Z',
      valido: true,
      token: 'tok-abc',
      mensaje: 'Inicio habilitado',
    });

    assert.equal(result.status, 'VALIDO');
    assert.equal(result.httpStatus, 200);
    assert.equal(result.viajeId, 'trip-100');
    assert.equal(result.usadoEn, '2026-12-01T15:00:00.000Z');
  });

  it('clasifica 404 como NO_ENCONTRADO', () => {
    const result = classifyQrValidationResponse(404, {
      title: 'No encontrado',
      detail: 'Código QR no encontrado o inválido.',
    });

    assert.equal(result.status, 'NO_ENCONTRADO');
    assert.equal(result.httpStatus, 404);
    assert.match(result.badgeLabel, /404/);
  });

  it('clasifica 409 /errores/qr-usado como YA_USADO', () => {
    const result = classifyQrValidationResponse(409, {
      type: '/errores/qr-usado',
      title: 'El QR ya fue usado',
      detail: 'El código QR ya fue utilizado anteriormente.',
    });

    assert.equal(result.status, 'YA_USADO');
    assert.equal(result.httpStatus, 409);
    assert.equal(result.errorType, '/errores/qr-usado');
  });

  it('clasifica 409 /errores/qr-reemplazado como REEMPLAZADO', () => {
    const result = classifyQrValidationResponse(409, {
      type: '/errores/qr-reemplazado',
      title: 'El QR fue reemplazado',
      detail: 'El código QR fue reemplazado por uno más reciente para el mismo viaje.',
    });

    assert.equal(result.status, 'REEMPLAZADO');
    assert.equal(result.httpStatus, 409);
    assert.equal(result.errorType, '/errores/qr-reemplazado');
  });

  it('clasifica 422 /errores/qr-expirado como EXPIRADO', () => {
    const result = classifyQrValidationResponse(422, {
      type: '/errores/qr-expirado',
      title: 'El QR ha expirado',
      detail: 'El código QR ha expirado (tiempo de validez agotado).',
    });

    assert.equal(result.status, 'EXPIRADO');
    assert.equal(result.httpStatus, 422);
    assert.equal(result.errorType, '/errores/qr-expirado');
  });

  it('clasifica 422 /errores/qr-viaje-invalido como VIAJE_INVALIDO', () => {
    const result = classifyQrValidationResponse(422, {
      type: '/errores/qr-viaje-invalido',
      title: 'El QR no corresponde al viaje indicado',
      detail: 'El código QR no corresponde a este viaje.',
    });

    assert.equal(result.status, 'VIAJE_INVALIDO');
    assert.equal(result.httpStatus, 422);
  });

  it('generateTripQr y validateDriverQr consumen las rutas canónicas del contrato con JWT e Idempotency-Key', async () => {
    clearDevTokenCache();
    const originalFetch = globalThis.fetch;
    const calls: { url: string; headers: Headers; body: unknown }[] = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith('/auth/dev/token')) {
        return new Response(
          JSON.stringify({ access_token: 'dev-jwt-token', expires_in: 900 }),
          { status: 200 },
        );
      }
      calls.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith('/viajes/trip-qr-1/qr')) {
        return new Response(
          JSON.stringify({
            qrId: 'qr-uuid-1',
            viajeId: 'trip-qr-1',
            estado: 'VIGENTE',
            token: 'token-xyz',
            expiraEn: '2026-12-01T15:10:00.000Z',
            validezSegundos: 300,
          }),
          { status: 201 },
        );
      }
      if (url.endsWith('/qr/validaciones')) {
        return new Response(
          JSON.stringify({
            type: '/errores/qr-usado',
            detail: 'Ya consumido',
          }),
          { status: 409 },
        );
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;

    try {
      const qr = await generateTripQr('http://localhost:3000/api/v1', {
        viajeId: 'trip-qr-1',
        clienteId: 'cli-1',
        validezSegundos: 300,
      });
      assert.equal(qr.token, 'token-xyz');
      assert.equal(qr.estado, 'VIGENTE');

      const validation = await validateDriverQr('http://localhost:3000/api/v1', {
        token: 'token-xyz',
        viajeId: 'trip-qr-1',
      });
      assert.equal(validation.status, 'YA_USADO');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, 'http://localhost:3000/api/v1/viajes/trip-qr-1/qr');
      assert.equal(calls[0].headers.get('Authorization'), 'Bearer dev-jwt-token');
      assert.ok(
        (calls[0].headers.get('Idempotency-Key') ?? '').length >= 1,
        'generateTripQr debe enviar Idempotency-Key',
      );
      assert.notEqual(
        calls[0].headers.get('Idempotency-Key'),
        calls[1].headers.get('Idempotency-Key'),
        'cada acción del usuario usa una Idempotency-Key distinta',
      );
      assert.deepEqual(calls[0].body, { clienteId: 'cli-1', validezSegundos: 300 });
      assert.equal(calls[1].url, 'http://localhost:3000/api/v1/qr/validaciones');
      assert.equal(calls[1].headers.get('Authorization'), 'Bearer dev-jwt-token');
      assert.ok(
        (calls[1].headers.get('Idempotency-Key') ?? '').length >= 1,
        'validateDriverQr debe enviar Idempotency-Key',
      );
    } finally {
      globalThis.fetch = originalFetch;
      clearDevTokenCache();
    }
  });
  it('clasifica 409 qr-usado como YA_USADO aunque el detalle mencione "reemplazado"', () => {
    const result = classifyQrValidationResponse(409, {
      type: '/errores/qr-usado',
      title: 'El QR ya fue usado',
      detail: 'El código QR ya fue utilizado o reemplazado.',
    });
    assert.equal(result.status, 'YA_USADO');
    assert.equal(result.errorType, '/errores/qr-usado');
  });

  it('sin type específico (about:blank) usa el texto: "utilizado o reemplazado" es YA_USADO', () => {
    const result = classifyQrValidationResponse(409, {
      type: 'about:blank',
      detail: 'El código QR ya fue utilizado o reemplazado.',
    });
    assert.equal(result.status, 'YA_USADO');
  });

  it('no clasifica 422 /errores/idempotencia-conflicto como VIAJE_INVALIDO', () => {
    const result = classifyQrValidationResponse(422, {
      type: '/errores/idempotencia-conflicto',
      title: 'Idempotency-Key reutilizada',
      detail: 'La Idempotency-Key ya se usó con un cuerpo distinto.',
    });
    assert.equal(result.status, 'ERROR');
    assert.equal(result.errorType, '/errores/idempotencia-conflicto');
  });

  it('acepta un 200 estricto del contrato ({ qrId, viajeId, usadoEn }) como VALIDO', () => {
    const result = classifyQrValidationResponse(200, {
      qrId: '550e8400-e29b-41d4-a716-446655440001',
      viajeId: '550e8400-e29b-41d4-a716-446655440010',
      usadoEn: '2026-12-03T10:00:00.000Z',
    });
    assert.equal(result.status, 'VALIDO');
    assert.equal(result.qrId, '550e8400-e29b-41d4-a716-446655440001');
  });

  it('no acepta un 200 con valido:false', () => {
    const result = classifyQrValidationResponse(200, { valido: false, qrId: 'qr-1' });
    assert.equal(result.status, 'ERROR');
  });

  it('clasifica 401, 403 y 500 con estados explícitos', () => {
    assert.equal(classifyQrValidationResponse(401, { title: 'No autenticado' }).status, 'NO_AUTENTICADO');
    assert.equal(classifyQrValidationResponse(403, { title: 'Prohibido' }).status, 'SIN_PERMISO');
    const serverError = classifyQrValidationResponse(500, { title: 'Error interno' });
    assert.equal(serverError.status, 'ERROR');
    assert.equal(serverError.httpStatus, 500);
  });

  it('validateQrTtl acepta sólo enteros entre 30 y 3600', () => {
    assert.deepEqual(validateQrTtl(300), { ok: true, value: 300 });
    assert.deepEqual(validateQrTtl('30'), { ok: true, value: 30 });
    assert.deepEqual(validateQrTtl(3600), { ok: true, value: 3600 });
    for (const invalid of [-10, 0, 29, 3601, 12.5, '', 'abc', Number.NaN]) {
      assert.equal(validateQrTtl(invalid).ok, false, `debería rechazar ${String(invalid)}`);
    }
  });

  it('generateTripQr rechaza un TTL inválido sin llamar al backend', async () => {
    const originalFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response(null, { status: 500 });
    }) as typeof fetch;
    try {
      await assert.rejects(
        generateTripQr('http://api', { viajeId: 'v-1', clienteId: 'c-1', validezSegundos: -10 }),
        /entre 30 y 3600/,
      );
      assert.equal(called, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('generateTripQr falla si la respuesta no trae un token', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input).endsWith('/auth/dev/token')) {
        return new Response(JSON.stringify({ access_token: 'jwt', expires_in: 900 }), { status: 200 });
      }
      return new Response(JSON.stringify({ qrId: 'qr-1', estado: 'VIGENTE' }), { status: 201 });
    }) as typeof fetch;
    try {
      await assert.rejects(
        generateTripQr('http://api', { viajeId: 'v-1', clienteId: 'c-1', validezSegundos: 300 }),
        /sin un token/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('mergeQrHistory no duplica tokens y marca REEMPLAZADO el vigente previo del mismo viaje', () => {
    const base = (token: string, viajeId: string, estado: GeneratedQrState['estado'] = 'VIGENTE'): GeneratedQrState => ({
      qrId: `qr-${token}`,
      viajeId,
      clienteId: 'c-1',
      estado,
      token,
      expiraEn: '2026-12-03T10:05:00.000Z',
      validezSegundos: 300,
    });
    let history: GeneratedQrState[] = [];
    history = mergeQrHistory(history, base('t1', 'v-1'));
    history = mergeQrHistory(history, base('t2', 'v-2'));
    history = mergeQrHistory(history, base('t3', 'v-1'));
    history = mergeQrHistory(history, base('t3', 'v-1')); // replay idempotente: mismo token

    assert.deepEqual(history.map((h) => h.token), ['t3', 't2', 't1']);
    assert.equal(history.find((h) => h.token === 't1')?.estado, 'REEMPLAZADO');
    assert.equal(history.find((h) => h.token === 't2')?.estado, 'VIGENTE');
    assert.equal(history.find((h) => h.token === 't3')?.estado, 'VIGENTE');
  });
});
