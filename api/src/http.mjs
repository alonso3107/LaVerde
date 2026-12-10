export const LIMITE_CUERPO_BYTES = 16 * 1024;

export class ErrorHttp extends Error {
  constructor(status, codigo, mensaje, extra = {}) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.extra = extra;
  }
}

export function enviar(req, res, status, cuerpo, cabeceras = {}) {
  const data = cuerpo === undefined ? '' : JSON.stringify(cuerpo);
  res.writeHead(status, {
    ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-Id': req.idSolicitud,
    ...cabeceras,
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

export function enviarError(req, res, error) {
  const cabeceras = error.extra?.cabeceras ?? {};
  enviar(req, res, error.status, {
    error: { codigo: error.codigo, mensaje: error.message, idSolicitud: req.idSolicitud },
  }, cabeceras);
}

export async function leerJson(req) {
  const tipo = req.headers['content-type'] ?? '';
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(tipo.trim())) {
    throw new ErrorHttp(415, 'TIPO_NO_ADMITIDO', 'El cuerpo debe enviarse como application/json.');
  }
  const declarado = Number(req.headers['content-length']);
  if (Number.isFinite(declarado) && declarado > LIMITE_CUERPO_BYTES) {
    throw new ErrorHttp(413, 'CUERPO_EXCESIVO', 'El cuerpo supera el límite permitido.');
  }
  const partes = [];
  let total = 0;
  for await (const parte of req) {
    total += parte.length;
    if (total > LIMITE_CUERPO_BYTES) {
      throw new ErrorHttp(413, 'CUERPO_EXCESIVO', 'El cuerpo supera el límite permitido.');
    }
    partes.push(parte);
  }
  try {
    const valor = JSON.parse(Buffer.concat(partes).toString('utf8'));
    if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) throw new Error();
    return valor;
  } catch {
    throw new ErrorHttp(400, 'JSON_INVALIDO', 'El cuerpo no es un objeto JSON válido.');
  }
}
