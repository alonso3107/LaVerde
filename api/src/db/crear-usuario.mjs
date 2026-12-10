import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { configBd } from '../config.mjs';
import { LONGITUD_MINIMA_CLAVE, hashClave } from '../credenciales.mjs';

// Uso: printf '%s' "$CLAVE" | node src/db/crear-usuario.mjs <usuario> <rol>
// La clave llega por la entrada estándar para que no quede en argumentos ni en el historial.
export async function crearUsuario(cliente, usuario, rol, clave) {
  if (!/^[a-z][a-z0-9_]{2,31}$/.test(usuario)) throw new Error('Usuario no válido.');
  if (!['operador_registro', 'lector_tablero'].includes(rol)) throw new Error('Rol no válido.');
  if (clave.length < LONGITUD_MINIMA_CLAVE) {
    throw new Error(`La clave debe tener al menos ${LONGITUD_MINIMA_CLAVE} caracteres.`);
  }
  const { rowCount } = await cliente.query(
    `INSERT INTO laverde.usuarios (usuario, rol, hash_credencial) VALUES ($1, $2, $3)
     ON CONFLICT (usuario) DO NOTHING`, [usuario, rol, await hashClave(clave)]);
  return rowCount === 1 ? 'creado' : 'ya_existia';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [usuario, rol] = process.argv.slice(2);
  const clave = (await text(process.stdin)).replace(/\r?\n$/, '');
  const cliente = new pg.Client(configBd('LV_DB_PASSWORD_FILE'));
  await cliente.connect();
  try {
    console.log(JSON.stringify({ usuario, rol, resultado: await crearUsuario(cliente, usuario, rol, clave) }));
  } finally {
    await cliente.end();
  }
}
