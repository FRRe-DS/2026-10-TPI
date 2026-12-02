import { ArgumentsHost, NotFoundException, BadRequestException } from '@nestjs/common';
import { dirname } from 'path';

// El mismo Express que usa Nest (@nestjs/platform-express 10 trae Express 4), no el de
// la raíz del monorepo (Express 5, por swagger-ui-express). En Express 4 `app.router` lanza.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const express = require(
  require.resolve('express', { paths: [dirname(require.resolve('@nestjs/platform-express'))] }),
);
import {
  createAllowedMethodsResolver,
  expressRouteStack,
  routePatternToRegExp,
} from './allowed-methods';
import { ProblemDetailsFilter } from '../problem-details.filter';

function appWithRoutes() {
  const app = express();
  const noop = () => undefined;
  app.get('/api/v1/tickets', noop);
  app.post('/api/v1/tickets', noop);
  app.get('/api/v1/tickets/:ticketId', noop);
  app.patch('/api/v1/tickets/:ticketId', noop);
  app.post('/api/v1/eventos', noop);
  app.get('/api/v1/comprobantes/:comprobanteId/pdf', noop);
  return app;
}

describe('routePatternToRegExp', () => {
  it('acepta parámetros de un segmento y una barra final opcional', () => {
    const regex = routePatternToRegExp('/api/v1/tickets/:ticketId')!;
    expect(regex.test('/api/v1/tickets/abc-123')).toBe(true);
    expect(regex.test('/api/v1/tickets/abc-123/')).toBe(true);
    expect(regex.test('/api/v1/tickets/abc/historial')).toBe(false);
    expect(regex.test('/api/v1/tickets')).toBe(false);
  });

  it('ignora patrones con comodines', () => {
    expect(routePatternToRegExp('/docs/*')).toBeUndefined();
  });
});

describe('createAllowedMethodsResolver', () => {
  const app = appWithRoutes();
  const resolve = createAllowedMethodsResolver(() => expressRouteStack(app));

  it('junta los métodos de todas las capas de la misma ruta y agrega HEAD si hay GET', () => {
    expect(resolve('/api/v1/tickets')).toEqual(['GET', 'HEAD', 'POST']);
    expect(resolve('/api/v1/tickets/t-1')).toEqual(['GET', 'HEAD', 'PATCH']);
    expect(resolve('/api/v1/eventos')).toEqual(['POST']);
  });

  it('devuelve una lista vacía para rutas inexistentes', () => {
    expect(resolve('/api/v1/no-existe')).toEqual([]);
  });

  it('no falla si todavía no hay rutas registradas', () => {
    const empty = createAllowedMethodsResolver(() => undefined);
    expect(empty('/api/v1/tickets')).toEqual([]);
  });

  it('usa el Express de Nest, donde leer app.router lanza', () => {
    expect(() => app.router).toThrow();
    expect(expressRouteStack(app)?.length).toBeGreaterThan(0);
  });

  it('nunca lanza aunque falle la lectura de las rutas', () => {
    const broken = createAllowedMethodsResolver(() => {
      throw new Error('boom');
    });
    expect(broken('/api/v1/tickets')).toEqual([]);
    const throwingRouter = {
      get router() {
        throw new Error("'app.router' is deprecated!");
      },
    };
    expect(expressRouteStack(throwingRouter)).toBeUndefined();
  });
});

describe('ProblemDetailsFilter con métodos admitidos (405 del contrato)', () => {
  const app = appWithRoutes();
  const filter = new ProblemDetailsFilter(
    createAllowedMethodsResolver(() => expressRouteStack(app)),
  );

  function run(exception: unknown, method: string, url: string) {
    const headers: Record<string, string> = {};
    let statusCode = 0;
    let body: any;
    const response = {
      setHeader: (k: string, v: string) => {
        headers[k] = v;
      },
      status: (code: number) => {
        statusCode = code;
        return response;
      },
      json: (payload: unknown) => {
        body = payload;
      },
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method, url, originalUrl: url, headers: {} }),
      }),
    } as unknown as ArgumentsHost;
    filter.catch(exception, host);
    return { statusCode, headers, body };
  }

  it('responde 405 con Allow cuando la ruta existe pero el método no', () => {
    const res = run(
      new NotFoundException('Cannot DELETE /api/v1/tickets'),
      'DELETE',
      '/api/v1/tickets?page=0',
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe('GET, HEAD, POST');
    expect(res.body).toMatchObject({
      type: 'about:blank',
      title: 'Método no permitido',
      status: 405,
    });
  });

  it('mantiene 404 si la ruta no existe con ningún método', () => {
    const res = run(new NotFoundException('Cannot GET /api/v1/nada'), 'GET', '/api/v1/nada');
    expect(res.statusCode).toBe(404);
    expect(res.headers.Allow).toBeUndefined();
  });

  it('mantiene el 404 de un recurso inexistente en una ruta con ese método', () => {
    const res = run(
      new NotFoundException('Ticket no encontrado'),
      'GET',
      '/api/v1/tickets/no-existe',
    );
    expect(res.statusCode).toBe(404);
    expect(res.body.detail).toBe('Ticket no encontrado');
  });

  it('no toca otros errores', () => {
    const res = run(new BadRequestException('x'), 'DELETE', '/api/v1/tickets');
    expect(res.statusCode).toBe(400);
  });
});
