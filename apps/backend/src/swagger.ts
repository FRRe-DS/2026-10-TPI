import { randomUUID } from 'node:crypto';
import { OpenAPIObject, SwaggerCustomOptions } from '@nestjs/swagger';

const CLIENTE_ID = 'c1e00000-0000-4000-8000-000000000001';
const CLIENTE_EMAIL = 'cliente1@ejemplo.test';
const LAST_QR_PLACEHOLDER = 'ULTIMO_QR_GENERADO';
const NEW_ID_PLACEHOLDER = 'NUEVO_ID';

/** Cuerpos de ejemplo que funcionan sin editarlos. */
function bodyExamples(): Record<string, unknown> {
  const viajeId = randomUUID();
  const importe = { monto: 4200, moneda: 'ARS' };
  return {
    'post /notificaciones': {
      destinatarioId: CLIENTE_ID,
      destinatario: CLIENTE_EMAIL,
      rol: 'CLIENTE',
      canal: 'EMAIL',
      asunto: 'Tu conductor está en camino',
      mensaje: 'El vehículo llegará en 5 minutos.',
      referencia: { tipo: 'VIAJE', id: viajeId },
    },
    'post /viajes/{viajeId}/qr': { clienteId: CLIENTE_ID, validezSegundos: 3600 },
    'post /qr/validaciones': { token: LAST_QR_PLACEHOLDER, viajeId: 'viaje-qr-1' },
    'post /comprobantes': {
      viajeId: randomUUID(),
      clienteId: CLIENTE_ID,
      clienteEmail: CLIENTE_EMAIL,
      conductorNombre: 'Juan Conductor',
      importe,
    },
    'post /tickets': {
      referencia: { tipo: 'VIAJE', id: viajeId },
      titulo: 'Problema con la tarifa debitada',
      descripcion: 'El conductor cobró un recargo no estipulado.',
    },
  };
}

/** Evento listo para enviar: cada Execute lleva un `eventoId` nuevo y por eso genera otro aviso. */
function eventExample(origen: string, tipo: string, extra: object = {}) {
  return {
    value: {
      eventoId: NEW_ID_PLACEHOLDER,
      tipo,
      origen,
      ocurridoEn: new Date().toISOString(),
      viajeId: NEW_ID_PLACEHOLDER,
      destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: CLIENTE_EMAIL }],
      ...extra,
    },
  };
}

function eventExamples() {
  const detalle = { importe: { monto: 4200, moneda: 'ARS' } };
  return {
    'M6: el conductor llegó': eventExample('M6', 'VIAJE_ARRIBO_CONDUCTOR'),
    'M6: el viaje comenzó': eventExample('M6', 'VIAJE_INICIADO'),
    'M6: el viaje terminó (con comprobante PDF)': eventExample('M6', 'VIAJE_FINALIZADO', { detalle }),
    'M7: pago recibido (con comprobante PDF)': eventExample('M7', 'PAGO_CAPTURADO', {
      pagoId: NEW_ID_PLACEHOLDER,
      detalle,
    }),
    'M9: reserva confirmada': eventExample('M9', 'RESERVA_CONFIRMADA', {
      viajeId: undefined,
      reservaId: NEW_ID_PLACEHOLDER,
    }),
  };
}

/** Varias opciones para elegir en el desplegable "Examples" de Swagger. */
const TICKET_STATUS_EXAMPLES = {
  'Tomar en revisión': { value: { estado: 'EN_REVISION' } },
  Resolver: { value: { estado: 'RESUELTO', resolucion: 'Se devolvió el recargo.' } },
  Cerrar: { value: { estado: 'CERRADO' } },
};

/** Errores que puede dar cualquier ruta con token, para que Swagger no los muestre como "Undocumented". */
const COMMON_ERRORS = {
  400: { description: 'Solicitud inválida' },
  401: { description: 'No autenticado' },
  403: { description: 'Sin permiso' },
  500: { description: 'Error interno' },
};
const BODY_ERRORS = {
  413: { description: 'El cuerpo supera 1 MiB' },
  415: { description: 'El cuerpo debe ser application/json' },
};

export function completeDocument(document: OpenAPIObject, apiPrefix: string): OpenAPIObject {
  const jsonBody = (method: 'post' | 'patch', path: string) => {
    const body = document.paths[`/${apiPrefix}${path}`]?.[method]?.requestBody;
    return body && 'content' in body ? body.content['application/json'] : undefined;
  };
  for (const [route, example] of Object.entries(bodyExamples())) {
    const media = jsonBody('post', route.replace('post ', ''));
    if (media) media.example = example;
  }
  const ticketStatus = jsonBody('patch', '/tickets/{ticketId}');
  if (ticketStatus) ticketStatus.examples = TICKET_STATUS_EXAMPLES;
  const event = jsonBody('post', '/eventos');
  if (event) event.examples = eventExamples();
  for (const { get, post, patch } of Object.values(document.paths)) {
    for (const operation of [get, post, patch]) {
      if (operation?.security) {
        operation.responses = {
          ...COMMON_ERRORS,
          ...(operation.requestBody ? BODY_ERRORS : {}),
          ...operation.responses,
        };
      }
    }
  }
  return document;
}

