import { readFileSync } from 'fs';
import { join } from 'path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../../app.module';
import { ROLES_KEY } from './auth.decorators';

// Dependencia de @nestjs/swagger, sin tipos propios.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml');

/** Rutas propias de M8 que no están en el contrato. Agregar una acá es una decisión explícita. */
const FUERA_DEL_CONTRATO: Record<string, string[]> = {
  'POST /api/v1/comprobantes': ['OPERADOR'], // carga manual desde el panel
  'GET /api/v1/auth/dev/.well-known/jwks.json': [], // proveedor de desarrollo, apagado en producción
  'POST /api/v1/auth/dev/token': [],
};

type Rutas = Record<string, string[]>;

function controladores(modulo: any, vistos = new Set<any>()): any[] {
  const clase = modulo?.module ?? modulo;
  if (!clase || vistos.has(clase)) return [];
  vistos.add(clase);
  const meta = (key: string) => [
    ...(Reflect.getMetadata(key, clase) ?? []),
    ...(modulo[key] ?? []),
  ];
  return [
    ...meta(MODULE_METADATA.CONTROLLERS),
    ...meta(MODULE_METADATA.IMPORTS).flatMap((m) => controladores(m, vistos)),
  ];
}

function rutasDelCodigo(): Rutas {
  const rutas: Rutas = {};
  for (const controlador of controladores(AppModule)) {
    const bases = [Reflect.getMetadata(PATH_METADATA, controlador)].flat();
    for (const nombre of Object.getOwnPropertyNames(controlador.prototype)) {
      const handler = controlador.prototype[nombre];
      const metodo = Reflect.getMetadata(METHOD_METADATA, handler);
      if (metodo === undefined) continue;
      const roles =
        Reflect.getMetadata(ROLES_KEY, handler) ?? Reflect.getMetadata(ROLES_KEY, controlador) ?? [];
      for (const base of bases) {
        for (const sub of [Reflect.getMetadata(PATH_METADATA, handler)].flat()) {
          const path = ['api/v1', base, sub]
            .join('/')
            .split('/')
            .filter(Boolean)
            .map((s) => (s.startsWith(':') ? `{${s.slice(1)}}` : s))
            .join('/');
          rutas[`${RequestMethod[metodo]} /${path}`] = [...roles].sort();
        }
      }
    }
  }
  return rutas;
}

function rutasDelContrato(): Rutas {
  const archivo = join(__dirname, '../../../../../contratos/m8_notificaciones/openapi.yml');
  const contrato = yaml.load(readFileSync(archivo, 'utf8'));
  const rutas: Rutas = {};
  for (const [path, operaciones] of Object.entries<any>(contrato.paths)) {
    for (const metodo of ['get', 'post', 'put', 'patch', 'delete']) {
      if (!operaciones[metodo]) continue;
      const roles = (operaciones[metodo].security ?? []).flatMap((s: any) => s.bearerAuth ?? []);
      // El contrato publica /health en la raíz; M8 lo atiende también con el prefijo.
      const ruta = path === '/health' ? '/api/v1/health' : path;
      rutas[`${metodo.toUpperCase()} ${ruta}`] = roles.sort();
    }
  }
  return rutas;
}

/**
 * Las rutas viejas de M8 no verificaban la propiedad del recurso: un conductor podía leer los
 * tickets de otros usuarios. Este test impide que vuelvan a convivir con las del contrato.
 */
describe('Rutas y roles de M8 según el contrato', () => {
  it('el código publica exactamente las rutas del contrato, con los mismos roles', () => {
    expect(rutasDelCodigo()).toEqual({ ...rutasDelContrato(), ...FUERA_DEL_CONTRATO });
  });
});
