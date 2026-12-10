import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crearClienteVision, aislarCaptura } from '../src/vision/cliente.mjs';
import { cifrarPlantilla, descifrarPlantilla, leerClavePlantillas } from '../src/vision/plantillas.mjs';
import { leerTokenVision } from '../src/vision/secretos.mjs';

const ID = '00000000-0000-4000-8000-000000000001';
const OTRO = '00000000-0000-4000-8000-000000000002';
const token = 'T'.repeat(43);
const contexto = { perfilId: ID, modeloSha256: 'a'.repeat(64), versionGaleria: 'SOLO-TEST' };
const vector = [1, ...Array(127).fill(0)];
const salida = () => ({ estado: 'revision', motivo: 'sin_rostro',
  analisis: { identidad: null, similitud: null, centro_x: null }, cruce: null,
  versionModelos: 'a'.repeat(64), versionGaleria: null, versionCalibracion: null,
  registroConfirmado: false, pruebaDeVida: 'no_implementada' });
const fotograma = { capturaId: ID, secuencia: 1, jpeg: Buffer.from('JPEG-FICTICIO') };

test('plantillas: cifrado aleatorio autenticado y vuelta exacta float32', () => {
  const clave = randomBytes(32);
  const a = cifrarPlantilla(vector, contexto, clave, 'demo-v1');
  const b = cifrarPlantilla(vector, contexto, clave, 'demo-v1');
  assert.notEqual(a.nonce, b.nonce); assert.notEqual(a.cifrado, b.cifrado);
  assert.deepEqual(descifrarPlantilla(a, contexto, clave), vector);
  assert.equal(Buffer.from(a.cifrado, 'base64').length, 512);
  assert.ok(!Object.hasOwn(a, 'vector'));
});

test('plantillas: rechazo de alteración, clave y contexto equivocados', () => {
  const clave = randomBytes(32), sobre = cifrarPlantilla(vector, contexto, clave, 'demo-v1');
  for (const campo of ['nonce', 'tag', 'cifrado']) {
    const bytes = Buffer.from(sobre[campo], 'base64'); bytes[0] ^= 1;
    assert.throws(() => descifrarPlantilla({ ...sobre, [campo]: bytes.toString('base64') }, contexto, clave), /PLANTILLA_NO_AUTENTICADA/);
  }
  for (const ctx of [{ ...contexto, perfilId: OTRO }, { ...contexto, modeloSha256: 'b'.repeat(64) },
    { ...contexto, versionGaleria: 'otra' }]) assert.throws(() => descifrarPlantilla(sobre, ctx, clave), /PLANTILLA_NO_AUTENTICADA/);
  assert.throws(() => descifrarPlantilla(sobre, contexto, randomBytes(32)), /PLANTILLA_NO_AUTENTICADA/);
  assert.throws(() => descifrarPlantilla({ ...sobre, keyId: 'otra' }, contexto, clave), /PLANTILLA_NO_AUTENTICADA/);
  assert.throws(() => descifrarPlantilla({ ...sobre, vector }, contexto, clave), /PLANTILLA_NO_AUTENTICADA/);
});

test('plantillas: rechazo de vectores vacíos, dimensiones y números inválidos', () => {
  for (const v of [[], Array(128).fill(0), Array(128).fill(Infinity), Array(128).fill(1e80),
    Array(128).fill(true), Array(128).fill('1')])
    assert.throws(() => cifrarPlantilla(v, contexto, randomBytes(32), 'demo-v1'), /PLANTILLA_INVALIDA/);
});

test('secretos: se rechazan permisos públicos, enlaces y tamaños inválidos', () => {
  // Temporales ficticios conservados en tmp; no contienen claves de la aplicación.
  const carpeta = mkdtempSync(join(tmpdir(), 'laverde-fixture-'));
  const ruta = join(carpeta, 'token'), clave = join(carpeta, 'clave'), enlace = join(carpeta, 'enlace');
  writeFileSync(ruta, token, { mode: 0o600 }); writeFileSync(clave, randomBytes(32), { mode: 0o600 });
  assert.equal(leerTokenVision(ruta), token); assert.equal(leerClavePlantillas(clave).length, 32);
  symlinkSync(ruta, enlace); assert.throws(() => leerTokenVision(enlace), /ARCHIVO_PRIVADO_INVALIDO/);
  chmodSync(ruta, 0o644); assert.throws(() => leerTokenVision(ruta), /ARCHIVO_PRIVADO_INVALIDO/);
  assert.throws(() => leerClavePlantillas(enlace), /ARCHIVO_PRIVADO_INVALIDO/);
});

test('capturas: aislamiento estable por propietario, guardia, dispositivo y fuente', () => {
  const c = { propietarioId: ID, guardiaId: ID, dispositivoId: ID, capturaId: ID, fuente: 'vivo' };
  const base = aislarCaptura(c); assert.equal(aislarCaptura(c), base);
  for (const campo of ['propietarioId', 'guardiaId', 'dispositivoId', 'capturaId'])
    assert.notEqual(aislarCaptura({ ...c, [campo]: OTRO }), base);
  assert.notEqual(aislarCaptura({ ...c, fuente: 'video_prueba' }), base);
  assert.throws(() => aislarCaptura({ ...c, propietarioId: '' }), /CONTEXTO_CAPTURA_INVALIDO/);
});

