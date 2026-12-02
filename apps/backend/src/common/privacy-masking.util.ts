/**
 * Utilidades transversales de enmascaramiento de datos sensibles para logs (RNF-19).
 *
 * Los logs de consola deben enmascarar correos electrónicos, montos financieros,
 * tokens opacos, números de tarjeta (PAN) y DNI.
 */

const EMAIL_PATTERN =
  /(?<![a-zA-Z0-9._%+-])[a-zA-Z0-9._%+-]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}/g;
const CARD_PAN_PATTERN =
  /(?<!\d)(?:3[47]\d{2}[ -]\d{6}[ -]\d{5}|[3-6]\d{3}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?|[3-6]\d{12,18})(?!\d)/g;
const DNI_PATTERN = /(?<![0-9A-Za-z-])\d{7,8}(?![0-9A-Za-z-])/g;
const CURRENCY_CODE_PATTERN = /^[A-Za-z]{3}$/;
const AMOUNT_TEXT_PATTERN =
  /(?:\b(?:ARS|USD|EUR)\s*\d+(?:[.,]\d{1,2})?|\$\s*\d+(?:[.,]\d{1,2})?)/gi;
const ADDRESS_PATTERN =
  /\b(?:calle|av\.?|avenida|pasaje|pje\.?|boulevard|blvd\.?|domicilio|direcci[oó]n)\s+[A-Za-zÀ-ÿ0-9°º.,\s-]{3,40}\s+\d{1,5}\b/gi;

/**
 * Enmascara una dirección de correo electrónico para logs de consola (ej. "p***o@ejemplo.com").
 */
export function maskEmail(email?: string | null): string {
  if (!email || typeof email !== 'string') {
    return '***';
  }
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (
    atIndex <= 0 ||
    atIndex !== trimmed.lastIndexOf('@') ||
    atIndex === trimmed.length - 1
  ) {
    return '***';
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (local.length <= 1) {
    return `***@${domain}`;
  }
  if (local.length === 2) {
    return `${local[0]}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

/**
 * Enmascara un monto monetario para evitar exponer importes en logs de consola.
 */
export function maskAmount(_amount?: number | string | null, currency: unknown = 'ARS'): string {
  const curr =
    typeof currency === 'string' && CURRENCY_CODE_PATTERN.test(currency.trim())
      ? currency.trim().toUpperCase()
      : 'ARS';
  return `${curr} ***.**`;
}

/**
 * Enmascara un token opaco de QR en logs de consola conservando solo los últimos 4 caracteres hex.
 * Nunca expone tokens cortos (< 12 caracteres) ni espacios.
 */
export function maskQrToken(token?: string | null): string {
  if (!token || typeof token !== 'string') {
    return 'qr_***';
  }
  const trimmed = token.trim();
  if (!trimmed || trimmed.length < 12) {
    return 'qr_***';
  }
  return `qr_***_${trimmed.slice(-4)}`;
}

/**
 * Enmascara correos, números de tarjeta (PAN) y DNI en textos libres de log.
 */
export function maskSensitiveText(text?: string | null): string {
  if (!text || typeof text !== 'string') {
    return '';
  }
  return text
    .replace(EMAIL_PATTERN, (full) => maskEmail(full))
    .replace(CARD_PAN_PATTERN, '[TARJETA-ENMASCARADA]')
    .replace(DNI_PATTERN, '[DNI-ENMASCARADO]')
    .replace(AMOUNT_TEXT_PATTERN, '[MONTO-ENMASCARADO]')
    .replace(ADDRESS_PATTERN, '[DIRECCION-ENMASCARADA]');
}
