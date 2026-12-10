import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { ErrorHttp, enviarError } from './http.mjs';
import { RUTAS } from './rutas.mjs';
import { RUTAS_FACIALES, crearFlujoFacial } from './vision/flujo.mjs';
import { crearClienteVision } from './vision/cliente.mjs';
import { leerTokenVision } from './vision/secretos.mjs';
import { leerClavePlantillas } from './vision/plantillas.mjs';
import { crearRepositorioFacial } from './vision/repositorio.mjs';
import { iniciarSincronizacionGaleria, sincronizarGaleriaEnVision } from './vision/galeria.mjs';
import { configBd, leerConfig } from './config.mjs';

const CODIGOS_BD_NO_DISPONIBLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', '57P01', '57P03']);

function resolver(metodo, ruta) {
  const permitidos = [];
  for (const [verbo, patron, manejador] of [...RUTAS, ...RUTAS_FACIALES]) {
    const coincidencia = patron.exec(ruta);
    if (!coincidencia) continue;
    permitidos.push(verbo);
    if (verbo === metodo || (metodo === 'HEAD' && verbo === 'GET')) {
      return { manejador, parametros: coincidencia.slice(1) };
    }
  }
  return { permitidos };
}

export function createServer({ db, config, facial = null, log = console.log }) {
  return http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    req.idSolicitud = randomUUID();
    const inicio = process.hrtime.bigint();
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    res.on('finish', () => log(JSON.stringify({
      time: new Date().toISOString(), id: req.idSolicitud, method: req.method, path: url.pathname,
      status: res.statusCode, ms: Number(process.hrtime.bigint() - inicio) / 1e6,
    })));
    try {
      const { manejador, parametros, permitidos } = resolver(req.method, url.pathname);
      if (!manejador) {
        if (permitidos.length) {
          throw new ErrorHttp(405, 'METODO_NO_PERMITIDO', 'Método no permitido en esta ruta.',
            { cabeceras: { Allow: [...new Set(permitidos)].join(', ') } });
        }
        throw new ErrorHttp(404, 'RUTA_NO_ENCONTRADA', 'La ruta no existe.');
      }
      await manejador({ db, req, res, url, parametros, config, facial });
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof ErrorHttp) {
        enviarError(req, res, error);
      } else if (CODIGOS_BD_NO_DISPONIBLE.has(error.code) || /timeout/i.test(error.message)) {
        log(JSON.stringify({ event: 'bd_no_disponible', id: req.idSolicitud, code: error.code }));
        enviarError(req, res, new ErrorHttp(503, 'SERVICIO_NO_DISPONIBLE',
          'El servicio no puede atender la solicitud en este momento.'));
      } else {
        log(JSON.stringify({ event: 'error_interno', id: req.idSolicitud, code: error.code,
          message: error.message }));
        enviarError(req, res, new ErrorHttp(500, 'ERROR_INTERNO', 'Error interno del servidor.'));
      }
    } finally {
      req.resume();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = leerConfig();
  const db = new pg.Pool(configBd('LV_DB_PASSWORD_FILE'));
  db.on('error', error => console.error(JSON.stringify({ event: 'pool_error', code: error.code })));
  const clienteVision = process.env.LV_VISION_TOKEN_FILE ? crearClienteVision({
    url: process.env.LV_VISION_URL ?? 'http://127.0.0.1:8000',
    token: leerTokenVision(process.env.LV_VISION_TOKEN_FILE),
  }) : null;
  let repoFacial = null;
  if (clienteVision && process.env.LV_FACIAL_CLAVE_FILE) {
    const clave = leerClavePlantillas(process.env.LV_FACIAL_CLAVE_FILE);
    try {
      repoFacial = crearRepositorioFacial(db, { clave, keyId: process.env.LV_FACIAL_KEY_ID ?? 'v1' });
    } finally { clave.fill(0); }
  }
  const sincronizar = repoFacial && clienteVision
    ? () => sincronizarGaleriaEnVision({ repo: repoFacial, vision: clienteVision, log: console.log })
    : null;
  const facial = clienteVision ? crearFlujoFacial(db, clienteVision, { sincronizar }) : null;
  const server = createServer({ db, config, facial });
  server.on('error', error => {
    console.error(JSON.stringify({ event: 'server_error', code: error.code }));
    process.exitCode = 1;
  });
  server.listen(config.puerto, config.host, () => {
    console.log(JSON.stringify({ event: 'listening', host: config.host, port: config.puerto }));
    if (repoFacial && clienteVision) {
      iniciarSincronizacionGaleria({ repo: repoFacial, vision: clienteVision, log: console.log });
    }
  });
  const stop = signal => {
    console.log(JSON.stringify({ event: 'shutdown', signal }));
    repoFacial?.cerrar();
    server.close(() => db.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
}
