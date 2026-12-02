#!/usr/bin/env node
/**
 * Levanta M8 (Grupo 10) junto con el M6 real (Grupo 12) en esta máquina.
 * Es Node puro: funciona igual en Windows (PowerShell, cmd o Git Bash), Linux y macOS.
 *
 * Uso (desde la raíz del repo):
 *   node integracion/m6-grupo12/levantar.mjs            # clona/actualiza M6 y levanta todo
 *   node integracion/m6-grupo12/levantar.mjs estado     # estado de los contenedores
 *   node integracion/m6-grupo12/levantar.mjs logs [svc] # logs (por ejemplo: m6-backend, backend)
 *   node integracion/m6-grupo12/levantar.mjs bajar      # detiene todo (conserva los datos)
 *
 * Opciones de `levantar`:
 *   --sin-build   no reconstruye las imágenes (se usa solo si no hay internet; ver abajo)
 *
 * Puertos: POSTGRES_PORT (5432; usá 5433 si ya tenés un Postgres), KEYCLOAK_PORT (8081) y
 * M6_PORT (3006). Se toman del entorno o del archivo .env de la raíz del repo.
 * M6_REF elige otro commit de FRRe-DS/2026-12-TPI (por defecto, el probado).
 */
import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(DIR, '..', '..');
const REPO = join(DIR, '.m6-repo');
const M6_REPO_URL = 'https://github.com/FRRe-DS/2026-12-TPI.git';
// Último commit de M6 verificado con este entorno
const M6_REF_PROBADO = '2dc7b57';
// Solo un commit, rama o tag (nunca texto libre del entorno en los mensajes).
const M6_REF = /^[\w./-]{1,100}$/.test(process.env.M6_REF ?? '') ? process.env.M6_REF : M6_REF_PROBADO;

export const SERVICES = [
  'postgres', 'redis', 'rabbitmq', 'mailpit', 'backend', 'frontend',
  'keycloak', 'keycloak-config', 'm6-db', 'm6-backend',
];

/** Variables del .env de la raíz (solo para leer puertos; Compose lo lee por su cuenta). */
export function leerEnv() {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return {};
  const vars = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return vars;
}

/** Un puerto válido o el valor por defecto (nunca se arma un mensaje con texto libre del entorno). */
const puerto = (valor, porDefecto) =>
  /^\d{1,5}$/.test(String(valor ?? '').trim()) ? Number(valor) : porDefecto;

/** Puertos publicados en el host: variable de entorno, si no el .env, si no el de siempre. */
export function puertos() {
  const archivo = leerEnv();
  return {
    postgres: puerto(process.env.POSTGRES_PORT ?? archivo.POSTGRES_PORT, 5432),
    keycloak: puerto(process.env.KEYCLOAK_PORT ?? archivo.KEYCLOAK_PORT, 8081),
    m6: puerto(process.env.M6_PORT ?? archivo.M6_PORT, 3006),
  };
}

function run(cmd, args, { capture = false, cwd = ROOT, env = process.env } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (res.error) throw new Error(`No se pudo ejecutar ${cmd}: ${res.error.message}`);
  return { code: res.status ?? 1, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() };
}

const compose = (args, opts) =>
  run('docker', [
    'compose',
    '-f', join(ROOT, 'docker-compose.yml'),
    '-f', join(DIR, 'docker-compose.yml'),
    ...args,
  ], opts);

