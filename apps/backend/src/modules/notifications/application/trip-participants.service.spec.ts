import { TripParticipantsService } from './trip-participants.service';

describe('TripParticipantsService', () => {
  const serviceWith = (findTripParticipants?: jest.Mock) =>
    new TripParticipantsService(
      findTripParticipants ? ({ findTripParticipants } as any) : undefined,
    );

  it('PARTICIPA si el usuario recibió avisos del viaje', async () => {
    const service = serviceWith(jest.fn().mockResolvedValue(['cli-1', 'drv-1']));
    await expect(service.relation('trip-1', 'cli-1')).resolves.toBe('PARTICIPA');
  });

  it('AJENO si M8 conoce el viaje y el usuario no es participante', async () => {
    const service = serviceWith(jest.fn().mockResolvedValue(['cli-1', 'drv-1']));
    await expect(service.relation('trip-1', 'cli-otro')).resolves.toBe('AJENO');
  });

  it('DESCONOCIDO si M8 todavía no recibió eventos del viaje', async () => {
    const service = serviceWith(jest.fn().mockResolvedValue([]));
    await expect(service.relation('trip-nuevo', 'cli-1')).resolves.toBe('DESCONOCIDO');
  });

  it('DESCONOCIDO ante un error de base (nunca rompe la generación del QR)', async () => {
    const service = serviceWith(jest.fn().mockRejectedValue(new Error('db caída')));
    await expect(service.relation('trip-1', 'cli-1')).resolves.toBe('DESCONOCIDO');
  });

  it('DESCONOCIDO sin repositorio', async () => {
    await expect(serviceWith().relation('trip-1', 'cli-1')).resolves.toBe('DESCONOCIDO');
  });
});
