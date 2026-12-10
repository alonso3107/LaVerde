import { readFileSync } from 'node:fs';

function entero(nombre, porDefecto, minimo, maximo) {
  const valor = Number(process.env[nombre] ?? porDefecto);
  if (!Number.isInteger(valor) || valor < minimo || valor > maximo) {
    throw new Error(`${nombre} debe ser un entero entre ${minimo} y ${maximo}.`);
  }
  return valor;
}

// La contraseña de la BD llega como archivo (secreto de Podman o de Kubernetes), nunca como variable.
export function claveDesdeArchivo(variable) {
  const ruta = process.env[variable];
  if (!ruta) throw new Error(`Falta ${variable} con la ruta del secreto.`);
  const clave = readFileSync(ruta, 'utf8').trim();
  if (!clave) throw new Error(`El secreto indicado en ${variable} está vacío.`);
  return clave;
}

export function leerConfig() {
  return {
    host: process.env.LV_LISTEN_HOST ?? '127.0.0.1',
    puerto: entero('PORT', 3000, 1024, 65535),
    sesionMinutos: entero('LV_SESION_MINUTOS', 480, 5, 1440),
    origenesPermitidos: (process.env.LV_ORIGENES_PERMITIDOS
      ?? 'https://127.0.0.1:8443,https://localhost:8443').split(',').map(o => o.trim()).filter(Boolean),
  };
}

export function configBd(variableClave) {
  return {
    host: process.env.PGHOST ?? '127.0.0.1',
    port: entero('PGPORT', 5432, 1, 65535),
    database: process.env.PGDATABASE ?? 'laverde',
    user: process.env.PGUSER,
    password: claveDesdeArchivo(variableClave),
    application_name: 'laverde-api',
    max: entero('LV_DB_CONEXIONES', 5, 1, 10),
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 5_000,
  };
}
