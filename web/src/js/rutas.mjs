const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

export const RUTAS = [
  ['inicio', /^#?\/?$/],
  ['guardias', /^#\/guardias$/],
  ['observaciones', new RegExp(`^#/guardias/${UUID}/observaciones$`)],
  ['camara', /^#\/camara$/],
  ['nueva', /^#\/guardias\/nueva$/],
  ['guardia', new RegExp(`^#/guardias/${UUID}$`)],
  ['integrantes', new RegExp(`^#/guardias/${UUID}/integrantes$`)],
  ['bitacora', new RegExp(`^#/guardias/${UUID}/bitacora$`)],
];

export function resolverRuta(hash) {
  for (const [nombre, patron] of RUTAS) {
    const coincidencia = patron.exec(hash);
    if (coincidencia) return { nombre, id: coincidencia[1] ?? null };
  }
  return { nombre: 'no-encontrada', id: null };
}
