#!/usr/bin/env node
/**
 * Verificación completa para la presentación, en una sola orden. Pensado para la PC que se
 * lleva a la presentación (Windows, Linux o macOS) recién clonada:
 *
 *   git clone https://github.com/FRRe-DS/2026-10-TPI.git && cd 2026-10-TPI
 *   copy .env.example .env        (Linux/macOS: cp .env.example .env)
 *   node integracion/m6-grupo12/verificar.mjs
 *
 * Pasos:
 *   1. Requisitos: Node 22+, git, Docker con Compose v2 y el motor encendido, memoria de
 *      Docker, .env (si falta lo crea desde .env.example), puertos libres y fin de línea LF.
 *   2. Levanta el entorno integrado (M8 + M6 del Grupo 12 + Keycloak + RabbitMQ + Mailpit).
 *   3. demo.mjs (viaje real con M6), m8-smoke.mjs (todos los RF) y, al final,
 *      preparar-presentacion.mjs (datos frescos para presentar).
 *
 * Opciones:
 *   --completo    además instala dependencias (npm ci) y corre los tests unitarios y los de
 *                 integración con Testcontainers (necesita internet la primera vez)
 *   --sin-levantar  no levanta el entorno (ya está corriendo)
 *
 * La salida de cada paso queda en integracion/m6-grupo12/.verificacion/<paso>.log.
 * Termina con código 0 solo si todo pasó.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leerEnv, levantar } from './levantar.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(DIR, '..', '..');
const LOGS = join(DIR, '.verificacion');
const args = process.argv.slice(2);
const COMPLETO = args.includes('--completo');
const SIN_LEVANTAR = args.includes('--sin-levantar');
const WIN = process.platform === 'win32';

const resumen = [];
const anotar = (paso, ok, detalle = '') => {
  resumen.push({ paso, ok, detalle });
  console.log(`${ok ? '   ✔' : '   ✘'} ${paso}${detalle ? `  — ${detalle}` : ''}`);
};
const titulo = (t) => console.log(`\n▶ ${t}`);

function cmd(command, argv) {
  // En Windows npm es npm.cmd: Node exige shell para ejecutarlo.
  const res = spawnSync(command, argv, { cwd: ROOT, encoding: 'utf8', shell: WIN && command === 'npm' });
  return { ok: !res.error && res.status === 0, out: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim() };
}

function puertoOcupado(port) {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port: Number(port) });
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('timeout', () => { socket.destroy(); done(false); });
    socket.once('error', () => done(false));
  });
}

/** Corre un paso mostrando su salida y guardándola en .verificacion/<nombre>.log. */
function paso(nombre, command, argv) {
  mkdirSync(LOGS, { recursive: true });
  const log = createWriteStream(join(LOGS, `${nombre}.log`));
  return new Promise((done) => {
    const child = spawn(command, argv, { cwd: ROOT, shell: WIN && command === 'npm' });
    let ultima = '';
    const tee = (chunk) => {
      process.stdout.write(chunk);
      log.write(chunk);
      const lineas = chunk.toString().split(/\r?\n/).filter((l) => l.trim());
      if (lineas.length) ultima = lineas.at(-1);
    };
    child.stdout.on('data', tee);
    child.stderr.on('data', tee);
    child.on('error', (error) => { log.end(); done({ ok: false, ultima: error.message }); });
    child.on('close', (code) => { log.end(); done({ ok: code === 0, ultima }); });
  });
}

