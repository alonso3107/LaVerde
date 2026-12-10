import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { leerArchivoPrivado } from './secretos.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;

export function leerClavePlantillas(ruta) {
  const clave = leerArchivoPrivado(ruta, 32);
  if (clave.length !== 32) throw new Error('CLAVE_PLANTILLAS_INVALIDA');
  return clave;
}

function validarContexto({ perfilId, modeloSha256, versionGaleria }, keyId) {
  if (!UUID.test(perfilId) || !/^[0-9a-f]{64}$/.test(modeloSha256) ||
      !VERSION.test(versionGaleria) || !VERSION.test(keyId)) throw new Error('CONTEXTO_INVALIDO');
  return Buffer.from(JSON.stringify(['laverde-sface', 1, keyId, perfilId, modeloSha256, versionGaleria]));
}

function serializar(vector) {
  if ((!Array.isArray(vector) && !(vector instanceof Float32Array)) || vector.length !== 128 ||
      Array.from(vector).some(x => typeof x !== 'number' || !Number.isFinite(x))) throw new Error('PLANTILLA_INVALIDA');
  const plano = Buffer.alloc(512);
  let norma = 0;
  for (let i = 0; i < 128; i++) {
    plano.writeFloatLE(vector[i], i * 4);
    const x = plano.readFloatLE(i * 4);
    if (!Number.isFinite(x)) { plano.fill(0); throw new Error('PLANTILLA_INVALIDA'); }
    norma += x * x;
  }
  if (norma === 0) { plano.fill(0); throw new Error('PLANTILLA_INVALIDA'); }
  return plano;
}

function decodificar(texto, longitud) {
  if (typeof texto !== 'string' || texto.length > 700) throw new Error();
  const b = Buffer.from(texto, 'base64');
  if (b.length !== longitud || b.toString('base64') !== texto) throw new Error();
  return b;
}

export function cifrarPlantilla(vector, contexto, clave, keyId) {
  if (!Buffer.isBuffer(clave) || clave.length !== 32) throw new Error('CLAVE_PLANTILLAS_INVALIDA');
  const aad = validarContexto(contexto, keyId);
  const plano = serializar(vector);
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', clave, nonce, { authTagLength: 16 });
    cipher.setAAD(aad);
    const cifrado = Buffer.concat([cipher.update(plano), cipher.final()]);
    return { v: 1, alg: 'A256GCM', keyId, nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), cifrado: cifrado.toString('base64') };
  } finally { plano.fill(0); }
}

export function descifrarPlantilla(sobre, contexto, clave) {
  let plano, parcial;
  try {
    if (!sobre || Object.keys(sobre).sort().join(',') !== 'alg,cifrado,keyId,nonce,tag,v' ||
        sobre.v !== 1 || sobre.alg !== 'A256GCM' || !Buffer.isBuffer(clave) || clave.length !== 32) throw new Error();
    const aad = validarContexto(contexto, sobre.keyId);
    const decipher = createDecipheriv('aes-256-gcm', clave, decodificar(sobre.nonce, 12), { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(decodificar(sobre.tag, 16));
    // Solo se devuelve texto claro después de autenticar la etiqueta completa.
    parcial = decipher.update(decodificar(sobre.cifrado, 512));
    plano = Buffer.concat([parcial, decipher.final()]);
    const vector = Array.from({ length: 128 }, (_, i) => plano.readFloatLE(i * 4));
    const comprobacion = serializar(vector); comprobacion.fill(0);
    return vector;
  } catch { throw new Error('PLANTILLA_NO_AUTENTICADA'); }
  finally { plano?.fill(0); parcial?.fill(0); }
}
