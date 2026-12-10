import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { configBd } from '../config.mjs';

const CARPETA = new URL('../../migraciones/', import.meta.url);
const CANDADO = 20261018;

export async function leerMigraciones(carpeta = CARPETA) {
  const nombres = (await readdir(carpeta)).filter(n => /^\d{3}_[a-z0-9_]+\.sql$/.test(n)).sort();
  return Promise.all(nombres.map(async nombre => {
    const sql = await readFile(new URL(nombre, carpeta), 'utf8');
    return { version: nombre, sql, sha256: createHash('sha256').update(sql).digest('hex') };
  }));
}

export async function migrar(cliente, migraciones, log = console.log) {
  await cliente.query('SELECT pg_advisory_lock($1)', [CANDADO]);
  try {
    await cliente.query(`CREATE TABLE IF NOT EXISTS laverde.schema_migrations (
      version text PRIMARY KEY, sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      aplicada_en timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await cliente.query('SELECT version, sha256 FROM laverde.schema_migrations');
    const aplicadas = new Map(rows.map(fila => [fila.version, fila.sha256]));
    const resultado = [];
    for (const { version, sql, sha256 } of migraciones) {
      if (aplicadas.has(version)) {
        if (aplicadas.get(version) !== sha256) {
          throw new Error(`La migración ${version} cambió después de aplicarse. Se detiene sin tocar la BD.`);
        }
        resultado.push({ version, estado: 'ya_aplicada' });
        continue;
      }
      await cliente.query('BEGIN');
      try {
        await cliente.query(sql);
        await cliente.query(
          'INSERT INTO laverde.schema_migrations (version, sha256) VALUES ($1, $2)', [version, sha256]);
        await cliente.query('COMMIT');
      } catch (error) {
        await cliente.query('ROLLBACK');
        throw error;
      }
      log(JSON.stringify({ event: 'migracion_aplicada', version, sha256 }));
      resultado.push({ version, estado: 'aplicada' });
    }
    return resultado;
  } finally {
    await cliente.query('SELECT pg_advisory_unlock($1)', [CANDADO]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cliente = new pg.Client(configBd('LV_DB_PASSWORD_FILE'));
  await cliente.connect();
  try {
    console.log(JSON.stringify(await migrar(cliente, await leerMigraciones())));
  } finally {
    await cliente.end();
  }
}