async function requisitos() {
  titulo('1. Requisitos de esta PC');
  let bloqueante = false;
  const falla = (p, d) => { anotar(p, false, d); bloqueante = true; };

  const major = Number(process.versions.node.split('.')[0]);
  major >= 22 ? anotar('Node.js', true, process.versions.node) : falla('Node.js', `${process.versions.node}: hace falta 22 o superior`);

  const git = cmd('git', ['--version']);
  git.ok ? anotar('git', true, git.out) : falla('git', 'no está instalado (Git for Windows)');

  const compose = cmd('docker', ['compose', 'version', '--short']);
  if (!compose.ok) {
    falla('Docker Compose v2', 'no está instalado (Docker Desktop)');
    return !bloqueante;
  }
  anotar('Docker Compose v2', true, compose.out);

  const info = cmd('docker', ['info', '--format', '{{.MemTotal}}']);
  if (!info.ok) {
    falla('Motor de Docker', 'no responde: abrí Docker Desktop y esperá a que diga "Engine running"');
    return !bloqueante;
  }
  const gb = Number(info.out) / 1024 ** 3;
  // Keycloak, dos Postgres, RabbitMQ, dos backends Node y Vite: unos 4 GB en uso.
  anotar('Memoria para Docker', gb >= 4, `${gb.toFixed(1)} GB${gb < 4 ? ' (subila a 6 GB o más en Docker Desktop → Settings → Resources)' : ''}`);
  if (gb < 4) bloqueante = true;

  if (!existsSync(join(ROOT, '.env'))) {
    copyFileSync(join(ROOT, '.env.example'), join(ROOT, '.env'));
    anotar('.env', true, 'no existía: creado desde .env.example (alcanza para este entorno)');
  } else {
    anotar('.env', true, 'existe');
  }

  for (const file of ['integracion/m6-grupo12/configurar-realm.sh']) {
    const crlf = readFileSync(join(ROOT, file), 'utf8').includes('\r');
    crlf
      ? falla('Fin de línea de los scripts', `${file} tiene CRLF: borrá el clon y volvé a clonar (el repo fuerza LF)`)
      : anotar('Fin de línea de los scripts', true, 'LF');
  }

  const nuestros = cmd('docker', ['ps', '--format', '{{.Names}}']).out.split(/\r?\n/)
    .filter((n) => /^(g10_m8_|tpi_)/.test(n));
  if (nuestros.length > 0) {
    anotar('Puertos', true, `el entorno ya está corriendo (${nuestros.length} contenedores)`);
  } else {
    const env = { ...leerEnv(), ...process.env };
    const ports = {
      [env.POSTGRES_PORT || '5432']: 'Postgres de M8 (POSTGRES_PORT)',
      3000: 'API de M8', 5173: 'panel de M8', 6379: 'Redis', 5672: 'RabbitMQ', 15672: 'consola de RabbitMQ',
      1025: 'SMTP de Mailpit', 8025: 'Mailpit', [env.KEYCLOAK_PORT || '8081']: 'Keycloak (KEYCLOAK_PORT)',
      [env.M6_PORT || '3006']: 'API de M6 (M6_PORT)',
    };
    const ocupados = [];
    for (const [port, uso] of Object.entries(ports)) {
      if (await puertoOcupado(port)) ocupados.push(`${port} (${uso})`);
    }
    ocupados.length === 0
      ? anotar('Puertos', true, 'todos libres')
      : falla('Puertos', `ocupados por otro programa: ${ocupados.join(', ')}. ` +
          'Si es un Postgres local, poné POSTGRES_PORT=5433 en el .env.');
  }
  return !bloqueante;
}

async function main() {
  console.log(`Verificación para la presentación — M8 (Grupo 10)  [${process.platform}]`);
  if (!(await requisitos())) return;

  if (!SIN_LEVANTAR) {
    titulo('2. Entorno integrado (la primera vez tarda varios minutos)');
    try {
      await levantar();
      anotar('Entorno levantado', true);
    } catch (error) {
      anotar('Entorno levantado', false, error.message);
      return;
    }
  }

  titulo('3. Pruebas de la presentación');
  const pruebas = [
    ['demo', 'Viaje real con el M6 del Grupo 12 (demo.mjs)', [join(DIR, 'demo.mjs')]],
    ['smoke', 'Todos los RF de M8 (m8-smoke.mjs)', [join(ROOT, 'scripts', 'smoke', 'm8-smoke.mjs')]],
    ['preparar', 'Datos de la presentación (preparar-presentacion.mjs)', [join(DIR, 'preparar-presentacion.mjs')]],
  ];
  for (const [nombre, descripcion, argv] of pruebas) {
    console.log(`\n── ${descripcion}`);
    const r = await paso(nombre, process.execPath, argv);
    anotar(descripcion, r.ok, r.ultima);
  }

  if (COMPLETO) {
    titulo('4. Tests del código');
    const tests = [
      ['npm-ci', 'Dependencias (npm ci)', ['ci', '--no-audit', '--no-fund']],
      ['contratos', 'Contratos compartidos (@g10-m8/contracts)', ['run', 'build', '--workspace=@g10-m8/contracts']],
      ['prisma', 'Cliente de Prisma', ['run', 'prisma:generate']],
      ['unit', 'Tests unitarios', ['test']],
      ['integracion', 'Tests de integración (Testcontainers)', ['run', 'test:integration']],
    ];
    for (const [nombre, descripcion, argv] of tests) {
      console.log(`\n── ${descripcion}`);
      const r = await paso(nombre, 'npm', argv);
      anotar(descripcion, r.ok, r.ok ? '' : `ver integracion/m6-grupo12/.verificacion/${nombre}.log`);
      if (!r.ok && nombre !== 'unit' && nombre !== 'integracion') break;
    }
  }
}

main()
  .catch((error) => anotar('Error inesperado', false, error.message))
  .finally(() => {
    const fallas = resumen.filter((r) => !r.ok);
    console.log('\n════════ Resumen ════════');
    for (const r of resumen) console.log(`${r.ok ? '✔' : '✘'} ${r.paso}${r.detalle ? `  — ${r.detalle}` : ''}`);
    console.log(fallas.length === 0
      ? '\nTODO OK: la PC está lista para presentar.'
      : `\n${fallas.length} paso(s) con problemas. Los logs están en integracion/m6-grupo12/.verificacion/`);
    process.exitCode = fallas.length === 0 ? 0 : 1;
  });
