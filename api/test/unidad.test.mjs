import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from '../src/server.mjs';
import { leerPaginacion, pagina } from '../src/paginacion.mjs';
import { fechaDispositivo, uuid } from '../src/validacion.mjs';
import {
  HASH_SENUELO, hashClave, hashToken, nuevoTokenSesion, verificarClave,
} from '../src/credenciales.mjs';
import { cookieExpirada, cookieSesion, exigirMismoOrigen, leerToken } from '../src/sesion.mjs';

const CONFIG = { sesionMinutos: 60, origenesPermitidos: ['https://127.0.0.1:8443'] };
const bdCaida = { query: async () => { throw Object.assign(new Error('caída'), { code: 'ECONNREFUSED' }); } };

async function servicio(t, { db = bdCaida, log = () => {} } = {}) {
  const server = createServer({ db, config: CONFIG, log });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('healthz acredita solo la vida del proceso', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/healthz`);
  // Assert
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { estado: 'ok', alcance: 'proceso' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('readyz responde 503 cuando la BD no está disponible', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/readyz`);
  // Assert
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { estado: 'no_listo', pendientes: ['persistencia'] });
});

test('readyz responde 200 con BD disponible y declara lo no habilitado', async t => {
  // Arrange
  const base = await servicio(t, { db: { query: async () => ({ rows: [] }) } });
  // Act
  const cuerpo = await (await fetch(`${base}/readyz`)).json();
  // Assert
  assert.equal(cuerpo.estado, 'listo');
  assert.ok(cuerpo.noHabilitado.includes('autorizacion_de_disparo'));
});

test('una ruta inexistente devuelve 404 con error JSON e id de solicitud', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/api/v1/no-existe`);
  const cuerpo = await res.json();
  // Assert
  assert.equal(res.status, 404);
  assert.equal(cuerpo.error.codigo, 'RUTA_NO_ENCONTRADA');
  assert.equal(cuerpo.error.idSolicitud, res.headers.get('x-request-id'));
});

test('un método no admitido devuelve 405 con Allow', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/healthz`, { method: 'POST', body: '{}' });
  // Assert
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('allow'), 'GET');
});

test('HEAD conserva el código HTTP sin enviar cuerpo', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/readyz`, { method: 'HEAD' });
  // Assert
  assert.equal(res.status, 503);
  assert.equal(await res.text(), '');
});

test('los registros omiten parámetros de consulta', async t => {
  // Arrange
  const logs = [];
  const base = await servicio(t, { log: linea => logs.push(linea) });
  // Act
  await (await fetch(`${base}/healthz?dato=NO_REGISTRAR`)).text();
  // Assert
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]).path, '/healthz');
  assert.ok(!logs[0].includes('NO_REGISTRAR'));
});

test('una BD caída durante una operación responde 503 sin detalles internos', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/api/v1/sesiones/actual`, {
    headers: { Cookie: `__Host-lv_session=${'a'.repeat(43)}` },
  });
  const texto = await res.text();
  // Assert
  assert.equal(res.status, 503);
  assert.ok(!texto.includes('ECONNREFUSED'));
});

test('el cuerpo con tipo distinto de JSON se rechaza con 415', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/api/v1/sesiones`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x',
  });
  // Assert
  assert.equal(res.status, 415);
});

test('un cuerpo mayor de 16 KiB se rechaza con 413', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/api/v1/sesiones`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario: 'x'.repeat(17 * 1024) }),
  });
  // Assert
  assert.equal(res.status, 413);
});

