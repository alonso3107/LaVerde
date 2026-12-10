import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as siguienteTurno } from 'node:timers/promises';
import { parseHTML } from 'linkedom';
import { h, reemplazar, montar } from '../src/js/ui.mjs';
import { vistaGuardias } from '../src/js/vistas/guardias.mjs';
import { vistaGuardia } from '../src/js/vistas/guardia.mjs';
import { vistaBitacora } from '../src/js/vistas/bitacora.mjs';
import { instalarMarco } from '../src/js/marco.mjs';

// Pruebas DOM aisladas: sin navegador, servidor real, credenciales ni conexión a la VM.
const originalFetch = globalThis.fetch;
const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const cuenta = rol => ({ usuario: { usuario: rol === 'lector_tablero' ? 'lector' : 'operador', rol } });
const guardia = { id: ID, nombre: 'Guardia de prueba', estado: 'abierta', abiertaEn: '2026-10-20T16:00:00Z' };
let personas;
let solicitudes;
let atender;
let foco;

beforeEach(() => {
  const { window } = parseHTML('<!doctype html><html><body data-vista="aplicacion"><header class="cabecera"><button id="cerrar-sesion">Cerrar sesión</button></header><main id="contenido"></main><div id="anuncio"></div></body></html>');
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.Node = window.Node;
  globalThis.CustomEvent = window.CustomEvent;
  window.matchMedia = () => ({ matches: true, addEventListener() {} });
  foco = null;
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => foco });
  window.HTMLElement.prototype.focus = function () { foco = this; };
  personas = Array.from({ length: 13 }, (_, i) => ({ trabajadorId: `${ID.slice(0, -2)}${String(i + 1).padStart(2, '0')}`,
    nombre: `Trabajador Ficticio ${String(i + 1).padStart(2, '0')}`, rolLaboral: 'perforista', estado: 'fuera', ultimoEventoId: null }));
  solicitudes = [];
  atender = (ruta, opciones) => {
    if (ruta.endsWith('/presencia')) return { data: structuredClone(personas) };
    if (ruta.includes('/dispositivos')) return { data: [{ id: ID }] };
    if (ruta === `/api/v1/guardias/${ID}`) return guardia;
    if (ruta.includes('/guardias?')) return { data: [guardia], pagination: { nextOffset: null } };
    throw new Error(`Ruta de fixture no prevista: ${ruta} ${opciones.method}`);
  };
  globalThis.fetch = async (ruta, opciones) => {
    solicitudes.push({ ruta, opciones });
    const datos = await atender(ruta, opciones);
    return datos instanceof Response ? datos : Response.json(datos);
  };
});

afterEach(() => { globalThis.fetch = originalFetch; });

test('contenido condicional: no imprime booleanos, conserva cero y trata texto del servidor sin HTML', () => {
  const elemento = h('div', {}, [false, [null, 0, '<img src=x onerror=alert(1)>', true]]);
  reemplazar(document.getElementById('contenido'), false, [undefined, elemento]);
  assert.equal(elemento.textContent, '0<img src=x onerror=alert(1)>');
  assert.equal(elemento.querySelector('img'), null);
  montar(false, null, elemento);
  assert.equal(document.getElementById('contenido').textContent, elemento.textContent);
});

test('listado lector: singular correcto, sin false ni acción para abrir guardias', async () => {
  await vistaGuardias({ sesion: cuenta('lector_tablero') });
  assert.match(document.body.textContent, /Mostrando 1 guardia\b/);
  assert.doesNotMatch(document.body.textContent, /1 guardias|false/);
  assert.equal(document.querySelector('a[href="#/guardias/nueva"]'), null);
});

test('presencia lector: trece personas, cero dentro, sin acciones de registro y búsqueda funcional', async () => {
  await vistaGuardia({ id: ID, sesion: cuenta('lector_tablero') });
  assert.equal(document.querySelectorAll('tbody tr').length, 13);
  assert.deepEqual([...document.querySelectorAll('.resumen__cifra')].map(n => n.textContent), ['0', '13']);
  assert.equal(document.querySelector('#presencia-accion'), null);
  assert.equal(document.querySelector('tbody button'), null);
  assert.match(document.body.textContent, /Modo consulta/);
  assert.doesNotMatch(document.body.textContent, /false/);
  const buscar = document.getElementById('buscar');
  buscar.value = 'ficticio 01'; buscar.dispatchEvent(new window.Event('input'));
  assert.equal([...document.querySelectorAll('tbody tr')].filter(n => !n.hidden).length, 1);
  assert.match(document.querySelector('.personas__resultados').textContent, /1 de 13/);
});

