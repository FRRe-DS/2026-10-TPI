/**
 * Ejecuta los tests compilados en `.test-dist` con el runner nativo de Node.
 *
 * Se listan los archivos `*.test.js` de forma recursiva y se pasan explícitamente
 * a `node --test`, porque el descubrimiento varía según la versión y el shell:
 * un glob sin comillas depende de `globstar` (Linux CI) y `node --test <dir>`
 * no recorre directorios en Node >= 22.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const outDir = path.resolve(__dirname, '..', '.test-dist');

function findTests(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return findTests(full);
    return entry.name.endsWith('.test.js') ? [full] : [];
  });
}

let status = 1;
try {
  fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'commonjs' }));
  const files = findTests(outDir).sort();
  if (files.length === 0) {
    console.error(`No se encontraron archivos *.test.js en ${outDir}`);
  } else {
    const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
    status = result.status ?? 1;
  }
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
process.exit(status);
