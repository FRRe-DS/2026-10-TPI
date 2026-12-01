import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { clearDevTokenCache } from './auth';
import {
  classifyQrValidationResponse,
  generateTripQr,
  validateDriverQr,
} from './qr-validator';

describe('Validador de QR Conductor y Pasajero (RNF-15)', () => {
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

  it('clasifica 409 /errores/qr-usado como YA_CONSUMIDO', () => {
    const result = classifyQrValidationResponse(409, {
      type: '/errores/qr-usado',
      title: 'El QR ya fue usado',
      detail: 'El código QR ya fue utilizado anteriormente.',
    });

    assert.equal(result.status, 'YA_CONSUMIDO');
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
      assert.equal(validation.status, 'YA_CONSUMIDO');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, 'http://localhost:3000/api/v1/viajes/trip-qr-1/qr');
      assert.equal(calls[0].headers.get('Authorization'), 'Bearer dev-jwt-token');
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
});
