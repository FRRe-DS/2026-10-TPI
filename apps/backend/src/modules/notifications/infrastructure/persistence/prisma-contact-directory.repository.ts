import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../common/prisma.service';
import {
  ContactDirectoryPort,
  UpsertUserContact,
  UserContactRecord,
} from '../../domain/ports/contact-directory.port';

/**
 * Adaptador PostgreSQL (Prisma) de la agenda de contactos de M8.
 */
@Injectable()
export class PrismaContactDirectoryRepository extends ContactDirectoryPort {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async upsert(contact: UpsertUserContact): Promise<void> {
    const changes = {
      ...(contact.role ? { role: contact.role } : {}),
      ...(contact.email ? { email: contact.email } : {}),
      ...(contact.phone ? { phone: contact.phone } : {}),
      source: contact.source,
    };
    await this.prisma.userContact.upsert({
      where: { userId: contact.userId },
      create: { userId: contact.userId, ...changes },
      update: changes,
    });
  }

  async findByUserId(userId: string): Promise<UserContactRecord | null> {
    return this.prisma.userContact.findUnique({ where: { userId } });
  }
}
