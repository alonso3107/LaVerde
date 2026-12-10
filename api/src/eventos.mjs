import { createHash } from 'node:crypto';
import { ErrorHttp } from './http.mjs';

export const eventoJson = e => ({
  id: e.id, guardiaId: e.guardia_id, trabajadorId: e.trabajador_id, dispositivoId: e.dispositivo_id,
  tipo: e.tipo, ocurridoEn: e.ocurrido_en, recibidoEn: e.recibido_en,
});

const huellaEvento = e => createHash('sha256')
  .update(JSON.stringify([e.guardiaId, e.trabajadorId, e.dispositivoId, e.tipo, e.ocurridoEn]))
  .digest();

async function eventoExistente(cliente, evento) {
  const { rows: [previo] } = await cliente.query('SELECT * FROM bitacora WHERE id = $1', [evento.id]);
  if (!previo) return null;
  if (!previo.huella.equals(huellaEvento(evento))) {
    throw new ErrorHttp(409, 'EVENTO_CONFLICTIVO',
      'Ya existe un evento con ese identificador y contenido distinto.');
  }
  return previo;
}

// Se usa dentro de la transacción del llamante, tanto manual como facial.
export async function registrarEventoEnTransaccion(cliente, evento, autorId) {
    const previo = await eventoExistente(cliente, evento);
    if (previo) return { status: 200, fila: previo, yaRegistrado: true };
    const { rows: [guardia] } = await cliente.query(
      'SELECT estado FROM guardias WHERE id = $1 FOR SHARE', [evento.guardiaId]);
    if (!guardia) throw new ErrorHttp(404, 'GUARDIA_NO_ENCONTRADA', 'La guardia no existe.');
    if (guardia.estado !== 'abierta') {
      throw new ErrorHttp(409, 'GUARDIA_CERRADA', 'La guardia está cerrada.');
    }
    // El bloqueo de la fila de presencia serializa los eventos del mismo trabajador en la guardia.
    const { rows: [presencia] } = await cliente.query(
      `SELECT estado FROM presencia WHERE guardia_id = $1 AND trabajador_id = $2 FOR UPDATE`,
      [evento.guardiaId, evento.trabajadorId]);
    if (!presencia) {
      throw new ErrorHttp(409, 'TRABAJADOR_NO_INTEGRANTE',
        'El trabajador no figura en la lista de esta guardia.');
    }
    const repetido = await eventoExistente(cliente, evento);
    if (repetido) return { status: 200, fila: repetido, yaRegistrado: true };
    const { rows: [dispositivo] } = await cliente.query(
      'SELECT 1 FROM catalogo_dispositivos WHERE id = $1 AND activo', [evento.dispositivoId]);
    if (!dispositivo) {
      throw new ErrorHttp(400, 'DISPOSITIVO_INVALIDO', 'El dispositivo no existe o no está activo.');
    }
    const esperado = evento.tipo === 'ingreso' ? 'fuera' : 'dentro';
    if (presencia.estado !== esperado) {
      throw new ErrorHttp(409, 'TRANSICION_INVALIDA', evento.tipo === 'ingreso'
        ? 'El trabajador ya figura dentro.' : 'El trabajador no figura dentro.');
    }
    const { rows: [fila] } = await cliente.query(
      `INSERT INTO bitacora
         (id, guardia_id, trabajador_id, dispositivo_id, tipo, ocurrido_en, registrado_por, huella)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [evento.id, evento.guardiaId, evento.trabajadorId, evento.dispositivoId, evento.tipo,
        evento.ocurridoEn, autorId, huellaEvento(evento)]);
    await cliente.query(
      `UPDATE presencia SET estado = $3, ultimo_evento_id = $4, actualizado_en = now()
        WHERE guardia_id = $1 AND trabajador_id = $2`,
      [evento.guardiaId, evento.trabajadorId, evento.tipo === 'ingreso' ? 'dentro' : 'fuera', fila.id]);
    return { status: 201, fila, yaRegistrado: false };
}
