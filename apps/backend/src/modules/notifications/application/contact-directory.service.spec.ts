import { ContactDirectoryService } from './contact-directory.service';
import { NotificationRecipientInput } from './notification-channel.resolver';
import {
  ContactDirectoryPort,
  UpsertUserContact,
  UserContactRecord,
} from '../domain/ports/contact-directory.port';

/** Doble en memoria con la misma semántica que el adaptador Prisma (upsert parcial). */
class InMemoryContactDirectory extends ContactDirectoryPort {
  readonly contacts = new Map<string, UserContactRecord>();
  upsertCalls = 0;
  failing = false;

  async upsert(contact: UpsertUserContact): Promise<void> {
    if (this.failing) throw new Error('base no disponible');
    this.upsertCalls++;
    const previous = this.contacts.get(contact.userId);
    this.contacts.set(contact.userId, {
      userId: contact.userId,
      role: contact.role ?? previous?.role ?? null,
      email: contact.email ?? previous?.email ?? null,
      phone: contact.phone ?? previous?.phone ?? null,
      source: contact.source,
      updatedAt: new Date(),
    });
  }

  async findByUserId(userId: string): Promise<UserContactRecord | null> {
    if (this.failing) throw new Error('base no disponible');
    return this.contacts.get(userId) ?? null;
  }
}

describe('ContactDirectoryService (agenda de contactos de M8)', () => {
  const CLIENTE_ID = 'c1e00000-0000-4000-8000-000000000001';
  const CONDUCTOR_ID = 'c0d00000-0000-4000-8000-000000000001';
  let repo: InMemoryContactDirectory;
  let service: ContactDirectoryService;

  beforeEach(() => {
    repo = new InMemoryContactDirectory();
    service = new ContactDirectoryService(repo);
  });

  it('recuerda el email informado por el emisor y lo usa cuando un evento posterior trae solo usuarioId y rol', async () => {
    // M5 informa el contacto en VIAJE_SOLICITADO
    const first = await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'cliente1@ejemplo.test' },
    ]);
    expect(first[0].email).toBe('cliente1@ejemplo.test');

    // M6 / M7 informan solo usuarioId y rol
    const idOnly: NotificationRecipientInput[] = [
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE' },
      { usuarioId: CONDUCTOR_ID, rol: 'CONDUCTOR' },
    ];
    const later = await service.completeRecipients(idOnly);
    expect(later[0].email).toBe('cliente1@ejemplo.test');
    expect(later[1].email).toBeUndefined();
  });

  it('prioriza el email que trae el evento por sobre el guardado y actualiza la agenda', async () => {
    await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'viejo@ejemplo.test' },
    ]);
    const result = await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'nuevo@ejemplo.test' },
    ]);
    expect(result[0].email).toBe('nuevo@ejemplo.test');
    expect(await service.findEmail(CLIENTE_ID)).toBe('nuevo@ejemplo.test');
  });

  it('no modifica los objetos recibidos (el cuerpo original del evento queda intacto)', async () => {
    await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'cliente1@ejemplo.test' },
    ]);
    const original = [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE' as const }];
    const result = await service.completeRecipients(original);
    expect(original[0]).toEqual({ usuarioId: CLIENTE_ID, rol: 'CLIENTE' });
    expect(result[0]).not.toBe(original[0]);
  });

  it('nunca guarda ni usa direcciones sintéticas o inválidas', async () => {
    await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: `${CLIENTE_ID}@notificaciones.m8.local` },
      { usuarioId: CONDUCTOR_ID, rol: 'CONDUCTOR', email: 'no-es-un-email' },
    ]);
    expect(repo.contacts.size).toBe(0);
  });

  it('guarda el teléfono E.164 informado sin perder el email conocido', async () => {
    await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'cliente1@ejemplo.test' },
    ]);
    await service.completeRecipients([
      { usuarioId: CLIENTE_ID, rol: 'CLIENTE', telefono: '+5493624000000' },
    ]);
    const stored = repo.contacts.get(CLIENTE_ID)!;
    expect(stored.email).toBe('cliente1@ejemplo.test');
    expect(stored.phone).toBe('+5493624000000');
  });

  it('ante un error de base devuelve los destinatarios originales sin cortar el procesamiento', async () => {
    repo.failing = true;
    const input = [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE' }];
    await expect(service.completeRecipients(input)).resolves.toEqual(input);
    await expect(service.findEmail(CLIENTE_ID)).resolves.toBeUndefined();
  });

  it('sin repositorio configurado no altera nada', async () => {
    const withoutRepo = new ContactDirectoryService();
    const input = [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE' }];
    await expect(withoutRepo.completeRecipients(input)).resolves.toBe(input);
  });

  describe('rememberFromIdentity (claim email del token del propio usuario)', () => {
    it('recuerda el email de un CLIENTE o CONDUCTOR', async () => {
      await service.rememberFromIdentity({
        sub: CONDUCTOR_ID,
        roles: ['CONDUCTOR'],
        email: 'conductor1@ejemplo.test',
      });
      expect(repo.contacts.get(CONDUCTOR_ID)).toMatchObject({
        email: 'conductor1@ejemplo.test',
        role: 'CONDUCTOR',
        source: 'TOKEN',
      });
    });

    it('ignora tokens de SERVICIO y de OPERADOR (no son destinatarios)', async () => {
      await service.rememberFromIdentity({ sub: 'grupo-12', roles: ['SERVICIO'], email: 'svc@ejemplo.test' });
      await service.rememberFromIdentity({ sub: 'op-1', roles: ['OPERADOR'], email: 'op@ejemplo.test' });
      await service.rememberFromIdentity({ sub: 'x', roles: ['CLIENTE', 'SERVICIO'], email: 'x@ejemplo.test' });
      expect(repo.contacts.size).toBe(0);
    });

    it('no escribe en la base en cada request si el email no cambió', async () => {
      const identity = { sub: CLIENTE_ID, roles: ['CLIENTE'], email: 'cliente1@ejemplo.test' };
      await service.rememberFromIdentity(identity);
      await service.rememberFromIdentity(identity);
      await service.rememberFromIdentity(identity);
      expect(repo.upsertCalls).toBe(1);

      await service.rememberFromIdentity({ ...identity, email: 'otro@ejemplo.test' });
      expect(repo.upsertCalls).toBe(2);
    });

    it('si un evento cambió el email, el siguiente token del usuario vuelve a guardarse', async () => {
      const identity = { sub: CLIENTE_ID, roles: ['CLIENTE'], email: 'cliente1@ejemplo.test' };
      await service.rememberFromIdentity(identity);
      await service.completeRecipients([
        { usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'otra-direccion@ejemplo.test' },
      ]);
      expect(await service.findEmail(CLIENTE_ID)).toBe('otra-direccion@ejemplo.test');

      await service.rememberFromIdentity(identity);
      expect(await service.findEmail(CLIENTE_ID)).toBe('cliente1@ejemplo.test');
    });

    it('si la base falla, no da por guardado el email y reintenta en el próximo request', async () => {
      const identity = { sub: CLIENTE_ID, roles: ['CLIENTE'], email: 'cliente1@ejemplo.test' };
      repo.failing = true;
      await service.rememberFromIdentity(identity);
      repo.failing = false;
      await service.rememberFromIdentity(identity);
      expect(await service.findEmail(CLIENTE_ID)).toBe('cliente1@ejemplo.test');
    });
  });
});
