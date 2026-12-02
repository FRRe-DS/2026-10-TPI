/**
 * Puerto de salida: agenda de contactos propia de M8 (RF-8.1, RF-8.2, RNF-19).
 *
 * Guarda, por usuario, el último contacto que le fue informado a M8 por una vía prevista en
 * el contrato: el cuerpo de un evento (`destinatarios[].email`) o el claim `email` del token
 * del propio usuario. M8 nunca consulta a otros módulos para completarla.
 */

/** Origen del contacto guardado. */
export type ContactSource = 'EVENTO' | 'TOKEN';

export interface UpsertUserContact {
  userId: string;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  source: ContactSource;
}

export interface UserContactRecord {
  userId: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  source: string;
  updatedAt: Date;
}

export abstract class ContactDirectoryPort {
  /** Crea o actualiza el contacto. Solo sobrescribe los campos informados. */
  abstract upsert(contact: UpsertUserContact): Promise<void>;

  /** Devuelve el contacto guardado del usuario, o null si M8 no conoce ninguno. */
  abstract findByUserId(userId: string): Promise<UserContactRecord | null>;
}
