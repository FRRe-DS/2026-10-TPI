import { InvalidQrPayloadException } from './exceptions/invalid-qr-payload.exception';

/**
 * Formato estricto de token QR opaco (RNF-19 / OpenAPI):
 * prefijo `qr_` seguido únicamente de 32 a 64 dígitos hexadecimales minúsculos,
 * sin embeber tripId, passengerId ni ningún dato del usuario.
 */
export const OPAQUE_QR_TOKEN_REGEX = /^qr_[0-9a-f]{32,64}$/;
const PURE_DIGITS_QR_REGEX = /^qr_\d+$/;

/**
 * Valida que el contenido codificado dentro de la imagen QR sea exclusivamente un token
 * opaco criptográfico y no exponga JSON, URLs, correos, DNI, tarjetas ni identificadores
 * personales (RNF-19).
 */
export function assertOpaqueQrPayload(
  qrPayload: string,
  forbiddenPersonalValues: (string | undefined | null)[] = [],
): void {
  if (!qrPayload || typeof qrPayload !== 'string' || !qrPayload.trim()) {
    throw new InvalidQrPayloadException(
      'RNF-19: El payload del QR debe ser un token opaco no vacío.',
    );
  }

  const trimmed = qrPayload.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.includes('://')) {
    throw new InvalidQrPayloadException(
      'RNF-19: El código QR no puede contener objetos JSON ni URLs; solo el token opaco.',
    );
  }

  if (!OPAQUE_QR_TOKEN_REGEX.test(trimmed) || PURE_DIGITS_QR_REGEX.test(trimmed)) {
    throw new InvalidQrPayloadException(
      'RNF-19: El código QR solo debe contener un token opaco criptográfico con formato válido.',
    );
  }

  const normalizedToken = trimmed.toLowerCase();
  for (const personalValue of forbiddenPersonalValues) {
    const cleanVal = personalValue?.trim();
    if (cleanVal && cleanVal.length >= 6 && normalizedToken.includes(cleanVal.toLowerCase())) {
      throw new InvalidQrPayloadException(
        'RNF-19: El token QR no debe incluir datos personales del pasajero o del viaje en su payload.',
      );
    }
  }
}
