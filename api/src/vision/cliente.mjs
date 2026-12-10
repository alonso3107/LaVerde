import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;
const numeroONull = (v, min, max) => v === null || typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
export class ErrorVision extends Error {
  constructor(codigo, status = 503) { super(codigo); this.codigo = codigo; this.status = status; }
}

// El futuro controlador obtiene propietario/guardia/dispositivo de la sesión y BD.
// No aceptar esos valores como autorización aportada por el navegador.
export function aislarCaptura({ propietarioId, guardiaId, dispositivoId, capturaId, fuente }) {
  if (![propietarioId, guardiaId, dispositivoId, capturaId].every(x => UUID.test(x)) ||
      !['vivo', 'video_prueba'].includes(fuente)) throw new ErrorVision('CONTEXTO_CAPTURA_INVALIDO', 400);
  const hash = createHash('sha256').update(JSON.stringify([
    'laverde-captura-v1', propietarioId, guardiaId, dispositivoId, capturaId, fuente,
  ])).digest();
  hash[6] = (hash[6] & 15) | 0x80; hash[8] = (hash[8] & 63) | 0x80;
  const h = hash.subarray(0, 16).toString('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}

export function crearClienteVision({ url = 'http://127.0.0.1:8000', token, timeoutMs = 3000, fetchImpl = fetch }) {
  const base = new URL(url);
  // Este bloque se prueba únicamente en loopback. DNS interno de contenedores se habilitará al desplegar.
  if (base.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(base.hostname) ||
      base.pathname !== '/' || base.search || base.hash || base.username || base.password ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(token) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000)
    throw new ErrorVision('CONFIGURACION_VISION_INVALIDA');

  async function solicitar(ruta, opciones) {
    let reader;
    try {
      const respuesta = await fetchImpl(new URL(ruta, base), {
        ...opciones, headers: { ...opciones.headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
      });
      // No se propagan mensajes arbitrarios o trazas del servicio.
      if (!respuesta.ok) {
        await respuesta.body?.cancel();
        throw new ErrorVision(respuesta.status === 409 ? 'CAPTURA_VISION_PERDIDA' : respuesta.status === 400 ? 'FOTOGRAMA_RECHAZADO' : respuesta.status === 429 ? 'VISION_OCUPADA' : 'VISION_NO_DISPONIBLE', [400,409,413,429].includes(respuesta.status) ? respuesta.status : 503);
      }
      if (respuesta.status === 204) return null;
      if (respuesta.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new Error();
      if (Number(respuesta.headers.get('content-length') || 0) > 65536) throw new Error();
      reader = respuesta.body.getReader();
      const partes = []; let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        bytes += value.byteLength; if (bytes > 65536) throw new Error(); partes.push(Buffer.from(value));
      }
      return JSON.parse(Buffer.concat(partes).toString('utf8'));
    } catch (e) { throw e instanceof ErrorVision ? e : new ErrorVision('VISION_NO_DISPONIBLE'); }
    finally { if (reader) { try { await reader.cancel(); } catch {} } }
  }

  return Object.freeze({
    async estado() {
      const r=await solicitar('/v1/estado',{method:'GET'});
      if(!r || !/^[0-9a-f]{64}$/.test(r.versionModelos) || typeof r.aceptacionFacial!=='boolean' ||
        r.pruebaDeVida!=='no_implementada' ||
        r.versionGaleria!==null && (typeof r.versionGaleria!=='string'||!VERSION.test(r.versionGaleria)) ||
        r.versionCalibracion!==null && (typeof r.versionCalibracion!=='string'||!VERSION.test(r.versionCalibracion)) ||
        r.aceptacionFacial && (!r.versionGaleria || !r.versionCalibracion)) throw new ErrorVision('RESPUESTA_VISION_INVALIDA');
      return {versionModelos:r.versionModelos,versionGaleria:r.versionGaleria,
        versionCalibracion:r.versionCalibracion,aceptacionFacial:r.aceptacionFacial};
    },
    async detenerCaptura(id) {
      if(!UUID.test(id)) throw new ErrorVision('CONTEXTO_CAPTURA_INVALIDO',400);
      await solicitar(`/v1/capturas/${id}`,{method:'DELETE'});
    },
    async analizar({ capturaId, secuencia, jpeg }) {
      if (!UUID.test(capturaId) || !Number.isInteger(secuencia) || secuencia < 1 || secuencia > 1e9 ||
          !Buffer.isBuffer(jpeg) || jpeg.length < 1 || jpeg.length > 512 * 1024)
        throw new ErrorVision('FOTOGRAMA_INVALIDO', 400);
      const r = await solicitar('/v1/analisis', { method: 'POST', body: jpeg,
        headers: { 'Content-Type': 'image/jpeg', 'X-LV-Captura': capturaId, 'X-LV-Secuencia': String(secuencia) } });
      if (!['propuesta', 'revision', 'espera'].includes(r?.estado) || typeof r.motivo !== 'string' || !/^[a-z_]{1,80}$/.test(r.motivo) ||
          r.registroConfirmado !== false || r.pruebaDeVida !== 'no_implementada' ||
          typeof r.analisis !== 'object' || !r.analisis || !Object.hasOwn(r, 'cruce') ||
          typeof r.versionModelos !== 'string' || !/^[0-9a-f]{64}$/.test(r.versionModelos) ||
          r.versionGaleria !== null && (typeof r.versionGaleria !== 'string' || !VERSION.test(r.versionGaleria)) ||
          r.versionCalibracion !== null && (typeof r.versionCalibracion !== 'string' || !VERSION.test(r.versionCalibracion)))
        throw new ErrorVision('RESPUESTA_VISION_INVALIDA');
      // Lista cerrada: nunca devolver imágenes, embeddings u otros campos imprevistos.
      const a = r.analisis;
      if (a.identidad !== null && !UUID.test(a.identidad) || !numeroONull(a.similitud, -1.000001, 1.000001) ||
          !numeroONull(a.centro_x, 0, 1)) throw new ErrorVision('RESPUESTA_VISION_INVALIDA');
      if (r.cruce !== null && (!UUID.test(r.cruce?.id) || !UUID.test(r.cruce?.perfilId) ||
          !['ingreso', 'salida'].includes(r.cruce?.tipo) || r.cruce?.secuencia !== secuencia ||
          r.estado !== 'propuesta' || r.cruce.perfilId !== a.identidad || !r.versionGaleria || !r.versionCalibracion))
        throw new ErrorVision('RESPUESTA_VISION_INVALIDA');
      return { estado: r.estado, motivo: r.motivo,
        analisis: { identidad: a.identidad, similitud: a.similitud, centro_x: a.centro_x },
        cruce: r.cruce === null ? null : { id: r.cruce.id, perfilId: r.cruce.perfilId, tipo: r.cruce.tipo, secuencia },
        versionModelos: r.versionModelos, versionGaleria: r.versionGaleria, versionCalibracion: r.versionCalibracion,
        registroConfirmado: false, pruebaDeVida: 'no_implementada' };
    },
    async cargarGaleria({ version, referencias }) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(version) || !referencias || typeof referencias !== 'object' ||
          Object.keys(referencias).length < 1 || Object.keys(referencias).length > 3 ||
          Object.entries(referencias).some(([id, v]) => !UUID.test(id) || !Array.isArray(v) || v.length !== 128 ||
            v.some(x => typeof x !== 'number' || !Number.isFinite(x)))) throw new ErrorVision('GALERIA_INVALIDA', 400);
      const cuerpo = JSON.stringify({ version, referencias });
      if (Buffer.byteLength(cuerpo) > 16384) throw new ErrorVision('GALERIA_INVALIDA', 400);
      const r = await solicitar('/v1/galeria', { method: 'PUT', body: cuerpo, headers: { 'Content-Type': 'application/json' } });
      if (r?.estado !== 'cargada' || r.version !== version) throw new ErrorVision('RESPUESTA_VISION_INVALIDA');
      return { estado: 'cargada', version };
    },
  });
}
