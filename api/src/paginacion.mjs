import { ErrorHttp } from './http.mjs';

export const LIMITE_MAXIMO = 50;
export const OFFSET_MAXIMO = 1_000_000;
const ENTERO = /^(0|[1-9][0-9]*)$/;

function entero(parametros, nombre, porDefecto, minimo, maximo) {
  const valores = parametros.getAll(nombre);
  if (valores.length === 0) return porDefecto;
  if (valores.length > 1) {
    throw new ErrorHttp(400, 'PARAMETRO_DUPLICADO', `El parámetro ${nombre} aparece más de una vez.`);
  }
  const texto = valores[0];
  if (!ENTERO.test(texto) || Number(texto) < minimo || Number(texto) > maximo) {
    throw new ErrorHttp(400, 'PARAMETRO_INVALIDO',
      `${nombre} debe ser un entero entre ${minimo} y ${maximo}.`);
  }
  return Number(texto);
}

export function leerPaginacion(parametros) {
  return {
    limit: entero(parametros, 'limit', LIMITE_MAXIMO, 1, LIMITE_MAXIMO),
    offset: entero(parametros, 'offset', 0, 0, OFFSET_MAXIMO),
  };
}

// La consulta pide limit + 1 filas: la sobrante indica si existe otra página sin contar el total.
export function pagina(filas, { limit, offset }) {
  const data = filas.slice(0, limit);
  const hasMore = filas.length > limit;
  return {
    data,
    pagination: {
      limit, offset, returned: data.length, hasMore, nextOffset: hasMore ? offset + limit : null,
    },
  };
}
