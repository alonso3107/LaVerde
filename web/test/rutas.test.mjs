import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolverRuta } from '../src/js/rutas.mjs';

const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

test('rutas: cada pantalla se resuelve con su identificador', () => {
  // Arrange
  const casos = [
    ['', { nombre: 'inicio', id: null }],
    ['#/', { nombre: 'inicio', id: null }],
    ['#/guardias', { nombre: 'guardias', id: null }],
    ['#/guardias/nueva', { nombre: 'nueva', id: null }],
    [`#/guardias/${ID}`, { nombre: 'guardia', id: ID }],
    [`#/guardias/${ID}/integrantes`, { nombre: 'integrantes', id: ID }],
    [`#/guardias/${ID}/bitacora`, { nombre: 'bitacora', id: ID }],
  ];
  for (const [hash, esperado] of casos) {
    // Act
    const ruta = resolverRuta(hash);
    // Assert
    assert.deepEqual(ruta, esperado, hash);
  }
});

test('rutas: direcciones desconocidas o con id mal formado no se resuelven', () => {
  // Arrange
  const invalidas = ['#/otra', '#/guardias/123', `#/guardias/${ID}/borrar`, '#acceso'];
  for (const hash of invalidas) {
    // Act
    const ruta = resolverRuta(hash);
    // Assert
    assert.equal(ruta.nombre, 'no-encontrada', hash);
  }
});
