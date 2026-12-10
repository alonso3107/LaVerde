import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as siguiente } from 'node:timers/promises';
import { parseHTML } from 'linkedom';
import { crearCaptura } from '../src/js/captura.mjs';
import { vistaCamara } from '../src/js/vistas/camara.mjs';
import { resolverRuta } from '../src/js/rutas.mjs';
import { instalarMarco } from '../src/js/marco.mjs';

// Fixtures de cámara/DOM. Sin cámara real, voluntarios, red o imágenes personales.
function stream() {
  const track = new EventTarget();track.paradas = 0;
  track.stop = () => track.paradas++;
  return { track, getTracks: () => [track], getVideoTracks: () => [track] };
}
function fixture({ fallo, pendiente, seguro = true } = {}) {
  const flujo = stream(), estados = [], llamadas = [], dibujos = [];
  const video = { srcObject: null, readyState: 2, videoWidth: 1280, videoHeight: 720, play: async () => {} };
  const lienzo = { width: 0, height: 0, getContext: () => ({ drawImage: (...a) => dibujos.push(a) }),
    toDataURL: () => 'data:image/jpeg;base64,RklYVFVSRQ==' };
  const imagen = { hidden: true, removeAttribute(nombre) { delete this[nombre]; } };
  const medios = { getUserMedia: async c => { llamadas.push(c); if (fallo) throw { name: fallo }; return pendiente ? pendiente : flujo; } };
  const control = crearCaptura({ video, lienzo, imagen, medios, seguro, alEstado: s => estados.push(s) });
  return { control, video, lienzo, imagen, estados, llamadas, dibujos, flujo };
}

test('no solicita cámara sin gesto; al activar pide video trasero ideal sin audio y captura limitada', async () => {
  const f = fixture();assert.equal(f.llamadas.length, 0);
  await f.control.iniciar();assert.equal(f.llamadas.length, 1);
  assert.equal(f.llamadas[0].audio, false);assert.equal(f.llamadas[0].video.facingMode.ideal, 'environment');
  assert.equal(f.estados.at(-1).estado, 'activa');
  assert.deepEqual(f.control.capturar(), { ancho: 640, alto: 360 });
  assert.equal(f.dibujos.length, 1);assert.match(f.imagen.src, /^data:image\/jpeg/);
  f.control.detener();assert.equal(f.flujo.track.paradas, 1);
  assert.equal(f.video.srcObject, null);assert.equal(f.imagen.src, undefined);assert.equal(f.lienzo.width, 0);
});

test('foto vertical conserva proporción sin estirarla', async () => {
  const f = fixture();await f.control.iniciar();f.video.videoWidth = 1080;f.video.videoHeight = 1920;
  assert.deepEqual(f.control.capturar(), { ancho: 203, alto: 360 });
  f.control.destruir();
});

test('permiso denegado, cámara ausente u ocupada ofrecen mensajes y permiten reintento', async () => {
  for (const [fallo, texto] of [['NotAllowedError', /Permiso.*denegado/], ['NotFoundError', /No se encontró/], ['NotReadableError', /otras aplicaciones/]]) {
    const f = fixture({ fallo });await f.control.iniciar();
    assert.equal(f.estados.at(-1).estado, 'error');assert.match(f.estados.at(-1).mensaje, texto);
    await f.control.iniciar();assert.equal(f.llamadas.length, 2);
    assert.equal(f.video.srcObject, null);
  }
});

test('HTTPS no confiable o API ausente no solicitan permiso ni producen imagen', async () => {
  const f = fixture({ seguro: false });await f.control.iniciar();assert.equal(f.llamadas.length, 0);
  assert.match(f.estados.at(-1).mensaje, /HTTPS/);assert.equal(f.control.capturar(), null);
});

test('cancelar solicitud pendiente libera cualquier permiso concedido tarde', async () => {
  let conceder;const pendiente = new Promise(r => { conceder = r; });
  const f = fixture({ pendiente });const apertura = f.control.iniciar();
  await f.control.iniciar();assert.equal(f.llamadas.length, 1);
  f.control.detener();conceder(f.flujo);await apertura;
  assert.equal(f.flujo.track.paradas, 1);assert.equal(f.video.srcObject, null);
  assert.equal(f.estados.at(-1).estado, 'detenida');
});

test('salir mientras espera permiso descarta flujo tardío sin reactivar la vista', async () => {
  let conceder;const pendiente = new Promise(r => { conceder = r; });const f = fixture({ pendiente });
  const apertura = f.control.iniciar();f.control.destruir();const n = f.estados.length;
  conceder(f.flujo);await apertura;
  assert.equal(f.estados.length, n);assert.equal(f.flujo.track.paradas, 1);
  await f.control.iniciar();assert.equal(f.llamadas.length, 1);
});

