import { ErrorHttp, enviar, leerJson } from './http.mjs';
import { leerPaginacion, pagina } from './paginacion.mjs';
import { HASH_SENUELO, hashToken, nuevoTokenSesion, verificarClave } from './credenciales.mjs';
import {
  cookieExpirada, cookieSesion, exigirMismoOrigen, exigirSesion, leerToken,
} from './sesion.mjs';
import { eventoJson, registrarEventoEnTransaccion } from './eventos.mjs';
import { campos, fechaDispositivo, opcion, texto, uuid } from './validacion.mjs';

const OPERADOR = ['operador_registro'];
const LECTORES = ['operador_registro', 'lector_tablero'];
const INTENTOS_MAXIMOS = 5;
const BLOQUEO_MINUTOS = 5;

async function transaccion(db, trabajo) {
  const cliente = await db.connect();
  try {
    await cliente.query('BEGIN');
    const resultado = await trabajo(cliente);
    await cliente.query('COMMIT');
    return resultado;
  } catch (error) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    cliente.release();
  }
}

const guardiaJson = g => ({
  id: g.id, nombre: g.nombre, estado: g.estado, abiertaEn: g.abierta_en, cerradaEn: g.cerrada_en,
});

async function iniciarSesion({ db, req, res, config }) {
  exigirMismoOrigen(req, config.origenesPermitidos);
  const cuerpo = await leerJson(req);
  campos(cuerpo, ['usuario', 'clave']);
  const usuario = texto(cuerpo.usuario, 'usuario', 32).toLowerCase();
  const clave = typeof cuerpo.clave === 'string' && cuerpo.clave.length <= 256 ? cuerpo.clave : '';
  const { rows } = await db.query(
    `SELECT id, usuario, rol, hash_credencial, bloqueado_hasta > now() AS bloqueado
       FROM usuarios WHERE usuario = $1 AND activo`, [usuario]);
  const cuenta = rows[0];
  if (cuenta?.bloqueado) {
    throw new ErrorHttp(429, 'CUENTA_BLOQUEADA_TEMPORALMENTE',
      'Demasiados intentos fallidos. Intente de nuevo en unos minutos.',
      { cabeceras: { 'Retry-After': String(BLOQUEO_MINUTOS * 60) } });
  }
  const valida = await verificarClave(clave, cuenta?.hash_credencial ?? HASH_SENUELO);
  if (!cuenta || !valida) {
    if (cuenta) {
      await db.query(
        `UPDATE usuarios SET
           intentos_fallidos = CASE WHEN intentos_fallidos + 1 >= $2 THEN 0 ELSE intentos_fallidos + 1 END,
           bloqueado_hasta = CASE WHEN intentos_fallidos + 1 >= $2
             THEN now() + make_interval(mins => $3) ELSE bloqueado_hasta END
         WHERE id = $1`, [cuenta.id, INTENTOS_MAXIMOS, BLOQUEO_MINUTOS]);
    }
    throw new ErrorHttp(401, 'CREDENCIALES_INVALIDAS', 'Usuario o clave incorrectos.');
  }
  const token = nuevoTokenSesion();
  const sesion = await transaccion(db, async cliente => {
    await cliente.query(
      'UPDATE usuarios SET intentos_fallidos = 0, bloqueado_hasta = NULL WHERE id = $1', [cuenta.id]);
    const { rows: [fila] } = await cliente.query(
      `INSERT INTO sesiones (hash_token, usuario_id, expira_en)
       VALUES ($1, $2, now() + make_interval(mins => $3)) RETURNING expira_en`,
      [hashToken(token), cuenta.id, config.sesionMinutos]);
    return fila;
  });
  enviar(req, res, 201, {
    usuario: { usuario: cuenta.usuario, rol: cuenta.rol }, expiraEn: sesion.expira_en,
  }, { 'Set-Cookie': cookieSesion(token, config.sesionMinutos * 60) });
}

