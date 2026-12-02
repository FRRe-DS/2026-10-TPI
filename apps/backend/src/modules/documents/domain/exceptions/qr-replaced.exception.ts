/**
 * Excepción de dominio pura: el código QR fue reemplazado por uno más reciente
 * para el mismo viaje y ya no puede ser utilizado (RF-8.3).
 */
export class QrReplacedException extends Error {
  readonly type = '/errores/qr-reemplazado';
  readonly title = 'El QR fue reemplazado';

  constructor(
    message = 'El código QR fue reemplazado por uno más reciente para el mismo viaje y ya no es válido.',
  ) {
    super(message);
    this.name = 'QrReplacedException';
  }
}
