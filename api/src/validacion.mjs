import { ErrorHttp } from './http.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FECHA_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

export function campos(cuerpo, permitidos) {
  const sobrantes = Object.keys(cuerpo).filter(clave => !permitidos.includes(clave));
  if (sobrantes.length) {
    throw new ErrorHttp(400, 'CAMPO_NO_ADMITIDO', `Campos no admitidos: ${sobrantes.join(', ')}.`);
  }
}

export function uuid(valor, nombre) {
  if (typeof valor !== 'string' || !UUID.test(valor.toLowerCase())) {
    throw new ErrorHttp(400, 'UUID_INVALIDO', `${nombre} debe ser un UUID.`);
  }
  return valor.toLowerCase();
}

export function texto(valor, nombre, maximo) {
  if (typeof valor !== 'string' || valor.trim().length === 0 || valor.length > maximo) {
    throw new ErrorHttp(400, 'TEXTO_INVALIDO', `${nombre} debe tener entre 1 y ${maximo} caracteres.`);
  }
  return valor.trim();
}

export function opcion(valor, nombre, opciones) {
  if (!opciones.includes(valor)) {
    throw new ErrorHttp(400, 'VALOR_NO_ADMITIDO', `${nombre} debe ser uno de: ${opciones.join(', ')}.`);
  }
  return valor;
}

// Política del laboratorio: la hora del dispositivo se conserva, pero no se aceptan valores
// con más de 5 minutos en el futuro ni de más de 7 días atrás respecto del servidor.
export function fechaDispositivo(valor, nombre, ahora = Date.now()) {
  const ms = typeof valor === 'string' && FECHA_ISO.test(valor) ? Date.parse(valor) : NaN;
  if (Number.isNaN(ms)) {
    throw new ErrorHttp(400, 'FECHA_INVALIDA', `${nombre} debe ser una fecha ISO 8601 con zona horaria.`);
  }
  if (ms > ahora + 5 * 60_000 || ms < ahora - 7 * 24 * 3_600_000) {
    throw new ErrorHttp(400, 'FECHA_FUERA_DE_RANGO',
      `${nombre} no puede estar más de 5 minutos en el futuro ni más de 7 días en el pasado.`);
  }
  return new Date(ms).toISOString();
}
