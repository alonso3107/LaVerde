// Requiere una BD de prueba desechable (nunca la del laboratorio): ver README, «Pruebas».
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createServer } from '../src/server.mjs';
import { leerMigraciones, migrar } from '../src/db/migrar.mjs';
import { sembrar } from '../src/db/sembrar.mjs';
import { crearUsuario } from '../src/db/crear-usuario.mjs';

const ACTIVA = process.env.LV_TEST_DB === '1';
const ORIGEN = 'https://127.0.0.1:8443';
const CLAVE_OPERADOR = 'operador-de-prueba-123';
const CLAVE_LECTOR = 'lector-de-prueba-123';

const conexion = variable => ({
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: 'laverde',
  user: variable === 'LV_TEST_CLAVE_MIGRADOR_FILE' ? 'lv_migrador' : 'lv_app',
  password: ACTIVA ? readFileSync(process.env[variable], 'utf8').trim() : '',
});

describe('API contra PostgreSQL real', { skip: !ACTIVA && 'LV_TEST_DB=1 no definido' }, () => {
  let migrador, app, server, base;

  before(async () => {
    migrador = new pg.Client(conexion('LV_TEST_CLAVE_MIGRADOR_FILE'));
    await migrador.connect();
    await migrador.query(`DO $$ DECLARE t text; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'laverde' LOOP
        EXECUTE format('DROP TABLE laverde.%I CASCADE', t); END LOOP; END $$`);
    await migrar(migrador, await leerMigraciones(), () => {});
    await sembrar(migrador);
    // Una actualización deja la nueva versión de TRB-01 al final del heap: sin ORDER BY, el
    // orden físico ya no coincide con el alfabético y la prueba de paginación lo detecta.
    await migrador.query("UPDATE laverde.catalogo_trabajadores SET nombre = nombre WHERE codigo = 'TRB-01'");
    await crearUsuario(migrador, 'operador', 'operador_registro', CLAVE_OPERADOR);
    await crearUsuario(migrador, 'lector', 'lector_tablero', CLAVE_LECTOR);
    await crearUsuario(migrador, 'bloqueable', 'lector_tablero', 'clave-bloqueable-123');
    app = new pg.Pool({ ...conexion('LV_TEST_CLAVE_APP_FILE'), max: 5 });
    server = createServer({
      db: app, config: { sesionMinutos: 60, origenesPermitidos: [ORIGEN] }, log: () => {},
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await app.end();
    await migrador.end();
  });

  const pedir = (ruta, { metodo = 'GET', cookie, cuerpo, origen } = {}) => fetch(`${base}${ruta}`, {
    method: metodo,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(origen ? { Origin: origen } : {}),
    },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });

  async function iniciar(usuario, clave) {
    const res = await pedir('/api/v1/sesiones', { metodo: 'POST', cuerpo: { usuario, clave }, origen: ORIGEN });
    assert.equal(res.status, 201);
    return res.headers.get('set-cookie').split(';')[0];
  }

  async function guardiaCompleta(cookie) {
    const guardia = await (await pedir('/api/v1/guardias', {
      metodo: 'POST', cookie, cuerpo: { nombre: `Guardia ${randomUUID().slice(0, 8)}` },
    })).json();
    const trabajadores = (await (await pedir('/api/v1/trabajadores', { cookie })).json()).data;
    await pedir(`/api/v1/guardias/${guardia.id}/integrantes`, {
      metodo: 'POST', cookie, cuerpo: { trabajadorIds: trabajadores.map(t => t.id) },
    });
    const dispositivo = (await (await pedir('/api/v1/dispositivos', { cookie })).json()).data[0];
    return { guardia, trabajadores, dispositivo };
  }

  const evento = (contexto, trabajador, tipo, extra = {}) => ({
    id: randomUUID(), guardiaId: contexto.guardia.id, trabajadorId: trabajador.id,
    dispositivoId: contexto.dispositivo.id, tipo, ocurridoEn: new Date().toISOString(), ...extra,
  });

  test('migrar dos veces no repite cambios y detecta una migración alterada', async () => {
    // Arrange
    const migraciones = await leerMigraciones();
    // Act
    const segunda = await migrar(migrador, migraciones, () => {});
    const alterada = migraciones.map(m => ({ ...m, sha256: 'f'.repeat(64) }));
    // Assert
    assert.ok(segunda.every(m => m.estado === 'ya_aplicada'));
    await assert.rejects(migrar(migrador, alterada, () => {}), /cambió después de aplicarse/);
  });

  test('la semilla es repetible y deja 13 trabajadores ficticios', async () => {
    // Arrange y Act
    const repetida = await sembrar(migrador);
    const { rows } = await migrador.query(
      'SELECT count(*)::int AS n, bool_and(ficticio) AS ficticios FROM laverde.catalogo_trabajadores');
    // Assert
    assert.deepEqual(repetida, { trabajadoresNuevos: 0, dispositivosNuevos: 0 });
    assert.deepEqual(rows[0], { n: 13, ficticios: true });
  });

  test('el rol de ejecución no puede modificar ni borrar la bitácora ni cambiar el esquema', async () => {
    // Arrange
    const sentencias = ['UPDATE bitacora SET tipo = tipo', 'DELETE FROM bitacora',
      'CREATE TABLE intruso (id int)', 'DROP TABLE bitacora', 'UPDATE usuarios SET rol = rol'];
    for (const sql of sentencias) {
      // Act y Assert
      await assert.rejects(app.query(sql), e => e.code === '42501', sql);
    }
  });

  test('inicio de sesión: cookie __Host- HttpOnly, Secure y SameSite=Strict sin token en el JSON', async () => {
    // Arrange y Act
    const res = await pedir('/api/v1/sesiones', {
      metodo: 'POST', cuerpo: { usuario: 'operador', clave: CLAVE_OPERADOR }, origen: ORIGEN,
    });
    const cookie = res.headers.get('set-cookie');
    const cuerpo = await res.text();
    // Assert
    assert.equal(res.status, 201);
    assert.match(cookie, /^__Host-lv_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=3600; HttpOnly; Secure; SameSite=Strict$/);
    assert.ok(!cuerpo.includes(cookie.split(';')[0].split('=')[1]));
    assert.deepEqual(JSON.parse(cuerpo).usuario, { usuario: 'operador', rol: 'operador_registro' });
  });

  test('credenciales incorrectas y usuario inexistente responden igual con 401', async () => {
    // Arrange y Act
    const mala = await pedir('/api/v1/sesiones', { metodo: 'POST', cuerpo: { usuario: 'lector', clave: 'x' } });
    const nadie = await pedir('/api/v1/sesiones', { metodo: 'POST', cuerpo: { usuario: 'nadie', clave: 'x' } });
    // Assert
    assert.equal(mala.status, 401);
    assert.equal(nadie.status, 401);
    assert.equal((await mala.json()).error.codigo, (await nadie.json()).error.codigo);
  });

  test('cinco intentos fallidos bloquean temporalmente la cuenta con 429 y Retry-After', async () => {
    // Arrange
    for (let i = 0; i < 5; i++) {
      await pedir('/api/v1/sesiones', { metodo: 'POST', cuerpo: { usuario: 'bloqueable', clave: 'mal' } });
    }
    // Act
    const res = await pedir('/api/v1/sesiones', {
      metodo: 'POST', cuerpo: { usuario: 'bloqueable', clave: 'clave-bloqueable-123' },
    });
    // Assert
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '300');
  });

  test('sesión actual: 401 sin cookie, 200 con cookie y 401 tras cerrar sesión', async () => {
    // Arrange
    const cookie = await iniciar('lector', CLAVE_LECTOR);
    // Act
    const sin = await pedir('/api/v1/sesiones/actual');
    const con = await pedir('/api/v1/sesiones/actual', { cookie });
    const cierre = await pedir('/api/v1/sesiones/actual', { metodo: 'DELETE', cookie, origen: ORIGEN });
    const despues = await pedir('/api/v1/sesiones/actual', { cookie });
    // Assert
    assert.equal(sin.status, 401);
    assert.equal(con.status, 200);
    assert.equal((await con.json()).usuario.rol, 'lector_tablero');
    assert.equal(cierre.status, 204);
    assert.match(cierre.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal(despues.status, 401);
  });

  test('el lector no puede abrir guardias ni registrar eventos', async () => {
    // Arrange
    const cookie = await iniciar('lector', CLAVE_LECTOR);
    // Act
    const guardia = await pedir('/api/v1/guardias', { metodo: 'POST', cookie, cuerpo: { nombre: 'x' } });
    const eventoRes = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: {} });
    // Assert
    assert.equal(guardia.status, 403);
    assert.equal(eventoRes.status, 403);
  });

  test('offset recorre los 13 trabajadores en páginas de 5 sin repetir ni omitir', async () => {
    // Arrange
    const cookie = await iniciar('lector', CLAVE_LECTOR);
    const paginas = [];
    // Act
    for (const offset of [0, 5, 10, 15]) {
      paginas.push(await (await pedir(`/api/v1/trabajadores?limit=5&offset=${offset}`, { cookie })).json());
    }
    const ids = paginas.flatMap(p => p.data.map(t => t.id));
    const nombres = paginas.flatMap(p => p.data.map(t => t.nombre));
    // Assert
    assert.deepEqual(paginas.map(p => p.pagination.returned), [5, 5, 3, 0]);
    assert.deepEqual(paginas.map(p => p.pagination.hasMore), [true, true, false, false]);
    assert.deepEqual(paginas.map(p => p.pagination.nextOffset), [5, 10, null, null]);
    assert.equal(new Set(ids).size, 13);
    assert.deepEqual(nombres, [...nombres].sort());
  });

  test('parámetros de paginación inválidos responden 400', async () => {
    // Arrange
    const cookie = await iniciar('lector', CLAVE_LECTOR);
    for (const consulta of ['limit=0', 'limit=51', 'offset=-1', 'limit=a', 'limit=1&limit=2']) {
      // Act
      const res = await pedir(`/api/v1/trabajadores?${consulta}`, { cookie });
      // Assert
      assert.equal(res.status, 400, consulta);
    }
  });

  test('flujo de guardia: integrantes, ingreso, salida y presencia', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    const [primero] = contexto.trabajadores;
    // Act
    const inicial = await (await pedir(`/api/v1/guardias/${contexto.guardia.id}/presencia`, { cookie })).json();
    const ingreso = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, primero, 'ingreso') });
    const dentro = await (await pedir(`/api/v1/guardias/${contexto.guardia.id}/presencia`, { cookie })).json();
    const salida = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, primero, 'salida') });
    const final = await (await pedir(`/api/v1/guardias/${contexto.guardia.id}/presencia`, { cookie })).json();
    // Assert
    assert.deepEqual([inicial.total, inicial.dentro], [13, 0]);
    assert.equal(ingreso.status, 201);
    assert.match(ingreso.headers.get('location'), /^\/api\/v1\/eventos\/[0-9a-f-]{36}$/);
    assert.equal(dentro.dentro, 1);
    assert.equal(salida.status, 201);
    assert.equal(final.dentro, 0);
  });

  test('transiciones inválidas y trabajador fuera de la lista responden 409', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    const otra = await (await pedir('/api/v1/guardias', { metodo: 'POST', cookie, cuerpo: { nombre: 'Vacía' } })).json();
    const [primero] = contexto.trabajadores;
    // Act
    const salidaSinIngreso = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, primero, 'salida') });
    await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, primero, 'ingreso') });
    const dobleIngreso = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, primero, 'ingreso') });
    const noIntegrante = await pedir('/api/v1/eventos', {
      metodo: 'POST', cookie, cuerpo: evento(contexto, primero, 'ingreso', { guardiaId: otra.id }),
    });
    // Assert
    assert.equal((await salidaSinIngreso.json()).error.codigo, 'TRANSICION_INVALIDA');
    assert.equal((await dobleIngreso.json()).error.codigo, 'TRANSICION_INVALIDA');
    assert.equal(noIntegrante.status, 409);
    assert.equal((await noIntegrante.json()).error.codigo, 'TRABAJADOR_NO_INTEGRANTE');
  });

  test('idempotencia: reenvío idéntico 200, mismo id con otro contenido 409', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    const original = evento(contexto, contexto.trabajadores[1], 'ingreso');
    // Act
    const primera = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: original });
    const reenvio = await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: original });
    const distinto = await pedir('/api/v1/eventos', {
      metodo: 'POST', cookie, cuerpo: { ...original, tipo: 'salida' },
    });
    // Assert
    assert.equal(primera.status, 201);
    assert.equal(reenvio.status, 200);
    assert.equal((await reenvio.json()).yaRegistrado, true);
    assert.equal(distinto.status, 409);
    assert.equal((await distinto.json()).error.codigo, 'EVENTO_CONFLICTIVO');
  });

  test('concurrencia: diez reenvíos simultáneos del mismo evento dejan una sola fila', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    const original = evento(contexto, contexto.trabajadores[2], 'ingreso');
    // Act
    const respuestas = await Promise.all(Array.from({ length: 10 },
      () => pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: original })));
    const { rows } = await migrador.query('SELECT count(*)::int AS n FROM laverde.bitacora WHERE id = $1', [original.id]);
    // Assert
    assert.deepEqual(respuestas.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    assert.equal(rows[0].n, 1);
  });

  test('concurrencia: cinco ingresos distintos simultáneos del mismo trabajador aceptan solo uno', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    const trabajador = contexto.trabajadores[3];
    // Act
    const respuestas = await Promise.all(Array.from({ length: 5 },
      () => pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, trabajador, 'ingreso') })));
    // Assert
    assert.deepEqual(respuestas.map(r => r.status).sort(), [201, 409, 409, 409, 409]);
  });

  test('bitácora paginada con offset en orden de recepción', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    for (const trabajador of contexto.trabajadores.slice(0, 7)) {
      await pedir('/api/v1/eventos', { metodo: 'POST', cookie, cuerpo: evento(contexto, trabajador, 'ingreso') });
    }
    const ruta = `/api/v1/bitacora?guardiaId=${contexto.guardia.id}&limit=3`;
    // Act
    const paginas = [];
    for (const offset of [0, 3, 6]) paginas.push(await (await pedir(`${ruta}&offset=${offset}`, { cookie })).json());
    const recibidos = paginas.flatMap(p => p.data.map(e => e.recibidoEn));
    // Assert
    assert.deepEqual(paginas.map(p => p.pagination.returned), [3, 3, 1]);
    assert.deepEqual(recibidos, [...recibidos].sort());
    assert.equal(new Set(paginas.flatMap(p => p.data.map(e => e.id))).size, 7);
  });

  test('integrantes: duplicados en la solicitud 400, trabajador inexistente 400, repetir es idempotente', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    const contexto = await guardiaCompleta(cookie);
    const ruta = `/api/v1/guardias/${contexto.guardia.id}/integrantes`;
    const id = contexto.trabajadores[0].id;
    // Act
    const duplicados = await pedir(ruta, { metodo: 'POST', cookie, cuerpo: { trabajadorIds: [id, id] } });
    const inexistente = await pedir(ruta, { metodo: 'POST', cookie, cuerpo: { trabajadorIds: [randomUUID()] } });
    const repetido = await pedir(ruta, { metodo: 'POST', cookie, cuerpo: { trabajadorIds: [id] } });
    // Assert
    assert.equal(duplicados.status, 400);
    assert.equal(inexistente.status, 400);
    assert.deepEqual(await repetido.json(), { agregados: 0, yaIncluidos: 1 });
  });

  test('campos no admitidos y recursos inexistentes', async () => {
    // Arrange
    const cookie = await iniciar('operador', CLAVE_OPERADOR);
    // Act
    const extra = await pedir('/api/v1/guardias', { metodo: 'POST', cookie, cuerpo: { nombre: 'x', estado: 'cerrada' } });
    const guardia = await pedir(`/api/v1/guardias/${randomUUID()}`, { cookie });
    const eventoRes = await pedir(`/api/v1/eventos/${randomUUID()}`, { cookie });
    // Assert
    assert.equal(extra.status, 400);
    assert.equal(guardia.status, 404);
    assert.equal(eventoRes.status, 404);
  });

  test('readyz responde 200 con la BD real disponible', async () => {
    // Arrange y Act
    const res = await pedir('/readyz');
    // Assert
    assert.equal(res.status, 200);
  });
});