test('JSON mal formado se rechaza con 400', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/api/v1/sesiones`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"usuario":',
  });
  // Assert
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.codigo, 'JSON_INVALIDO');
});

test('un origen ajeno en una solicitud mutadora se rechaza con 403', async t => {
  // Arrange
  const base = await servicio(t);
  // Act
  const res = await fetch(`${base}/api/v1/sesiones`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://otro.example' },
    body: '{}',
  });
  // Assert
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.codigo, 'ORIGEN_NO_PERMITIDO');
});

test('paginación: valores por defecto y límites aceptados', () => {
  // Arrange
  const casos = [['', { limit: 50, offset: 0 }], ['limit=1&offset=0', { limit: 1, offset: 0 }],
    ['limit=50&offset=1000000', { limit: 50, offset: 1_000_000 }]];
  for (const [consulta, esperado] of casos) {
    // Act
    const resultado = leerPaginacion(new URLSearchParams(consulta));
    // Assert
    assert.deepEqual(resultado, esperado, consulta);
  }
});

test('paginación: rechaza valores fuera de rango, no enteros y duplicados', () => {
  // Arrange
  const invalidos = ['limit=0', 'limit=51', 'offset=-1', 'limit=2.5', 'limit=a', 'limit=05',
    'offset=1000001', 'limit=1&limit=2', 'offset=', 'limit=1e1'];
  for (const consulta of invalidos) {
    // Act
    const accion = () => leerPaginacion(new URLSearchParams(consulta));
    // Assert
    assert.throws(accion, error => error.status === 400, consulta);
  }
});

test('paginación: la fila sobrante indica otra página sin incluirla', () => {
  // Arrange
  const filas = [1, 2, 3];
  // Act
  const conMas = pagina(filas, { limit: 2, offset: 4 });
  const ultima = pagina([1], { limit: 2, offset: 6 });
  // Assert
  assert.deepEqual(conMas, { data: [1, 2], pagination:
    { limit: 2, offset: 4, returned: 2, hasMore: true, nextOffset: 6 } });
  assert.equal(ultima.pagination.hasMore, false);
  assert.equal(ultima.pagination.nextOffset, null);
});

test('validación: UUID y fecha del dispositivo', () => {
  // Arrange
  const ahora = Date.parse('2026-10-19T05:00:00Z');
  // Act y Assert
  assert.equal(uuid('3F2504E0-4F89-41D3-9A0C-0305E82C3301', 'id'), '3f2504e0-4f89-41d3-9a0c-0305e82c3301');
  assert.throws(() => uuid('no-es-uuid', 'id'), e => e.codigo === 'UUID_INVALIDO');
  assert.equal(fechaDispositivo('2026-10-19T00:00:00-05:00', 'f', ahora), '2026-10-19T05:00:00.000Z');
  assert.throws(() => fechaDispositivo('2026-10-19 00:00', 'f', ahora), e => e.codigo === 'FECHA_INVALIDA');
  assert.throws(() => fechaDispositivo('2026-10-19T05:06:00Z', 'f', ahora),
    e => e.codigo === 'FECHA_FUERA_DE_RANGO');
  assert.throws(() => fechaDispositivo('2026-10-11T04:59:00Z', 'f', ahora),
    e => e.codigo === 'FECHA_FUERA_DE_RANGO');
});

test('credenciales: scrypt verifica la clave correcta y rechaza otra', async () => {
  // Arrange
  const almacenado = await hashClave('clave-de-prueba-larga');
  // Act
  const correcta = await verificarClave('clave-de-prueba-larga', almacenado);
  const incorrecta = await verificarClave('otra-clave-distinta', almacenado);
  // Assert
  assert.match(almacenado, /^scrypt\$16384\$8\$5\$/);
  assert.equal(correcta, true);
  assert.equal(incorrecta, false);
  assert.equal(await verificarClave('cualquiera', HASH_SENUELO), false);
});

test('sesión: token de 32 bytes, hash SHA-256 y lectura estricta de la cookie', () => {
  // Arrange
  const token = nuevoTokenSesion();
  // Act
  const leido = leerToken({ headers: { cookie: `otra=1; __Host-lv_session=${token}` } });
  // Assert
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.equal(hashToken(token).length, 32);
  assert.equal(leido, token);
  assert.equal(leerToken({ headers: { cookie: '__Host-lv_session=corto' } }), null);
  assert.equal(leerToken({ headers: {} }), null);
});

test('sesión: atributos de la cookie emitida y expirada', () => {
  // Arrange y Act
  const emitida = cookieSesion('x', 3600);
  const expirada = cookieExpirada();
  // Assert
  for (const atributo of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) {
    assert.ok(emitida.includes(atributo), atributo);
    assert.ok(expirada.includes(atributo), atributo);
  }
  assert.ok(emitida.startsWith('__Host-lv_session='));
  assert.ok(!/Domain=/i.test(emitida));
  assert.ok(expirada.includes('Max-Age=0'));
});

test('sesión: comprobación de origen en solicitudes mutadoras', () => {
  // Arrange
  const permitidos = ['https://127.0.0.1:8443'];
  const pedir = headers => () => exigirMismoOrigen({ headers }, permitidos);
  // Act y Assert
  assert.doesNotThrow(pedir({}));
  assert.doesNotThrow(pedir({ origin: 'https://127.0.0.1:8443', 'sec-fetch-site': 'same-origin' }));
  assert.throws(pedir({ origin: 'https://otro.example' }), e => e.status === 403);
  assert.throws(pedir({ 'sec-fetch-site': 'cross-site' }), e => e.status === 403);
});
