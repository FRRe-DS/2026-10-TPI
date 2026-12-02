import { Controller, Get, INestApplication, NotFoundException, Param, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { ProblemDetailsFilter } from '../problem-details.filter';
import { createAllowedMethodsResolver, expressRouteStack } from './allowed-methods';

@Controller('tickets')
class TicketsDemoController {
  @Get()
  list() {
    return [];
  }

  @Post()
  create() {
    return { ok: true };
  }

  @Get(':ticketId')
  one(@Param('ticketId') ticketId: string) {
    throw new NotFoundException(`Ticket ${ticketId} no encontrado`);
  }
}

/**
 * Con una app Nest real (la misma plataforma Express que corre en Docker): un método no
 * definido en una ruta existente responde 405 + Allow, y el proceso sigue vivo.
 */
describe('405 Method Not Allowed con la app Nest real', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TicketsDemoController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(
      new ProblemDetailsFilter(
        createAllowedMethodsResolver(() =>
          expressRouteStack(app.getHttpAdapter().getInstance()),
        ),
      ),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('DELETE /tickets → 405 con Allow y problem+json', async () => {
    const res = await request(app.getHttpServer()).delete('/api/v1/tickets');
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET, HEAD, POST');
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({ title: 'Método no permitido', status: 405 });
  });

  it('PUT /tickets/:id → 405 y la app sigue respondiendo', async () => {
    const res = await request(app.getHttpServer()).put('/api/v1/tickets/t-1');
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET, HEAD');
    const after = await request(app.getHttpServer()).get('/api/v1/tickets');
    expect(after.status).toBe(200);
  });

  it('ruta inexistente → 404 sin Allow', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nada');
    expect(res.status).toBe(404);
    expect(res.headers.allow).toBeUndefined();
  });

  it('recurso inexistente en ruta válida → conserva el 404 del controlador', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/tickets/no-existe');
    expect(res.status).toBe(404);
    expect(res.body.detail).toBe('Ticket no-existe no encontrado');
  });
});
