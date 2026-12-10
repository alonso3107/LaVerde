import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derivar = promisify(scrypt);
// Una de las combinaciones de scrypt de la guía de OWASP para almacenar contraseñas:
// N=2^14, r=8, p=5. Usa unos 16 MiB por cálculo, compatible con el límite de 256 MiB.
const PARAMETROS = { N: 2 ** 14, r: 8, p: 5, maxmem: 64 * 1024 * 1024 };
const LONGITUD = 32;

export const LONGITUD_MINIMA_CLAVE = 12;

export async function hashClave(clave) {
  const sal = randomBytes(16);
  const hash = await derivar(clave.normalize('NFKC'), sal, LONGITUD, PARAMETROS);
  const { N, r, p } = PARAMETROS;
  return `scrypt$${N}$${r}$${p}$${sal.toString('base64')}$${hash.toString('base64')}`;
}

export async function verificarClave(clave, almacenado) {
  const partes = almacenado.split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [N, r, p] = partes.slice(1, 4).map(Number);
  const sal = Buffer.from(partes[4], 'base64');
  const esperado = Buffer.from(partes[5], 'base64');
  const hash = await derivar(clave.normalize('NFKC'), sal, esperado.length,
    { N, r, p, maxmem: PARAMETROS.maxmem });
  return timingSafeEqual(hash, esperado);
}

// Hash con valores fijos para gastar el mismo tiempo cuando el usuario no existe.
export const HASH_SENUELO =
  'scrypt$16384$8$5$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

export function nuevoTokenSesion() {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest();
}