async function leerSesion({ db, req, res }) {
  const sesion = await exigirSesion(db, req);
  enviar(req, res, 200, {
    usuario: { usuario: sesion.usuario, rol: sesion.rol }, expiraEn: sesion.expira_en,
  });
}

async function cerrarSesion({ db, req, res, config }) {
  exigirMismoOrigen(req, config.origenesPermitidos);
  const token = leerToken(req);
  if (token) {
    await db.query(
      'UPDATE sesiones SET revocada_en = now() WHERE hash_token = $1 AND revocada_en IS NULL',
      [hashToken(token)]);
  }
  enviar(req, res, 204, undefined, { 'Set-Cookie': cookieExpirada() });
}

async function listarTrabajadores({ db, req, res, url }) {
  await exigirSesion(db, req, LECTORES);
  const paginacion = leerPaginacion(url.searchParams);
  const { rows } = await db.query(
    `SELECT id, codigo, nombre, rol_laboral AS "rolLaboral", activo, ficticio
       FROM catalogo_trabajadores ORDER BY nombre, id LIMIT $1 OFFSET $2`,
    [paginacion.limit + 1, paginacion.offset]);
  enviar(req, res, 200, pagina(rows, paginacion));
}

async function listarDispositivos({ db, req, res, url }) {
  await exigirSesion(db, req, LECTORES);
  const paginacion = leerPaginacion(url.searchParams);
  const { rows } = await db.query(
    `SELECT id, codigo, descripcion, activo, ficticio
       FROM catalogo_dispositivos ORDER BY codigo, id LIMIT $1 OFFSET $2`,
    [paginacion.limit + 1, paginacion.offset]);
  enviar(req, res, 200, pagina(rows, paginacion));
}

async function abrirGuardia({ db, req, res, config }) {
  exigirMismoOrigen(req, config.origenesPermitidos);
  const sesion = await exigirSesion(db, req, OPERADOR);
  const cuerpo = await leerJson(req);
  campos(cuerpo, ['nombre']);
  const nombre = texto(cuerpo.nombre, 'nombre', 80);
  const { rows: [guardia] } = await db.query(
    `INSERT INTO guardias (nombre, abierta_por) VALUES ($1, $2)
     RETURNING id, nombre, estado, abierta_en, cerrada_en`, [nombre, sesion.id]);
  enviar(req, res, 201, guardiaJson(guardia), { Location: `/api/v1/guardias/${guardia.id}` });
}

async function listarGuardias({ db, req, res, url }) {
  await exigirSesion(db, req, LECTORES);
  const paginacion = leerPaginacion(url.searchParams);
  const { rows } = await db.query(
    `SELECT id, nombre, estado, abierta_en, cerrada_en FROM guardias
      ORDER BY abierta_en DESC, id DESC LIMIT $1 OFFSET $2`,
    [paginacion.limit + 1, paginacion.offset]);
  const resultado = pagina(rows, paginacion);
  enviar(req, res, 200, { ...resultado, data: resultado.data.map(guardiaJson) });
}

async function buscarGuardia(db, id) {
  const { rows } = await db.query(
    'SELECT id, nombre, estado, abierta_en, cerrada_en FROM guardias WHERE id = $1', [id]);
  if (!rows[0]) throw new ErrorHttp(404, 'GUARDIA_NO_ENCONTRADA', 'La guardia no existe.');
  return rows[0];
}

async function leerGuardia({ db, req, res, parametros }) {
  await exigirSesion(db, req, LECTORES);
  enviar(req, res, 200, guardiaJson(await buscarGuardia(db, uuid(parametros[0], 'id'))));
}

