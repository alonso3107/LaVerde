import { ErrorHttp } from './http.mjs';
import { hashToken } from './credenciales.mjs';

export const NOMBRE_COOKIE = '__Host-lv_session';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function leerToken(req) {
  const cabecera = req.headers.cookie;
  if (!cabecera) return null;
  for (const parte of cabecera.split(';')) {
    const separador = parte.indexOf('=');
    if (separador < 0) continue;
    if (parte.slice(0, separador).trim() !== NOMBRE_COOKIE) continue;
    const valor = parte.slice(separador + 1).trim();
    return TOKEN.test(valor) ? valor : null;
  }
  return null;
}

export function cookieSesion(token, segundos) {
  return `${NOMBRE_COOKIE}=${token}; Path=/; Max-Age=${segundos}; HttpOnly; Secure; SameSite=Strict`;
}

export function cookieExpirada() {
  return `${NOMBRE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

// SameSite=Strict ya impide enviar la cookie desde otro sitio; esta comprobación añade una
// segunda barrera para navegadores que informan Origin o Sec-Fetch-Site en solicitudes mutadoras.
export function exigirMismoOrigen(req, origenesPermitidos) {
  const origen = req.headers.origin;
  if (origen !== undefined && !origenesPermitidos.includes(origen)) {
    throw new ErrorHttp(403, 'ORIGEN_NO_PERMITIDO', 'La solicitud procede de un origen no permitido.');
  }
  const sitio = req.headers['sec-fetch-site'];
  if (sitio !== undefined && !['same-origin', 'none'].includes(sitio)) {
    throw new ErrorHttp(403, 'ORIGEN_NO_PERMITIDO', 'La solicitud procede de un origen no permitido.');
  }
}

export async function sesionActual(db, req) {
  const token = leerToken(req);
  if (!token) return null;
  const { rows } = await db.query(
    `SELECT s.id AS sesion_id, u.id, u.usuario, u.rol, s.expira_en
       FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.hash_token = $1 AND s.revocada_en IS NULL AND s.expira_en > now() AND u.activo`,
    [hashToken(token)]);
  return rows[0] ?? null;
}

export async function exigirSesion(db, req, rolesPermitidos) {
  const sesion = await sesionActual(db, req);
  if (!sesion) throw new ErrorHttp(401, 'SESION_REQUERIDA', 'Inicie sesión para continuar.');
  if (rolesPermitidos && !rolesPermitidos.includes(sesion.rol)) {
    throw new ErrorHttp(403, 'PERMISO_INSUFICIENTE', 'Su rol no permite esta operación.');
  }
  return sesion;
}
