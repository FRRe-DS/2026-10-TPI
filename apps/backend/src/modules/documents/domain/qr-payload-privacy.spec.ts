import { InvalidQrPayloadException } from './exceptions/invalid-qr-payload.exception';
import { assertOpaqueQrPayload } from './qr-payload-privacy';

describe('qr-payload-privacy (RNF-19 Invariante de Dominio)', () => {
  it('acepta un token criptográfico genuinamente opaco sin datos personales', () => {
    const validToken = 'qr_0123456789abcdef0123456789abcdef0123456789abcdef';
    expect(() =>
      assertOpaqueQrPayload(validToken, ['usr-passenger-99', 'juan@test.com', '40111222']),
    ).not.toThrow();
  });

  it('rechaza JSON, URLs, emails, PANs, DNIs, dígitos puros y tripIds embebidos con InvalidQrPayloadException', () => {
    const invalidPayloads = [
      '',
      '   ',
      '{"token":"qr_1","passengerId":"usr-1","dni":"40111222"}',
      'https://api.m8.local/qr?dni=40111222&email=a@b.com',
      'qr_trip-123_0123456789abcdef0123456789abcdef',
      'qr_4509123456789010_0123456789abcdef0123456789abcdef',
      'qr_40123456_0123456789abcdef0123456789abcdef',
      'qr_123456789012345678901234567890123456789012345678',
    ];

    for (const payload of invalidPayloads) {
      expect(() => assertOpaqueQrPayload(payload)).toThrow(InvalidQrPayloadException);
      expect(() => assertOpaqueQrPayload(payload)).toThrow(/RNF-19/);
    }
  });

  it('rechaza coincidencia case-insensitive con forbiddenPersonalValues de >= 6 caracteres', () => {
    const token = 'qr_abcdef0123456789abcdef0123456789abcdef0123456789';
    expect(() => assertOpaqueQrPayload(token, ['ABCDEF012345'])).toThrow(
      InvalidQrPayloadException,
    );
  });
});
