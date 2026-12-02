import * as zlib from 'zlib';
import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import { EventsController, EventoEntradaDto } from '../../simulator/events.controller';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { PdfKitReceiptPdfAdapter } from '../infrastructure/adapters/pdfkit-receipt-pdf.adapter';
import { DocumentsController } from '../infrastructure/controllers/documents.controller';
import { PrismaReceiptRepository } from '../infrastructure/persistence/prisma-receipt.repository';
import { DocumentsService } from './documents.service';
import { evaluateEventReceiptEligibility } from './receipt-policy.util';
import { GenerateReceiptPdfUseCase } from './use-cases/generate-receipt-pdf.use-case';
import { IssueReceiptUseCase } from './use-cases/issue-receipt.use-case';
import { RegisterReceiptUseCase } from './use-cases/register-receipt.use-case';
import { ResendReceiptUseCase } from './use-cases/resend-receipt.use-case';

function extractPdfText(buf: Buffer): string {
  const latin = buf.toString('latin1');
  const lines: string[] = [];
  const re = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(latin))) {
    const start = match.index + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const content = zlib.inflateSync(buf.subarray(start, end)).toString('latin1');
      for (const tj of content.matchAll(/\[(.*?)\]\s*TJ/gs)) {
        let line = '';
        for (const h of tj[1].matchAll(/<([0-9a-fA-F]+)>/g)) {
          line += Buffer.from(h[1], 'hex').toString('latin1');
        }
        lines.push(line);
      }
      for (const t of content.matchAll(/\((.*?)\)\s*Tj/g)) {
        lines.push(t[1]);
      }
    } catch {
      // Ignorar streams no comprimidos con Flate
    }
  }
  return lines.join('\n');
}

function createFakePrismaForReceipts() {
  const rows: any[] = [];
  let seq = 0;

  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    documentReceipt: {
      findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
        return (
          rows.find((r) => {
            if (where.paymentId !== undefined && r.paymentId !== where.paymentId) return false;
            if (where.tripId !== undefined && r.tripId !== where.tripId) return false;
            if (where.id !== undefined && r.id !== where.id) return false;
            return true;
          }) ?? null
        );
      }),
      findMany: jest.fn().mockImplementation(async ({ where }: any) => {
        return rows.filter((r) => {
          if (where?.tripId !== undefined && r.tripId !== where.tripId) return false;
          if (where?.paymentId !== undefined && r.paymentId !== where.paymentId) return false;
          return true;
        });
      }),
      create: jest.fn().mockImplementation(async ({ data }: any) => {
        seq++;
        const row = {
          id: `rec-uuid-${seq}`,
          receiptCode: data.receiptCode,
          tripId: data.tripId ?? null,
          paymentId: data.paymentId ?? null,
          passengerId: data.passengerId,
          amount: { toString: () => String(data.amount) },
          currency: data.currency,
          fileUrl: null,
          metadata: data.metadata ?? {},
          createdAt: new Date('2026-11-30T18:00:00.000Z'),
        };
        rows.push(row);
        return row;
      }),
    },
  };

  const prisma = {
    $transaction: jest.fn().mockImplementation(async (cb: (t: any) => Promise<any>) => cb(tx)),
    documentReceipt: tx.documentReceipt,
  };

  return { prisma, rows, tx };
}