/**
 * Barra de sesión (solo desarrollo): pide un token a `auth/dev/token`, lo carga en Authorize y
 * muestra qué cuenta está activa. Es código del navegador, por eso va como texto.
 */
const SESSION_BAR = `
window.addEventListener('load', function () {
  var cuentas = {
    cliente1: { role: 'CLIENTE', sub: '${CLIENTE_ID}', email: '${CLIENTE_EMAIL}' },
    conductor1: { role: 'CONDUCTOR', sub: 'c0d00000-0000-4000-8000-000000000001', email: 'conductor1@ejemplo.test' },
    operador1: { role: 'OPERADOR', sub: 'operador1' },
    M6: { role: 'SERVICIO', sub: 'M6' }
  };
  var barra = document.createElement('div');
  barra.id = 'sesion-m8';
  barra.style.cssText = 'position:sticky;top:0;z-index:99;display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 20px;background:#1b1b1b;color:#fff;font:14px sans-serif';
  var estado = document.createElement('strong');
  estado.style.marginRight = 'auto';
  barra.appendChild(estado);
  barra.appendChild(document.createTextNode('Entrar como:'));
  Object.keys(cuentas).forEach(function (nombre) {
    var boton = document.createElement('button');
    boton.textContent = nombre;
    boton.style.cssText = 'padding:5px 12px;border:0;border-radius:4px;cursor:pointer';
    boton.onclick = function () {
      fetch('/__PREFIX__/auth/dev/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ expiresInSeconds: 3600 }, cuentas[nombre]))
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (t) {
        window.ui.authActions.authorizeWithPersistOption({
          bearer: { name: 'bearer', schema: { type: 'http', scheme: 'bearer' }, value: t.access_token }
        });
        mostrar();
      }).catch(function (e) { alert('No se pudo entrar como ' + nombre + ': ' + e.message); });
    };
    barra.appendChild(boton);
  });
  document.body.prepend(barra);

  function mostrar() {
    var texto = 'Sin sesión', color = '#ffb74d';
    var auth = window.ui && window.ui.authSelectors.authorized();
    var token = auth && auth.getIn(['bearer', 'value']);
    if (token) {
      try {
        var bytes = Uint8Array.from(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), function (c) { return c.charCodeAt(0); });
        var c = JSON.parse(new TextDecoder().decode(bytes));
        var conocida = Object.keys(cuentas).find(function (n) { return cuentas[n].sub === c.sub; });
        var nombre = conocida || c.preferred_username || c.sub;
        var rol = conocida ? ' (' + cuentas[conocida].role + ')' : '';
        var minutos = Math.ceil((c.exp * 1000 - Date.now()) / 60000);
        texto = 'Sesión: ' + nombre + rol + (minutos > 0 ? ' · vence en ' + minutos + ' min' : ' · VENCIDA, volvé a entrar');
        color = minutos > 0 ? '#81c784' : '#e57373';
      } catch (e) { texto = 'El token cargado no es válido'; color = '#e57373'; }
    }
    estado.textContent = texto;
    estado.style.color = color;
  }
  mostrar();
  setInterval(mostrar, 1000);
});
`;

/**
 * Completa los cuerpos al enviarlos: ULTIMO_QR_GENERADO pasa a ser el último QR generado y cada
 * NUEVO_ID, un identificador nuevo. El valor real se ve en el recuadro "Curl".
 */
const FILL_BODY = `
window.guardarUltimoQr = function (res) {
  if (res.status === 201 && /\\/viajes\\/[^/]+\\/qr$/.test(res.url)) {
    localStorage.setItem('ultimoQr', JSON.parse(res.text).token);
  }
  return res;
};
window.completarCuerpo = function (req) {
  if (typeof req.body === 'string') {
    var qr = localStorage.getItem('ultimoQr');
    if (qr) req.body = req.body.replace('${LAST_QR_PLACEHOLDER}', qr);
    req.body = req.body.replace(/${NEW_ID_PLACEHOLDER}/g, function () { return crypto.randomUUID(); });
  }
  return req;
};
`;

export function swaggerOptions(apiPrefix: string, devSessions: boolean): SwaggerCustomOptions {
  return {
    patchDocumentOnRequest: (_req, _res, document) => completeDocument(document, apiPrefix),
    ...(devSessions
      ? {
          customJsStr: [SESSION_BAR.replace('__PREFIX__', apiPrefix), FILL_BODY],
          swaggerOptions: {
            persistAuthorization: true,
            responseInterceptor: new Function('res', 'return window.guardarUltimoQr(res);'),
            requestInterceptor: new Function('req', 'return window.completarCuerpo(req);'),
          },
        }
      : {}),
  };
}
