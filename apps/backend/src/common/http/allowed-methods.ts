/**
 * Métodos admitidos por ruta, para responder `405 Method Not Allowed` con el encabezado
 * `Allow` (contrato M8, convención de errores) en lugar del `404` por defecto de Express
 * cuando la ruta existe pero el método no.
 *
 * Lee la tabla de rutas que Nest registró en Express. Se construye la primera vez que se
 * necesita (las rutas ya están registradas cuando llega una solicitud) y queda en caché.
 */
export type AllowedMethodsResolver = (path: string) => string[];

interface RouteEntry {
  regex: RegExp;
  methods: string[];
}

interface ExpressLayerLike {
  route?: { path?: unknown; methods?: Record<string, boolean> };
}

const METHOD_ORDER = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/**
 * Convierte un patrón simple de Express (`/api/v1/tickets/:ticketId`) en una expresión
 * regular. Devuelve `undefined` para patrones con comodines u opcionales, que M8 no usa.
 */
export function routePatternToRegExp(pattern: string): RegExp | undefined {
  if (/[*(){}?+]/.test(pattern)) return undefined;
  const source = pattern
    .split('/')
    .map((segment) =>
      segment.startsWith(':')
        ? '[^/]+'
        : segment.replace(/[.\\^$|[\]]/g, '\\$&'),
    )
    .join('/');
  return new RegExp(`^${source}/?$`);
}

/**
 * Pila de rutas de una app Express 4 (`_router`, la que usa @nestjs/platform-express 10)
 * o Express 5 (`router`). En Express 4, leer `app.router` LANZA un error ("deprecated"),
 * por eso se consulta primero `_router` y el acceso a `router` va protegido.
 */
export function expressRouteStack(instance: unknown): ExpressLayerLike[] | undefined {
  const app = instance as {
    router?: { stack?: ExpressLayerLike[] };
    _router?: { stack?: ExpressLayerLike[] };
  };
  if (!app) return undefined;
  if (app._router?.stack) return app._router.stack;
  try {
    return app.router?.stack;
  } catch {
    return undefined;
  }
}

function buildRouteTable(stack: ExpressLayerLike[]): RouteEntry[] {
  const byPattern = new Map<string, Set<string>>();
  for (const layer of stack) {
    const path = layer.route?.path;
    if (typeof path !== 'string') continue;
    const methods = byPattern.get(path) ?? new Set<string>();
    for (const [method, enabled] of Object.entries(layer.route?.methods ?? {})) {
      if (enabled && method !== '_all') methods.add(method.toUpperCase());
    }
    byPattern.set(path, methods);
  }

  const table: RouteEntry[] = [];
  for (const [pattern, methods] of byPattern) {
    const regex = routePatternToRegExp(pattern);
    if (regex && methods.size > 0) table.push({ regex, methods: [...methods] });
  }
  return table;
}

function sortMethods(methods: Set<string>): string[] {
  return [...methods].sort((a, b) => {
    const ia = METHOD_ORDER.indexOf(a);
    const ib = METHOD_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

/**
 * Crea un resolvedor que, para una ruta concreta (sin query string), devuelve los métodos
 * registrados. `HEAD` se incluye cuando hay `GET`, porque Express lo atiende solo.
 * Si la ruta no existe con ningún método, devuelve una lista vacía.
 */
export function createAllowedMethodsResolver(
  getStack: () => ExpressLayerLike[] | undefined,
): AllowedMethodsResolver {
  let table: RouteEntry[] | undefined;

  // Nunca lanza: se usa dentro del filtro de excepciones, donde un error tumbaría el
  // proceso. Ante cualquier problema devuelve una lista vacía (se mantiene el 404).
  return (path: string): string[] => {
    try {
      if (!table) {
        const stack = getStack();
        if (!stack || stack.length === 0) return [];
        table = buildRouteTable(stack);
      }

      const allowed = new Set<string>();
      for (const route of table) {
        if (route.regex.test(path)) route.methods.forEach((m) => allowed.add(m));
      }
      if (allowed.has('GET')) allowed.add('HEAD');
      return sortMethods(allowed);
    } catch {
      return [];
    }
  };
}