describe('Tarea 4/5 — Comprobantes e importes reales M6–M7–M8', () => {
  it('1. TripCompleted / VIAJE_FINALIZADO sin importe no emite comprobante pero conserva las notificaciones', async () => {
    const { prisma, rows } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const issueUseCase = new IssueReceiptUseCase(
      new RegisterReceiptUseCase(repo),
      new GenerateReceiptPdfUseCase(new PdfKitReceiptPdfAdapter()),
    );
    const notifSend = jest.fn().mockResolvedValue({ success: true, id: 'n-1', status: 'SENT' });
    const controller = new EventsController(
      { send: notifSend } as unknown as NotificationsService,
      issueUseCase,
    );

    const dto: EventoEntradaDto = {
      eventoId: '11111111-1111-4111-8111-000000000001',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T18:00:00.000Z',
      viajeId: 'trip-no-amount-1',
      destinatarios: [
        { usuarioId: 'cli-1', rol: 'CLIENTE', email: 'cli1@ejemplo.com' },
        { usuarioId: 'drv-1', rol: 'CONDUCTOR' },
      ],
      detalle: { tipoVehiculo: 'AUTO' },
    };

    await controller.recibirEvento(dto);

    expect(rows).toHaveLength(0);
    expect(notifSend).toHaveBeenCalledTimes(2);
    expect(notifSend.mock.calls[0][0].attachments).toBeUndefined();
  });

  it('2 & 3. PAGO_CAPTURADO válido de M7 emite comprobante con importe real y pagoId, y repetido no duplica ni cambia fecha', async () => {
    const { prisma, rows } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const registerUseCase = new RegisterReceiptUseCase(repo);
    const issueUseCase = new IssueReceiptUseCase(
      registerUseCase,
      new GenerateReceiptPdfUseCase(new PdfKitReceiptPdfAdapter()),
    );

    const eligibility = evaluateEventReceiptEligibility({
      tipo: 'PAGO_CAPTURADO',
      viajeId: 'trip-m7-1',
      pagoId: 'pay-m7-1',
      destinatarios: [
        { usuarioId: 'cli-m7', rol: 'CLIENTE', email: 'cli.m7@ejemplo.com' },
      ],
      detalle: { importe: { monto: 7850.5, moneda: 'ARS' } },
    });

    expect(eligibility.eligible).toBe(true);
    if (!eligibility.eligible) return;

    const first = await issueUseCase.execute(eligibility.data);
    const second = await issueUseCase.execute(eligibility.data);

    expect(rows).toHaveLength(1);
    expect(first.receipt.paymentId).toBe('pay-m7-1');
    expect(first.receipt.amount).toBe(7850.5);
    expect(first.receipt.currency).toBe('ARS');
    expect(first.receipt.motivo).toBe('PAGO');
    expect(second.receipt.id).toBe(first.receipt.id);
    expect(second.receipt.receiptCode).toBe(first.receipt.receiptCode);
    expect(second.receipt.issuedAt.toISOString()).toBe(first.receipt.issuedAt.toISOString());

    // PDF contiene datos financieros reales
    const text = extractPdfText(first.pdf!);
    expect(text).toContain('ID de viaje: trip-m7-1');
    expect(text).toContain('Pasajero: cli.m7@ejemplo.com');
    expect(text).toContain('Total abonado: ARS 7850.50');
  });

  it('3b. PAGO_CAPTURADO sin importe o sin viajeId/pagoId no fabrica monto 3500 ni comprobante ficticio', () => {
    const sinImporte = evaluateEventReceiptEligibility({
      tipo: 'PAGO_CAPTURADO',
      viajeId: 'trip-m7-2',
      pagoId: 'pay-m7-2',
      destinatarios: [{ usuarioId: 'cli-2', rol: 'CLIENTE', email: 'c@ejemplo.com' }],
    });
    expect(sinImporte.eligible).toBe(false);

    const sinViajeId = evaluateEventReceiptEligibility({
      tipo: 'PAGO_CAPTURADO',
      pagoId: 'pay-m7-2',
      destinatarios: [{ usuarioId: 'cli-2', rol: 'CLIENTE', email: 'c@ejemplo.com' }],
      detalle: { importe: { monto: 5000, moneda: 'ARS' } },
    });
    expect(sinViajeId.eligible).toBe(false);

    const sinPagoId = evaluateEventReceiptEligibility({
      tipo: 'PAGO_CAPTURADO',
      viajeId: 'trip-m7-2',
      destinatarios: [{ usuarioId: 'cli-2', rol: 'CLIENTE', email: 'c@ejemplo.com' }],
      detalle: { importe: { monto: 5000, moneda: 'ARS' } },
    });
    expect(sinPagoId.eligible).toBe(false);
  });

  it('4. VIAJE_FINALIZADO y PAGO_CAPTURADO del mismo viaje no duplican comprobante, rechazan conflicto financiero y distinguen REINTEGRO', async () => {
    const { prisma, rows } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const registerUseCase = new RegisterReceiptUseCase(repo);

    // M6 con importe explícito -> crea comprobante de cobro
    const fromM6 = await registerUseCase.execute({
      tripId: 'trip-combo-m6-m7',
      passengerId: 'cli-combo',
      passengerEmail: 'cli.combo@ejemplo.com',
      amount: 4200,
      currency: 'ARS',
      motivo: 'FINALIZACION_VIAJE',
    });

    // M7 PAGO_CAPTURADO con mismo importe -> reutiliza el existente sin duplicar
    const fromM7SameAmount = await registerUseCase.execute({
      tripId: 'trip-combo-m6-m7',
      paymentId: 'pay-combo-1',
      passengerId: 'cli-combo',
      passengerEmail: 'cli.combo@ejemplo.com',
      amount: 4200,
      currency: 'ARS',
      motivo: 'PAGO',
    });
    expect(fromM7SameAmount.id).toBe(fromM6.id);
    expect(rows).toHaveLength(1);

    // M7 PAGO_CAPTURADO con importe distinto -> conflicto 409 (no sobrescribe silenciosamente)
    await expect(
      registerUseCase.execute({
        tripId: 'trip-combo-m6-m7',
        paymentId: 'pay-combo-conflict',
        passengerId: 'cli-combo',
        passengerEmail: 'cli.combo@ejemplo.com',
        amount: 9999,
        currency: 'ARS',
        motivo: 'PAGO',
      }),
    ).rejects.toThrow(ConflictException);
    expect(rows).toHaveLength(1);

    // M7 REINTEGRO_REGISTRADO del mismo viaje -> se distingue de PAGO y genera comprobante de reintegro propio
    const refund = await registerUseCase.execute({
      tripId: 'trip-combo-m6-m7',
      paymentId: 'ref-combo-1',
      passengerId: 'cli-combo',
      passengerEmail: 'cli.combo@ejemplo.com',
      amount: 4200,
      currency: 'ARS',
      motivo: 'REINTEGRO',
    });
    expect(refund.id).not.toBe(fromM6.id);
    expect(refund.motivo).toBe('REINTEGRO');
    expect(refund.paymentId).toBe('ref-combo-1');
    expect(rows).toHaveLength(2);

    // Reentrega del mismo REINTEGRO -> idempotente
    const refundRepeat = await registerUseCase.execute({
      tripId: 'trip-combo-m6-m7',
      paymentId: 'ref-combo-1',
      passengerId: 'cli-combo',
      passengerEmail: 'cli.combo@ejemplo.com',
      amount: 4200,
      currency: 'ARS',
      motivo: 'REINTEGRO',
    });
    expect(refundRepeat.id).toBe(refund.id);
    expect(rows).toHaveLength(2);
  });

  it('5. Importe negativo, NaN, Infinity o moneda inválida se rechazan en RegisterReceiptUseCase y POST /eventos', async () => {
    const { prisma } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const registerUseCase = new RegisterReceiptUseCase(repo);

    for (const badAmount of [-1, -0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        registerUseCase.execute({
          tripId: 'trip-bad',
          passengerId: 'cli-bad',
          passengerEmail: 'cli@ejemplo.com',
          amount: badAmount,
          currency: 'ARS',
        }),
      ).rejects.toThrow(BadRequestException);
    }

    await expect(
      registerUseCase.execute({
        tripId: 'trip-bad',
        passengerId: 'cli-bad',
        passengerEmail: 'cli@ejemplo.com',
        amount: 1000,
        currency: 'pesos',
      }),
    ).rejects.toThrow(BadRequestException);

    const eventsController = new EventsController(
      { send: jest.fn() } as unknown as NotificationsService,
      { execute: jest.fn() } as unknown as IssueReceiptUseCase,
    );

    await expect(
      eventsController.recibirEvento({
        eventoId: 'evt-bad-amount',
        tipo: 'PAGO_CAPTURADO',
        origen: 'M7',
        ocurridoEn: '2026-11-30T18:00:00Z',
        viajeId: 'trip-bad-1',
        pagoId: 'pay-bad-1',
        destinatarios: [{ usuarioId: 'cli-1', rol: 'CLIENTE', email: 'a@b.com' }],
        detalle: { importe: { monto: -100, moneda: 'ARS' } },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('6. Importe cero (0) es admitido según contrato (Importe.monto minimum: 0) y se refleja en el PDF', async () => {
    const { prisma, rows } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const registerUseCase = new RegisterReceiptUseCase(repo);
    const generatePdfUseCase = new GenerateReceiptPdfUseCase(new PdfKitReceiptPdfAdapter());
    const issueUseCase = new IssueReceiptUseCase(registerUseCase, generatePdfUseCase);

    const eligibility = evaluateEventReceiptEligibility({
      tipo: 'PAGO_CAPTURADO',
      viajeId: 'trip-zero-fare',
      pagoId: 'pay-zero-fare',
      destinatarios: [{ usuarioId: 'cli-zero', rol: 'CLIENTE', email: 'zero@ejemplo.com' }],
      detalle: { importe: { monto: 0, moneda: 'ARS' } },
    });

    expect(eligibility.eligible).toBe(true);
    if (!eligibility.eligible) return;

    const issued = await issueUseCase.execute(eligibility.data);
    expect(rows).toHaveLength(1);
    expect(issued.receipt.amount).toBe(0);
    expect(extractPdfText(issued.pdf!)).toContain('Total abonado: ARS 0.00');
  });

  it('7 & 9 & 10. Cliente sin email registra comprobante sin correo sintético, genera PDF con passengerId y rechaza reenvío con 422', async () => {
    const { prisma } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const registerUseCase = new RegisterReceiptUseCase(repo);
    const generatePdfUseCase = new GenerateReceiptPdfUseCase(new PdfKitReceiptPdfAdapter());
    const notifSend = jest.fn();
    const resendUseCase = new ResendReceiptUseCase(
      repo,
      generatePdfUseCase,
      { send: notifSend } as unknown as NotificationsService,
    );
    const documentsService = new DocumentsService(
      {} as any,
      {} as any,
      repo,
      resendUseCase,
    );
    const controller = new DocumentsController(
      documentsService,
      generatePdfUseCase,
      registerUseCase,
    );

    const created = await controller.registrarComprobanteUnificado({
      viajeId: 'trip-no-email-1',
      pagoId: 'pay-no-email-1',
      clienteId: 'usr-sin-email-42',
      importe: { monto: 2500, moneda: 'ARS' },
      motivo: 'PAGO',
    });

    expect(created.clienteId).toBe('usr-sin-email-42');
    expect(created.clienteEmail).toBeUndefined();
    expect(JSON.stringify(created)).not.toContain('@notificaciones.m8.local');

    // PDF sin email muestra el identificador real del cliente (no vacío ni sintético)
    const persisted = (await repo.findByTripId('trip-no-email-1'))!;
    expect(persisted.passengerEmail).toBe('');
    const pdfBytes = await generatePdfUseCase.execute({
      tripId: persisted.tripId,
      passengerEmail: persisted.passengerEmail,
      passengerId: persisted.passengerId,
      amount: persisted.amount,
      currency: persisted.currency,
      issuedAt: persisted.issuedAt,
    });
    const pdfText = extractPdfText(Buffer.from(pdfBytes));
    expect(pdfText).toContain('Pasajero: usr-sin-email-42');
    expect(pdfText).toContain('Total abonado: ARS 2500.00');
    expect(pdfText).not.toContain('@notificaciones.m8.local');

    // Reenvío por EMAIL sin email registrado -> 422 sin enviar correo ni afirmar éxito
    await expect(
      controller.reenviarComprobanteUnificado(persisted.id, { canal: 'EMAIL' }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(notifSend).not.toHaveBeenCalled();

    // ResendReceiptUseCase también rechaza emails sintéticos directamente
    await expect(
      resendUseCase.execute({
        tripId: persisted.tripId,
        email: 'usr-sin-email-42@notificaciones.m8.local',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(notifSend).not.toHaveBeenCalled();
  });

  it('8. Con email válido y dos destinatarios (CLIENTE + CONDUCTOR), el PDF solo se adjunta al CLIENTE y nunca al CONDUCTOR', async () => {
    const { prisma } = createFakePrismaForReceipts();
    const repo = new PrismaReceiptRepository(prisma as unknown as PrismaService);
    const issueUseCase = new IssueReceiptUseCase(
      new RegisterReceiptUseCase(repo),
      new GenerateReceiptPdfUseCase(new PdfKitReceiptPdfAdapter()),
    );
    const notifSend = jest.fn().mockResolvedValue({ success: true, id: 'n-ok', status: 'SENT' });
    const controller = new EventsController(
      { send: notifSend } as unknown as NotificationsService,
      issueUseCase,
    );

    await controller.recibirEvento({
      eventoId: '88888888-aaaa-4888-8888-888888888888',
      tipo: 'PAGO_CAPTURADO',
      origen: 'M7',
      ocurridoEn: '2026-11-30T18:10:00Z',
      viajeId: 'trip-pdf-client-only',
      pagoId: 'pay-pdf-client-only',
      destinatarios: [
        { usuarioId: 'cli-pdf', rol: 'CLIENTE', email: 'cliente.real@ejemplo.com' },
        { usuarioId: 'drv-pdf', rol: 'CONDUCTOR', email: 'conductor.real@ejemplo.com' },
      ],
      detalle: { importe: { monto: 5300, moneda: 'ARS' } },
    });

    expect(notifSend).toHaveBeenCalledTimes(2);
    const clienteCall = notifSend.mock.calls.find(([arg]) => arg.recipientUserId === 'cli-pdf')![0];
    const conductorCall = notifSend.mock.calls.find(([arg]) => arg.recipientUserId === 'drv-pdf')![0];

    expect(clienteCall.recipient).toBe('cliente.real@ejemplo.com');
    expect(clienteCall.attachments).toHaveLength(1);
    expect(conductorCall.recipient).toBe('conductor.real@ejemplo.com');
    expect(conductorCall.attachments).toBeUndefined();
  });
});
