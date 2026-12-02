import {
  maskAmount,
  maskEmail,
  maskQrToken,
  maskSensitiveText,
} from './privacy-masking.util';

describe('privacy-masking.util (RNF-19 Privacidad y Enmascaramiento)', () => {
  describe('maskEmail', () => {
    it('debe enmascarar la parte local del correo electrónico en logs', () => {
      expect(maskEmail('juan.perez@ejemplo.com')).toBe('j***z@ejemplo.com');
      expect(maskEmail('ab@dominio.ar')).toBe('a***@dominio.ar');
      expect(maskEmail('a@ejemplo.com')).toBe('***@ejemplo.com');
      expect(maskEmail('a@b@c.com')).toBe('***');
      expect(maskEmail('')).toBe('***');
      expect(maskEmail(undefined)).toBe('***');
    });
  });

  describe('maskAmount', () => {
    it('debe ocultar el importe numérico exacto conservando solo la moneda válida', () => {
      expect(maskAmount(4500.75, 'ARS')).toBe('ARS ***.**');
      expect(maskAmount('12000', 'usd')).toBe('USD ***.**');
      expect(maskAmount(100, 123 as unknown as string)).toBe('ARS ***.**');
      expect(maskAmount(100, 'ARS invalid')).toBe('ARS ***.**');
    });
  });

  describe('maskQrToken', () => {
    it('debe ocultar el cuerpo del token QR dejando únicamente los últimos 4 caracteres si es largo', () => {
      expect(maskQrToken('qr_0123456789abcdef0123456789abcdef0123456789abcdef')).toBe('qr_***_cdef');
      expect(maskQrToken('abcd')).toBe('qr_***');
      expect(maskQrToken('   ')).toBe('qr_***');
      expect(maskQrToken('')).toBe('qr_***');
    });
  });

  describe('maskSensitiveText', () => {
    it('debe enmascarar emails, tarjetas de crédito (PAN) y DNI dentro de cadenas de log', () => {
      const rawLog =
        'Usuario luca@correo.com con DNI 42123456 pagó con tarjeta 4509 1234 5678 9010 y card_4509123456789010';
      const masked = maskSensitiveText(rawLog);

      expect(masked).not.toContain('luca@correo.com');
      expect(masked).toContain('l***a@correo.com');
      expect(masked).not.toContain('42123456');
      expect(masked).toContain('[DNI-ENMASCARADO]');
      expect(masked).not.toContain('4509 1234 5678 9010');
      expect(masked).not.toContain('4509123456789010');
      expect(masked).toContain('[TARJETA-ENMASCARADA]');
    });

    it('no debe corromper UUIDs, timestamps ni fechas ISO al enmascarar texto', () => {
      const safeLog =
        'trip=12345678-e29b-41d4-a716-446655440000 ts=1733097600000 date=2026-12-01 21-10-00';
      expect(maskSensitiveText(safeLog)).toBe(safeLog);
    });

    it('debe enmascarar montos monetarios y direcciones privadas en textos de log', () => {
      const rawLog =
        'Reintegro de ARS 4500.50 o $ 12500.00 para domicilio Av. Siempre Viva 742 y Calle Falsa 123';
      const masked = maskSensitiveText(rawLog);

      expect(masked).not.toContain('4500.50');
      expect(masked).not.toContain('12500.00');
      expect(masked).toContain('[MONTO-ENMASCARADO]');
      expect(masked).not.toContain('Siempre Viva 742');
      expect(masked).not.toContain('Calle Falsa 123');
      expect(masked).toContain('[DIRECCION-ENMASCARADA]');
    });

    it('ejecuta en tiempo lineal ante entradas patológicas sin sufrir ReDoS', () => {
      const evil = 'a@' + 'a.'.repeat(5000) + '!';
      const start = Date.now();
      const result = maskSensitiveText(evil);
      expect(Date.now() - start).toBeLessThan(200);
      expect(result).toBe(evil);
    });
  });
});