async function hayInternet() {
  try {
    await Promise.race([
      lookup('registry-1.docker.io'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
    ]);
    return true;
  } catch {
    return false;
  }
}

function prepararM6(conInternet) {
  if (!existsSync(join(REPO, '.git'))) {
    if (!conInternet) throw new Error('M6 no está descargado y no hay internet: corré este script una vez con red.');
    console.log(`→ Clonando M6 del Grupo 12 en ${REPO}`);
    // Sin conversión de fin de línea: el código de M6 se ejecuta dentro de contenedores Linux.
    if (run('git', ['clone', '--quiet', '-c', 'core.autocrlf=false', M6_REPO_URL, REPO]).code !== 0) {
      throw new Error('No se pudo clonar el repo de M6.');
    }
  }
  // Sin internet (aula) sigue funcionando si el commit ya está descargado.
  const git = (args, opts) => run('git', ['-C', REPO, ...args], opts);
  if (git(['cat-file', '-e', `${M6_REF}^{commit}`], { capture: true }).code !== 0) {
    if (!conInternet) throw new Error(`El commit ${M6_REF} de M6 no está descargado y no hay internet.`);
    git(['fetch', '--quiet', 'origin']);
  }
  if (git(['checkout', '--quiet', '--detach', M6_REF]).code !== 0) {
    throw new Error(`No se pudo fijar M6 en ${M6_REF}.`);
  }
  console.log(`→ M6 en el commit ${git(['rev-parse', '--short', 'HEAD'], { capture: true }).out}`);

  // El secreto del cliente grupo-12 es público en el realm del repo de M6 (solo desarrollo).
  const realm = JSON.parse(readFileSync(join(REPO, 'keycloak', 'realm-config', 'ds-2026-realm.json'), 'utf8'));
  const secret = realm.clients?.find((c) => c.clientId === 'grupo-12')?.secret;
  if (!secret) throw new Error('El realm de M6 no trae el secreto del cliente grupo-12.');
  return secret;
}

async function esperar(nombre, url) {
  for (let i = 0; i < 90; i++) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
    if (ok) {
      console.log(`   ✔ ${nombre}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${nombre} no respondió en ${url}`);
}

export async function levantar({ sinBuild = false } = {}) {
  const conInternet = await hayInternet();
  const secret = prepararM6(conInternet);
  const env = { ...process.env, M6_AUTH_CLIENT_SECRET: secret };
  const p = puertos();

  // BuildKit consulta el registro aunque la imagen base ya esté descargada: sin internet
  // el build falla. Sin red se levantan las imágenes ya construidas (con red, el día antes).
  const build = conInternet && !sinBuild;
  if (!build) {
    console.log('→ Sin reconstruir imágenes' + (conInternet ? '' : ' (no hay internet): se usan las ya construidas'));
  }
  console.log(`→ Levantando ${SERVICES.join(' ')}`);
  const up = compose(['up', '-d', ...(build ? ['--build'] : []), ...SERVICES], { env });
  if (up.code !== 0) {
    throw new Error(build
      ? 'docker compose up falló (ver el error de arriba).'
      : 'docker compose up falló. Si las imágenes no existen, levantá una vez con internet.');
  }

  console.log('→ Esperando a los servicios');
  await esperar('Keycloak (M1)', `http://localhost:${p.keycloak}/realms/ds-2026-realm/.well-known/openid-configuration`);
  await esperar('M8 API', 'http://localhost:3000/api/v1/health');
  await esperar('M6 API', `http://localhost:${p.m6}/health`);

  const exit = run('docker', ['inspect', '-f', '{{.State.ExitCode}}', 'tpi_keycloak_config'], { capture: true });
  if (exit.out !== '0') {
    throw new Error('La configuración del realm falló: revisá "node integracion/m6-grupo12/levantar.mjs logs keycloak-config".');
  }
  console.log('   ✔ Realm configurado (claim email en tokens de persona)');
  console.log(`
Listo. Servicios:
  M8 API + Swagger   http://localhost:3000/api/docs
  Panel de M8        http://localhost:5173
  M6 API (Grupo 12)  http://localhost:${p.m6}   (Swagger en /docs)
  Keycloak (M1)      http://localhost:${p.keycloak}  (admin / ds2026, salvo que se cambie KEYCLOAK_ADMIN_PASSWORD)
  RabbitMQ           http://localhost:15672  (guest / guest)
  Mailpit            http://localhost:8025

Recorrido completo de un viaje:  node integracion/m6-grupo12/demo.mjs`);
}

async function main() {
  const [cmd = 'levantar', ...rest] = process.argv.slice(2);
  // Compose interpola M6_AUTH_CLIENT_SECRET en todos los comandos: con uno vacío alcanza
  // para estado, logs y bajar.
  const env = { ...process.env, M6_AUTH_CLIENT_SECRET: process.env.M6_AUTH_CLIENT_SECRET || '-' };
  switch (cmd) {
    case 'levantar':
    case 'up':
      await levantar({ sinBuild: rest.includes('--sin-build') });
      break;
    case 'estado':
    case 'ps':
      process.exitCode = compose(['ps'], { env }).code;
      break;
    case 'logs':
      process.exitCode = compose(['logs', '--tail=100', '-f', ...rest], { env }).code;
      break;
    case 'bajar':
    case 'down':
      process.exitCode = compose(['stop', ...SERVICES], { env }).code;
      break;
    default:
      console.error('Uso: node integracion/m6-grupo12/levantar.mjs [levantar [--sin-build]|estado|logs [servicio]|bajar]');
      process.exitCode = 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\n✘ ${error.message}`);
    process.exit(1);
  });
}