async function agregarIntegrantes({ db, req, res, config, parametros }) {
  exigirMismoOrigen(req, config.origenesPermitidos);
  const sesion = await exigirSesion(db, req, OPERADOR);
  const guardiaId = uuid(parametros[0], 'id');
  const cuerpo = await leerJson(req);
  campos(cuerpo, ['trabajadorIds']);
  const lista = cuerpo.trabajadorIds;
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > 50) {
    throw new ErrorHttp(400, 'LISTA_INVALIDA', 'trabajadorIds debe tener entre 1 y 50 elementos.');
  }
  const ids = lista.map(valor => uuid(valor, 'trabajadorIds[]'));
  if (new Set(ids).size !== ids.length) {
    throw new ErrorHttp(400, 'LISTA_CON_DUPLICADOS', 'trabajadorIds contiene elementos repetidos.');
  }
  const resultado = await transaccion(db, async cliente => {
    const { rows: [guardia] } = await cliente.query(
      'SELECT estado FROM guardias WHERE id = $1 FOR SHARE', [guardiaId]);
    if (!guardia) throw new ErrorHttp(404, 'GUARDIA_NO_ENCONTRADA', 'La guardia no existe.');
    if (guardia.estado !== 'abierta') {
      throw new ErrorHttp(409, 'GUARDIA_CERRADA', 'La guardia está cerrada.');
    }
    const { rows: validos } = await cliente.query(
      'SELECT id FROM catalogo_trabajadores WHERE id = ANY($1::uuid[]) AND activo', [ids]);
    if (validos.length !== ids.length) {
      throw new ErrorHttp(400, 'TRABAJADOR_INVALIDO',
        'Algún trabajador no existe en el catálogo o no está activo.');
    }
    const { rowCount } = await cliente.query(
      `INSERT INTO guardia_trabajadores (guardia_id, trabajador_id, agregado_por)
       SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`, [guardiaId, ids, sesion.id]);
    await cliente.query(
      `INSERT INTO presencia (guardia_id, trabajador_id)
       SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`, [guardiaId, ids]);
    return { agregados: rowCount, yaIncluidos: ids.length - rowCount };
  });
  enviar(req, res, 200, resultado);
}

async function leerPresencia({ db, req, res, parametros }) {
  await exigirSesion(db, req, LECTORES);
  const guardiaId = uuid(parametros[0], 'id');
  await buscarGuardia(db, guardiaId);
  const { rows } = await db.query(
    `SELECT t.id AS "trabajadorId", t.codigo, t.nombre, t.rol_laboral AS "rolLaboral",
            p.estado, p.ultimo_evento_id AS "ultimoEventoId", p.actualizado_en AS "actualizadoEn"
       FROM presencia p JOIN catalogo_trabajadores t ON t.id = p.trabajador_id
      WHERE p.guardia_id = $1 ORDER BY t.nombre, t.id`, [guardiaId]);
  enviar(req, res, 200, {
    guardiaId,
    dentro: rows.filter(fila => fila.estado === 'dentro').length,
    total: rows.length,
    data: rows,
  });
}

async function registrarEvento({ db, req, res, config }) {
  exigirMismoOrigen(req, config.origenesPermitidos);
  const sesion = await exigirSesion(db, req, OPERADOR);
  const cuerpo = await leerJson(req);
  campos(cuerpo, ['id', 'guardiaId', 'trabajadorId', 'dispositivoId', 'tipo', 'ocurridoEn']);
  const evento = {
    id: uuid(cuerpo.id, 'id'),
    guardiaId: uuid(cuerpo.guardiaId, 'guardiaId'),
    trabajadorId: uuid(cuerpo.trabajadorId, 'trabajadorId'),
    dispositivoId: uuid(cuerpo.dispositivoId, 'dispositivoId'),
    tipo: opcion(cuerpo.tipo, 'tipo', ['ingreso', 'salida']),
    ocurridoEn: fechaDispositivo(cuerpo.ocurridoEn, 'ocurridoEn'),
  };
  const registrar = () => transaccion(db, cliente => registrarEventoEnTransaccion(cliente, evento, sesion.id));
  let resultado;
  try {
    resultado = await registrar();
  } catch (error) {
    // Dos solicitudes simultáneas con el mismo UUID para trabajadores distintos: la PK decide.
    if (error.code !== '23505') throw error;
    resultado = await registrar();
  }
  const cabeceras = resultado.status === 201 ? { Location: `/api/v1/eventos/${resultado.fila.id}` } : {};
  enviar(req, res, resultado.status,
    { ...eventoJson(resultado.fila), yaRegistrado: resultado.yaRegistrado }, cabeceras);
}