test('cliente: token interno, límites y exclusión de campos biométricos imprevistos', async () => {
  let invocaciones = 0;
  const cliente = crearClienteVision({ token, fetchImpl: async (url, opciones) => {
    invocaciones++;
    assert.equal(url.href, 'http://127.0.0.1:8000/v1/analisis');
    assert.equal(opciones.headers.Authorization, `Bearer ${token}`);
    assert.equal(opciones.headers['X-LV-Captura'], ID); assert.equal(opciones.redirect, 'error');
    assert.ok(!Object.hasOwn(opciones.headers, 'Cookie'));
    return Response.json({ ...salida(), vector, imagen: 'PRIVADO' });
  } });
  const r = await cliente.analizar(fotograma);
  assert.ok(!Object.hasOwn(r, 'vector')); assert.ok(!JSON.stringify(r).includes('PRIVADO'));
  for (const invalido of [{ ...fotograma, secuencia: 0 }, { ...fotograma, capturaId: 'nombre' },
    { ...fotograma, jpeg: Buffer.alloc(512 * 1024 + 1) }]) await assert.rejects(cliente.analizar(invalido), /FOTOGRAMA_INVALIDO/);
  assert.equal(invocaciones, 1);
});

test('cliente: galería interna de tres perfiles como máximo; sin lectura de plantillas', async () => {
  const cliente = crearClienteVision({ token, fetchImpl: async (url, o) => {
    assert.equal(url.pathname, '/v1/galeria'); assert.equal(o.method, 'PUT');
    assert.equal(JSON.parse(o.body).referencias[ID].length, 128);
    return Response.json({ estado: 'cargada', version: 'SOLO-TEST', referencias: { [ID]: vector } });
  } });
  assert.deepEqual(await cliente.cargarGaleria({ version: 'SOLO-TEST', referencias: { [ID]: vector } }),
    { estado: 'cargada', version: 'SOLO-TEST' });
  await assert.rejects(cliente.cargarGaleria({ version: 'SOLO-TEST', referencias: { [ID]: [true] } }), /GALERIA_INVALIDA/);
});

test('cliente: fallos, cuerpos grandes, respuestas incoherentes y detalles internos no se propagan', async () => {
  for (const fetchImpl of [async () => { throw new Error('SECRETO_INTERNO'); },
    async () => new Response('SECRETO_INTERNO', { status: 500 }),
    async () => Response.json({ ...salida(), registroConfirmado: true }),
    async () => Response.json({ ...salida(), cruce: { id: ID, perfilId: ID, tipo: 'ingreso', secuencia: 9 } }),
    async () => new Response('x'.repeat(65537), { headers: { 'Content-Type': 'application/json' } })]) {
    const cliente = crearClienteVision({ token, fetchImpl });
    await assert.rejects(cliente.analizar(fotograma), e => /VISION/.test(e.codigo) && !e.message.includes('SECRETO_INTERNO'));
  }
  const ocupado = crearClienteVision({ token, fetchImpl: async () => new Response('', { status: 429 }) });
  await assert.rejects(ocupado.analizar(fotograma), e => e.status === 429);
});

test('cliente: destino fijo de loopback y configuración acotada', () => {
  for (const url of ['https://127.0.0.1:8000', 'http://example.com', 'http://127.0.0.1/ruta', 'http://x:y@127.0.0.1'])
    assert.throws(() => crearClienteVision({ token, url }), /CONFIGURACION_VISION_INVALIDA/);
  assert.throws(() => crearClienteVision({ token: 'invalido' }), /CONFIGURACION_VISION_INVALIDA/);
});

test('cliente de estado autentica y rechaza metadatos ausentes, sin divulgar datos adicionales',async()=>{
 const datos={versionModelos:'a'.repeat(64),versionGaleria:null,versionCalibracion:null,aceptacionFacial:false,pruebaDeVida:'no_implementada',secreto:'NO-RETORNAR'};
 const c=crearClienteVision({token,fetchImpl:async(_url,o)=>{assert.equal(o.headers.Authorization,`Bearer ${token}`);return Response.json(datos);}});
 assert.equal(Object.hasOwn(await c.estado(),'secreto'),false);
 delete datos.versionGaleria;await assert.rejects(c.estado(),/RESPUESTA_VISION_INVALIDA/);
});
test('detener captura interna acepta 204 sin analizar un cuerpo JSON',async()=>{
 const c=crearClienteVision({token,fetchImpl:async(url,o)=>{assert.equal(o.method,'DELETE');assert.equal(url.pathname,`/v1/capturas/${ID}`);return new Response(null,{status:204});}});
 await c.detenerCaptura(ID);await assert.rejects(c.detenerCaptura('no-uuid'));
});
