import { ROLES_KEY } from '../../../../common/auth/auth.decorators';
import { DocumentsController } from './documents.controller';

/**
 * Las rutas viejas del panel (fuera del contrato) no verifican que el recurso sea del
 * usuario que llama. Por eso no pueden admitir CLIENTE: si lo admitieran, un cliente
 * podría bajar o reenviar el comprobante de otro, o generar un QR a nombre de otro
 * pasajero. Las rutas del contrato sí admiten CLIENTE porque verifican la propiedad.
 */
describe('DocumentsController: roles de las rutas fuera del contrato', () => {
  const rolesOf = (handler: keyof DocumentsController): string[] =>
    Reflect.getMetadata(ROLES_KEY, DocumentsController.prototype[handler]) ?? [];

  it.each([
    ['generateQr', 'POST /documents/qr/generate'],
    ['downloadPdf', 'GET /documents/receipts/:tripId/download'],
    ['resendReceipt', 'POST /documents/receipts/resend'],
  ] as const)('%s (%s) no admite CLIENTE', (handler, _ruta) => {
    const roles = rolesOf(handler);
    expect(roles.length).toBeGreaterThan(0);
    expect(roles).not.toContain('CLIENTE');
  });

  it.each([
    ['generarQrViaje', 'POST /viajes/{viajeId}/qr'],
    ['descargarComprobantePdf', 'GET /comprobantes/{id}/pdf'],
    ['reenviarComprobanteUnificado', 'POST /comprobantes/{id}/reenvios'],
  ] as const)('%s (%s) del contrato sigue admitiendo CLIENTE', (handler, _ruta) => {
    expect(rolesOf(handler)).toContain('CLIENTE');
  });
});
