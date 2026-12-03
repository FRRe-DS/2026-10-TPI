#!/usr/bin/env node
/**
 * Borra los datos de prueba de M8 y deja solo los de la presentación.
 * Correrlo después de verificar.mjs, o cuando se quiera empezar de cero:
 *
 *   node integracion/m6-grupo12/limpiar.mjs
 *
 * Borra las tablas de M8, Redis y los correos de Mailpit. No toca la base de M6 ni Keycloak.
 * Al final corre preparar-presentacion.mjs. Solo para el entorno local.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { HERE, MAILPIT, esperarServicios } from './lib.mjs';

const BORRAR_TABLAS = `
DO $$ DECLARE tablas text; BEGIN
  SELECT string_agg(format('%I', tablename), ', ') INTO tablas
    FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations';
  EXECUTE 'TRUNCATE TABLE ' || tablas || ' CASCADE';
END $$;`;

function correr(descripcion, comando, args, opciones = {}) {
  const { status, stderr, error } = spawnSync(comando, args, { encoding: 'utf8', ...opciones });
  if (status !== 0) {
    console.error(`✘ ${descripcion}: ${(error?.message ?? stderr ?? '').trim()}`);
    console.error('¿Está levantado el entorno? node integracion/m6-grupo12/levantar.mjs');
    process.exit(1);
  }
  console.log(`✔ ${descripcion}`);
}

correr('Base de M8 vacía', 'docker', ['exec', '-i', 'g10_m8_postgres', 'sh', '-c',
  'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: BORRAR_TABLAS });
correr('Redis vacío', 'docker', ['exec', 'g10_m8_redis', 'redis-cli', 'FLUSHALL']);
// M8 también recuerda en memoria los pedidos ya procesados
correr('M8 reiniciado', 'docker', ['restart', 'g10_m8_backend']);
await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' });
console.log('✔ Mailpit vacío');

await esperarServicios();
const { status } = spawnSync(process.execPath, [join(HERE, 'preparar-presentacion.mjs')], { stdio: 'inherit' });
process.exitCode = status ?? 1;