async function leerEvento({ db, req, res, parametros }) {
  await exigirSesion(db, req, LECTORES);
  const { rows: [fila] } = await db.query(
    'SELECT * FROM bitacora WHERE id = $1', [uuid(parametros[0], 'id')]);
  if (!fila) throw new ErrorHttp(404, 'EVENTO_NO_ENCONTRADO', 'El evento no existe.');
  enviar(req, res, 200, eventoJson(fila));
}

async function listarBitacora({ db, req, res, url }) {
  await exigirSesion(db, req, LECTORES);
  const valores = url.searchParams.getAll('guardiaId');
  if (valores.length !== 1) {
    throw new ErrorHttp(400, 'PARAMETRO_INVALIDO', 'Indique un único guardiaId.');
  }
  const guardiaId = uuid(valores[0], 'guardiaId');
  const paginacion = leerPaginacion(url.searchParams);
  await buscarGuardia(db, guardiaId);
  const { rows } = await db.query(
    `SELECT b.*, t.nombre AS trabajador_nombre FROM bitacora b
       JOIN catalogo_trabajadores t ON t.id = b.trabajador_id
      WHERE b.guardia_id = $1 ORDER BY b.recibido_en, b.id LIMIT $2 OFFSET $3`,
    [guardiaId, paginacion.limit + 1, paginacion.offset]);
  const resultado = pagina(rows, paginacion);
  enviar(req, res, 200, {
    ...resultado,
    data: resultado.data.map(fila => ({ ...eventoJson(fila), trabajadorNombre: fila.trabajador_nombre })),
  });
}

async function salud({ req, res }) {
  enviar(req, res, 200, { estado: 'ok', alcance: 'proceso' });
}

async function preparacion({ db, req, res }) {
  try {
    await db.query('SELECT 1');
  } catch {
    return enviar(req, res, 503, { estado: 'no_listo', pendientes: ['persistencia'] });
  }
  enviar(req, res, 200, {
    estado: 'listo',
    alcance: 'registro_de_guardias',
    noHabilitado: ['autorizacion_de_disparo', 'operacion_sin_conexion'],
  });
}

const ID = '([0-9a-fA-F-]{36})';
export const RUTAS = [
  ['GET', /^\/healthz$/, salud],
  ['GET', /^\/readyz$/, preparacion],
  ['POST', /^\/api\/v1\/sesiones$/, iniciarSesion],
  ['GET', /^\/api\/v1\/sesiones\/actual$/, leerSesion],
  ['DELETE', /^\/api\/v1\/sesiones\/actual$/, cerrarSesion],
  ['GET', /^\/api\/v1\/trabajadores$/, listarTrabajadores],
  ['GET', /^\/api\/v1\/dispositivos$/, listarDispositivos],
  ['POST', /^\/api\/v1\/guardias$/, abrirGuardia],
  ['GET', /^\/api\/v1\/guardias$/, listarGuardias],
  ['GET', new RegExp(`^/api/v1/guardias/${ID}$`), leerGuardia],
  ['POST', new RegExp(`^/api/v1/guardias/${ID}/integrantes$`), agregarIntegrantes],
  ['GET', new RegExp(`^/api/v1/guardias/${ID}/presencia$`), leerPresencia],
  ['POST', /^\/api\/v1\/eventos$/, registrarEvento],
  ['GET', new RegExp(`^/api/v1/eventos/${ID}$`), leerEvento],
  ['GET', /^\/api\/v1\/bitacora$/, listarBitacora],
];