test('pérdida de cámara y fallo de reproducción liberan pistas y limpian imagen', async () => {
  const f = fixture();await f.control.iniciar();f.control.capturar();f.flujo.track.dispatchEvent(new Event('ended'));
  assert.equal(f.video.srcObject, null);assert.equal(f.imagen.hidden, true);assert.match(f.estados.at(-1).mensaje, /dejó de estar/);
  const g = fixture();g.video.play = async () => { throw new Error('reproducción bloqueada'); };
  await g.control.iniciar();assert.equal(g.flujo.track.paradas, 1);assert.equal(g.estados.at(-1).estado, 'error');
});

test('sin fotograma no dibuja, y fallo canvas no deja una nueva imagen', async () => {
  const f = fixture();await f.control.iniciar();f.video.readyState = 1;
  assert.equal(f.control.capturar(), null);assert.equal(f.dibujos.length, 0);
  f.video.readyState = 2;f.lienzo.getContext = () => null;
  assert.equal(f.control.capturar(), null);assert.equal(f.imagen.hidden, true);f.control.destruir();
});

test('pantalla cámara: control por rol, ruta, botones y liberación al ocultar página', async () => {
  const { window } = parseHTML('<html><body><header class="cabecera"><button id="cerrar-sesion"></button></header><main id="contenido"></main></body></html>');
  globalThis.window = window;globalThis.document = window.document;globalThis.Node = window.Node;
  window.HTMLElement.prototype.focus = () => {};
  window.matchMedia = () => ({ matches: true, addEventListener() {} });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const seguro = globalThis.isSecureContext;const flujo = stream();let pedidos = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => { pedidos++;return flujo; } } } });
  globalThis.isSecureContext = true;
  try {
    const cuenta = rol => ({ usuario: { rol } });const marco = instalarMarco();
    assert.deepEqual(resolverRuta('#/camara'), { nombre: 'camara', id: null });
    marco(cuenta('lector_tablero'), { nombre: 'guardias' }, null);
    assert.equal(document.querySelector('a[href="#/camara"]'), null);
    vistaCamara({ sesion: cuenta('lector_tablero') });assert.equal(document.querySelector('video'), null);
    marco(cuenta('operador_registro'), { nombre: 'camara' }, null);
    assert.equal(document.querySelector('a[href="#/camara"]').getAttribute('aria-current'), 'page');
    const salir = vistaCamara({ sesion: cuenta('operador_registro') });
    document.querySelector('video').play = async () => {};
    assert.equal(pedidos, 0);assert.equal(document.querySelector('#camara-capturar').disabled, true);
    document.querySelector('#camara-activar').click();await siguiente();assert.equal(pedidos, 1);
    assert.equal(document.querySelector('#camara-detener').disabled, false);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(flujo.track.paradas, 1);assert.equal(document.querySelector('video').srcObject, null);
    assert.equal(document.querySelector('#camara-activar').disabled, false);
    salir();assert.equal(document.querySelector('video').srcObject, null);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);else delete globalThis.navigator;
    globalThis.isSecureContext = seguro;
  }
});

test('router real libera cámara al navegar y antes de esperar el cierre de sesión', async () => {
  const { readFile } = await import('node:fs/promises');
  const { window } = parseHTML(await readFile(new URL('../src/index.html', import.meta.url), 'utf8'));
  globalThis.window = window;globalThis.document = window.document;globalThis.Node = window.Node;
  globalThis.CustomEvent = window.CustomEvent;
  window.HTMLElement.prototype.focus = () => {};
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.location = { hash: '#/camara' };
  globalThis.history = { replaceState(_a, _b, hash) { location.hash = hash; } };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const fetchAntes = globalThis.fetch, seguroAntes = globalThis.isSecureContext;
  const flujos = [];let confirmarCierre;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
    getUserMedia: async () => { const f = stream();flujos.push(f);return f; },
  } } });
  globalThis.isSecureContext = true;
  globalThis.fetch = async (ruta, opciones) => {
    if (opciones.method === 'DELETE') return new Promise(r => { confirmarCierre = () => r(new Response(null, { status: 204 })); });
    if (ruta === '/api/v1/sesiones/actual') return Response.json({ usuario: { usuario: 'operador', rol: 'operador_registro' } });
    if (ruta.includes('/guardias?')) return Response.json({ data: [], pagination: { nextOffset: null } });
    throw new Error(`Red no prevista: ${ruta}`);
  };
  try {
    await import('../src/js/app.mjs?fixture=camara');
    document.querySelector('video').play = async () => {};
    document.querySelector('#camara-activar').click();await siguiente();
    location.hash = '#/guardias';window.dispatchEvent(new window.Event('hashchange'));await siguiente();
    assert.equal(flujos[0].track.paradas, 1);assert.equal(document.querySelector('video'), null);
    location.hash = '#/camara';window.dispatchEvent(new window.Event('hashchange'));
    document.querySelector('video').play = async () => {};
    document.querySelector('#camara-activar').click();await siguiente();
    document.querySelector('#cerrar-sesion').click();
    assert.equal(flujos[1].track.paradas, 1);assert.equal(document.querySelector('video').srcObject, null);
    confirmarCierre();await siguiente();
  } finally {
    globalThis.fetch = fetchAntes;globalThis.isSecureContext = seguroAntes;
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);else delete globalThis.navigator;
  }
});