test('registro operador: requiere confirmación, conserva UUID tras 503 y actualiza presencia tras acuse', async () => {
  let intentos = 0;
  const base = atender;
  atender = (ruta, opciones) => {
    if (ruta === '/api/v1/eventos') {
      intentos++;
      if (intentos === 1) return Response.json({ error: { codigo: 'SERVICIO_NO_DISPONIBLE' } }, { status: 503 });
      return { id: JSON.parse(opciones.body).id, recibidoEn: '2026-10-20T16:01:00Z' };
    }
    return base(ruta, opciones);
  };
  await vistaGuardia({ id: ID, sesion: cuenta('operador_registro') });
  assert.equal(document.querySelectorAll('.boton--registro').length, 13);
  document.querySelector('.boton--registro').click();
  assert.equal(intentos, 0);
  document.querySelector('.boton--confirmar').click();
  await siguienteTurno();
  const reintentar = [...document.querySelectorAll('tbody button')].find(n => n.textContent === 'Reintentar');
  assert.ok(reintentar); reintentar.click(); await siguienteTurno();
  const envios = solicitudes.filter(s => s.ruta === '/api/v1/eventos').map(s => JSON.parse(s.opciones.body));
  assert.equal(envios.length, 2);
  assert.equal(envios[0].id, envios[1].id);
  assert.deepEqual([...document.querySelectorAll('.resumen__cifra')].map(n => n.textContent), ['1', '12']);
  assert.match(document.querySelector('tbody tr').textContent, /Dentro/);
  assert.ok(document.querySelector('button[aria-label^="Registrar salida"]'));
});

test('sin dispositivo: registra aviso y bloquea los trece controles de escritura', async () => {
  const base = atender;
  atender = (ruta, opciones) => ruta.includes('/dispositivos') ? { data: [] } : base(ruta, opciones);
  await vistaGuardia({ id: ID, sesion: cuenta('operador_registro') });
  assert.equal(document.querySelectorAll('.boton--registro[disabled]').length, 13);
  assert.match(document.body.textContent, /No hay un dispositivo/);
});

test('guardia cerrada: operador consulta sin botones para registrar', async () => {
  const base = atender;
  atender = (ruta, opciones) => ruta === `/api/v1/guardias/${ID}` ? { ...guardia, estado: 'cerrada' } : base(ruta, opciones);
  await vistaGuardia({ id: ID, sesion: cuenta('operador_registro') });
  assert.equal(document.querySelector('tbody button'), null);
  assert.match(document.querySelector('.chip--cerrada').textContent, /Cerrada/);
});

test('bitácora: Cargar más usa offset, conserva filas y no imprime false en la última página', async () => {
  atender = ruta => {
    const url = new URL(ruta, 'https://fixture.invalid');
    assert.equal(url.searchParams.get('limit'), '10');
    const offset = Number(url.searchParams.get('offset'));
    return { data: Array.from({ length: offset === 0 ? 10 : 1 }, (_, i) => ({ trabajadorNombre: `Persona ${offset + i + 1}`,
      tipo: 'ingreso', recibidoEn: '2026-10-20T16:00:00Z', ocurridoEn: '2026-10-20T16:00:00Z' })),
    pagination: { nextOffset: offset === 0 ? 10 : null } };
  };
  await vistaBitacora({ id: ID });
  [...document.querySelectorAll('button')].find(n => n.textContent === 'Cargar más').click();
  await siguienteTurno();
  assert.equal(document.querySelectorAll('tbody tr').length, 11);
  assert.match(document.body.textContent, /Mostrando 11 registros/);
  assert.doesNotMatch(document.body.textContent, /false/);
  assert.equal(solicitudes.length, 2);
});

test('menú compacto: expansión accesible, navegación contextual, Escape y salida única', () => {
  let cierres = 0;
  document.getElementById('cerrar-sesion').addEventListener('click', () => cierres++);
  const actualizar = instalarMarco();
  actualizar(cuenta('lector_tablero'), { nombre: 'guardia', id: ID }, ID);
  const toggle = document.querySelector('.hotbar__alternar');
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(document.querySelector('.hotbar').getAttribute('aria-modal'), 'true');
  assert.equal(document.getElementById('contenido').inert, true);
  assert.ok(document.querySelector(`a[href="#/guardias/${ID}/bitacora"]`));
  const escape = new window.Event('keydown', { bubbles: true });
  Object.defineProperty(escape, 'key', { value: 'Escape' });
  toggle.dispatchEvent(escape);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(document.getElementById('contenido').inert, false);
  document.querySelector('.hotbar__salir').click(); assert.equal(cierres, 1);
  actualizar(null, { nombre: 'inicio' }, null);
  assert.equal(document.querySelector('.hotbar').hidden, true);
});

test('arranque CSR: el documento real inicia como lector y monta el marco sin errores de importación', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../src/index.html', import.meta.url), 'utf8');
  const { window: nueva } = parseHTML(html);
  globalThis.window = nueva; globalThis.document = nueva.document; globalThis.Node = nueva.Node;
  nueva.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.location = { hash: '#/' };
  globalThis.history = { replaceState(_estado, _titulo, ruta) { location.hash = ruta; } };
  const base = atender;
  atender = (ruta, opciones) => ruta === '/api/v1/sesiones/actual' ? cuenta('lector_tablero') : base(ruta, opciones);
  await import('../src/js/app.mjs?fixture=arranque');
  assert.equal(document.body.dataset.vista, 'aplicacion');
  assert.equal(document.querySelector('.hotbar').hidden, false);
  assert.match(document.getElementById('sesion-usuario').textContent, /lector/);
  assert.match(document.querySelector('h1').textContent, /Guardias/);
  assert.equal(document.querySelector('.hotbar [aria-current="page"]').getAttribute('href'), '#/guardias');
  assert.doesNotMatch(document.getElementById('contenido').textContent, /false/);
});
