import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';

// Abrir una sola vez y rechazar enlaces evita validar una ruta y leer otra.
export function leerArchivoPrivado(ruta, limite) {
  let fd;
  try {
    fd = openSync(ruta, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.mode & 0o077 || st.size > limite || st.size === 0 ||
        (process.getuid && st.uid !== process.getuid())) throw new Error();
    const datos = readFileSync(fd);
    if (datos.length !== st.size) throw new Error();
    return datos;
  } catch { throw new Error('ARCHIVO_PRIVADO_INVALIDO'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function leerTokenVision(ruta) {
  const token = leerArchivoPrivado(ruta, 130).toString('utf8').trim();
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw new Error('TOKEN_VISION_INVALIDO');
  return token;
}
