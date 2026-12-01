import { NotificationChannelDto } from './dto/send-notification.dto';
import { resolveNotificationDeliveryTarget } from './notification-channel.resolver';

describe('resolveNotificationDeliveryTarget', () => {
  it('selecciona EMAIL con la dirección real cuando el destinatario informa un email válido', () => {
    const resolved = resolveNotificationDeliveryTarget({
      usuarioId: 'usr-1',
      rol: 'CLIENTE',
      email: 'cliente@ejemplo.com',
    });

    expect(resolved).toEqual({
      channel: NotificationChannelDto.EMAIL,
      recipient: 'cliente@ejemplo.com',
      deliverable: true,
    });
  });

  it('no inventa direcciones sintéticas y marca no entregable cuando faltan email y teléfono', () => {
    const resolved = resolveNotificationDeliveryTarget({
      usuarioId: 'usr-sin-contacto',
      rol: 'CLIENTE',
    });

    expect(resolved.deliverable).toBe(false);
    expect(resolved.channel).toBe(NotificationChannelDto.EMAIL);
    expect(resolved.recipient).toBe('usr-sin-contacto');
    expect(resolved.recipient).not.toContain('@notificaciones.m8.local');
    expect(resolved.failureReason).toContain('No existe un medio de entrega disponible');
  });

  it('respeta preferencia explícita PUSH sin simular éxito cuando no hay proveedor configurado', () => {
    const resolved = resolveNotificationDeliveryTarget({
      usuarioId: 'usr-push-1',
      rol: 'CLIENTE',
      email: 'cliente@ejemplo.com',
      canalesPreferidos: ['PUSH'],
    });

    expect(resolved).toEqual({
      channel: NotificationChannelDto.PUSH,
      recipient: 'usr-push-1',
      deliverable: false,
      failureReason: 'No hay un proveedor configurado para el canal PUSH.',
    });
  });

  it('cae al siguiente canal preferido utilizable cuando canalesPreferidos incluye PUSH y EMAIL con email válido', () => {
    const resolved = resolveNotificationDeliveryTarget({
      usuarioId: 'usr-push-email',
      rol: 'CLIENTE',
      email: 'fallback@ejemplo.com',
      canalesPreferidos: ['PUSH', 'EMAIL'],
    });

    expect(resolved).toEqual({
      channel: NotificationChannelDto.EMAIL,
      recipient: 'fallback@ejemplo.com',
      deliverable: true,
    });
  });

  it('marca no entregable cuando canalesPreferidos es [PUSH, EMAIL] pero no se informó email', () => {
    const resolved = resolveNotificationDeliveryTarget({
      usuarioId: 'usr-push-no-email',
      rol: 'CONDUCTOR',
      canalesPreferidos: ['PUSH', 'EMAIL'],
    });

    expect(resolved.deliverable).toBe(false);
    expect(resolved.channel).toBe(NotificationChannelDto.PUSH);
    expect(resolved.recipient).toBe('usr-push-no-email');
    expect(resolved.recipient).not.toContain('@notificaciones.m8.local');
    expect(resolved.failureReason).toContain('PUSH');
    expect(resolved.failureReason).toContain('email');
  });

  it('trata un email inválido o vacío como ausencia de contacto sin fabricar uno sintético', () => {
    const resolved = resolveNotificationDeliveryTarget({
      usuarioId: 'usr-email-invalido',
      rol: 'CLIENTE',
      email: '   ',
    });

    expect(resolved.deliverable).toBe(false);
    expect(resolved.recipient).toBe('usr-email-invalido');
    expect(resolved.recipient).not.toContain('@notificaciones.m8.local');
    expect(resolved.failureReason).toContain('No existe un medio de entrega disponible');
  });
});
