/**
 * Excepción de dominio pura: el payload del código QR viola los invariantes de privacidad (RNF-19).
 */
export class InvalidQrPayloadException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidQrPayloadException';
  }
}
