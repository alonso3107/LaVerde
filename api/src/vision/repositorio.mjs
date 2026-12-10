import { randomUUID } from 'node:crypto';
import { cifrarPlantilla, descifrarPlantilla } from './plantillas.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;
export class ErrorPersistenciaFacial extends Error {
  constructor(codigo, status = 409) { super(codigo); this.codigo = codigo; this.status = status; }
}
const invalido = () => { throw new ErrorPersistenciaFacial('DATOS_FACIALES_INVALIDOS', 400); };
const uuidValido = x => typeof x === 'string' && UUID.test(x);
const texto = (v, max) => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
const perfilPublico = p => ({ id: p.id, codigo: p.codigo, nombreDemostracion: p.nombre_demostracion,
  activo: p.activo, trabajadorId: p.trabajador_id });
function sobre(f) {
  return { v: 1, alg: f.algoritmo, keyId: f.key_id, nonce: f.nonce.toString('base64'),
    tag: f.etiqueta.toString('base64'), cifrado: f.cifrado.toString('base64') };
}

export function crearRepositorioFacial(pool, { clave, keyId }) {
  if (!Buffer.isBuffer(clave) || clave.length !== 32 || typeof keyId !== 'string' || !VERSION.test(keyId)) invalido();
  const secreto = Buffer.from(clave);
  let cerrado = false;
  function abierto() { if (cerrado) throw new ErrorPersistenciaFacial('REPOSITORIO_FACIAL_CERRADO',503); }
  async function transaccion(trabajo) {
    let cliente;
    try {
      cliente = await pool.connect(); await cliente.query('BEGIN');
      const r = await trabajo(cliente); await cliente.query('COMMIT'); return r;
    } catch (error) {
      if (cliente) { try { await cliente.query('ROLLBACK'); } catch {} }
      if (error instanceof ErrorPersistenciaFacial) throw error;
      if (['23505', '23503', '23514', '23502', '22001'].includes(error.code))
        throw new ErrorPersistenciaFacial('RESTRICCION_FACIAL');
      // Nunca propagar mensajes PG que pueden incluir nombres o valores de una fila.
      throw new ErrorPersistenciaFacial('PERSISTENCIA_FACIAL_NO_DISPONIBLE', 503);
    } finally { cliente?.release(); }
  }
  async function auditar(c, perfilId, accion, version, autorId, motivo) {
    await c.query(`INSERT INTO laverde.facial_perfil_cambios
      (id,perfil_id,accion,version_galeria,autor_id,motivo) VALUES ($1,$2,$3,$4,$5,$6)`,
      [randomUUID(),perfilId,accion,version,autorId,motivo]);
  }
  return Object.freeze({
    async crearPerfil({ id = randomUUID(), codigo, nombreDemostracion, conservacionHasta, autorId }) {
      abierto();
      if (!uuidValido(id) || !/^V0[1-3]$/.test(codigo) || !texto(nombreDemostracion, 60) || !uuidValido(autorId) ||
          typeof conservacionHasta !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(conservacionHasta) ||
          !Number.isFinite(Date.parse(conservacionHasta)) || new Date(conservacionHasta).toISOString().slice(0,10) !== conservacionHasta) invalido();
      return transaccion(async c => {
        const { rows } = await c.query(`INSERT INTO laverde.facial_perfiles
          (id,codigo,nombre_demostracion,conservacion_hasta,creado_por) VALUES ($1,$2,$3,$4,$5)
          RETURNING id,codigo,nombre_demostracion,activo,trabajador_id`, [id,codigo,nombreDemostracion,conservacionHasta,autorId]);
        await auditar(c,id,'crear',null,autorId,'Perfil de demostración creado, pendiente de calibración');
        return perfilPublico(rows[0]);
      });
    },
    async guardarPlantillaCandidata({ perfilId, versionGaleria, modeloSha256, vector, autorId }) {
      abierto();
      if (!uuidValido(perfilId) || !uuidValido(autorId) || typeof versionGaleria !== 'string' || !VERSION.test(versionGaleria) ||
          typeof modeloSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(modeloSha256)) invalido();
      const contexto = { perfilId, versionGaleria, modeloSha256 };
      let cifrada;
      try { cifrada = cifrarPlantilla(vector, contexto, secreto, keyId); }
      catch { invalido(); }
      return transaccion(async c => {
        const { rows: perfiles } = await c.query(`SELECT id, activo,
          conservacion_hasta >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Lima')::date AS vigente
          FROM laverde.facial_perfiles WHERE id=$1 FOR UPDATE`, [perfilId]);
        if (!perfiles.length) throw new ErrorPersistenciaFacial('PERFIL_NO_ENCONTRADO',404);
        if (!perfiles[0].vigente) throw new ErrorPersistenciaFacial('CONSERVACION_VENCIDA');
        const { rows: existentes } = await c.query(`SELECT modelo_sha256,algoritmo,key_id,nonce,etiqueta,cifrado
          FROM laverde.facial_plantillas WHERE perfil_id=$1 AND version_galeria=$2`, [perfilId,versionGaleria]);
        if (existentes.length) {
          const f = existentes[0];
          if (f.modelo_sha256 !== modeloSha256 || f.key_id !== keyId) throw new ErrorPersistenciaFacial('VERSION_PLANTILLA_CONFLICTIVA');
          let anterior;
          try { anterior = descifrarPlantilla(sobre(f),contexto,secreto); }
          catch { throw new ErrorPersistenciaFacial('PLANTILLA_NO_AUTENTICADA'); }
          const igual = anterior.every((x,i) => x === Math.fround(vector[i])); anterior.fill(0);
          if (!igual) throw new ErrorPersistenciaFacial('VERSION_PLANTILLA_CONFLICTIVA');
          return { perfilId, versionGaleria, estado:'ya_guardada', activada:false };
        }
        await c.query(`INSERT INTO laverde.facial_plantillas
          (perfil_id,version_galeria,modelo_sha256,algoritmo,key_id,nonce,etiqueta,cifrado,dimension,creado_por)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,128,$9)`, [perfilId,versionGaleria,modeloSha256,
          cifrada.alg,keyId,Buffer.from(cifrada.nonce,'base64'),Buffer.from(cifrada.tag,'base64'),Buffer.from(cifrada.cifrado,'base64'),autorId]);
        await auditar(c,perfilId,'guardar_plantilla',versionGaleria,autorId,'Plantilla candidata cifrada; sin activación automática');
        return { perfilId, versionGaleria, estado:'guardada', activada:false };
      });
    },
    async leerCandidataParaEnrolamiento({ perfilId, versionGaleria }) {
      abierto();
      // Exclusivo de herramientas internas de enrolamiento. No es una respuesta HTTP.
      if (!uuidValido(perfilId) || typeof versionGaleria !== 'string' || !VERSION.test(versionGaleria)) invalido();
      return transaccion(async c => {
        const { rows } = await c.query(`SELECT p.modelo_sha256,p.algoritmo,p.key_id,p.nonce,p.etiqueta,p.cifrado
          FROM laverde.facial_plantillas p JOIN laverde.facial_perfiles f ON f.id=p.perfil_id
          WHERE p.perfil_id=$1 AND p.version_galeria=$2
          AND f.conservacion_hasta >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Lima')::date`, [perfilId,versionGaleria]);
        if (!rows.length) throw new ErrorPersistenciaFacial('PLANTILLA_NO_ENCONTRADA',404);
        const f=rows[0];
        if (f.key_id !== keyId) throw new ErrorPersistenciaFacial('CLAVE_PLANTILLA_NO_DISPONIBLE');
        try { return { perfilId,versionGaleria,modeloSha256:f.modelo_sha256,
          vector:descifrarPlantilla(sobre(f),{perfilId,versionGaleria,modeloSha256:f.modelo_sha256},secreto) }; }
        catch { throw new ErrorPersistenciaFacial('PLANTILLA_NO_AUTENTICADA'); }
      });
    },
    async activarPerfil({ perfilId, trabajadorId, versionGaleria, autorId, motivo = 'Activación controlada de laboratorio' }) {
      abierto();
      if (!uuidValido(perfilId) || !uuidValido(trabajadorId) || !uuidValido(autorId) ||
          typeof versionGaleria !== 'string' || !VERSION.test(versionGaleria) || !texto(motivo, 240)) invalido();
      return transaccion(async c => {
        const { rows: perfiles } = await c.query(`SELECT id, codigo, nombre_demostracion, trabajador_id, activo, version_activa,
          conservacion_hasta >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Lima')::date AS vigente
          FROM laverde.facial_perfiles WHERE id=$1 FOR UPDATE`, [perfilId]);
        if (!perfiles.length) throw new ErrorPersistenciaFacial('PERFIL_NO_ENCONTRADO', 404);
        const p = perfiles[0];
        if (!p.vigente) throw new ErrorPersistenciaFacial('CONSERVACION_VENCIDA');
        const { rowCount: existePlantilla } = await c.query(
          'SELECT 1 FROM laverde.facial_plantillas WHERE perfil_id=$1 AND version_galeria=$2', [perfilId, versionGaleria]);
        if (!existePlantilla) throw new ErrorPersistenciaFacial('PLANTILLA_NO_ENCONTRADA', 404);
        const { rowCount: trabajadorValido } = await c.query(
          'SELECT 1 FROM laverde.catalogo_trabajadores WHERE id=$1 AND activo', [trabajadorId]);
        if (!trabajadorValido) throw new ErrorPersistenciaFacial('TRABAJADOR_INVALIDO', 400);
        const { rows: [actualizado] } = await c.query(`UPDATE laverde.facial_perfiles
          SET trabajador_id=$2, version_activa=$3, activo=true, activado_en=COALESCE(activado_en, now()), desactivado_en=NULL
          WHERE id=$1 RETURNING id, codigo, nombre_demostracion, activo, trabajador_id, version_activa`,
          [perfilId, trabajadorId, versionGaleria]);
        if (p.trabajador_id !== trabajadorId) await auditar(c, perfilId, 'vincular', versionGaleria, autorId, motivo);
        if (!p.activo || p.version_activa !== versionGaleria) await auditar(c, perfilId, 'activar', versionGaleria, autorId, motivo);
        return { ...perfilPublico(actualizado), versionActiva: actualizado.version_activa };
      });
    },
    async desactivarPerfil({ perfilId, autorId, motivo = 'Desactivación controlada de perfil' }) {
      abierto();
      if (!uuidValido(perfilId) || !uuidValido(autorId) || !texto(motivo, 240)) invalido();
      return transaccion(async c => {
        const { rows: perfiles } = await c.query(
          'SELECT id, activo, version_activa FROM laverde.facial_perfiles WHERE id=$1 FOR UPDATE', [perfilId]);
        if (!perfiles.length) throw new ErrorPersistenciaFacial('PERFIL_NO_ENCONTRADO', 404);
        const { rows: [actualizado] } = await c.query(`UPDATE laverde.facial_perfiles
          SET activo=false, desactivado_en=now() WHERE id=$1
          RETURNING id, codigo, nombre_demostracion, activo, trabajador_id, version_activa`, [perfilId]);
        if (perfiles[0].activo) await auditar(c, perfilId, 'desactivar', perfiles[0].version_activa, autorId, motivo);
        return { ...perfilPublico(actualizado), versionActiva: actualizado.version_activa };
      });
    },
    async cargarGaleriaActiva(modeloSha256) {
      abierto();
      if (typeof modeloSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(modeloSha256)) invalido();
      return transaccion(async c => {
        const { rows } = await c.query(`SELECT p.id AS perfil_id, p.version_activa,
          t.modelo_sha256, t.algoritmo, t.key_id, t.nonce, t.etiqueta, t.cifrado
          FROM laverde.facial_perfiles p
          JOIN laverde.facial_plantillas t ON t.perfil_id=p.id AND t.version_galeria=p.version_activa
          WHERE p.activo AND p.trabajador_id IS NOT NULL AND p.version_activa IS NOT NULL
            AND p.conservacion_hasta >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Lima')::date
            AND t.modelo_sha256=$1
          ORDER BY p.codigo, p.id`, [modeloSha256]);
        if (!rows.length) return null;
        if (rows.length > 3) throw new ErrorPersistenciaFacial('GALERIA_EXCEDE_LIMITE');
        const versiones = new Set(rows.map(r => r.version_activa));
        if (versiones.size !== 1) throw new ErrorPersistenciaFacial('GALERIA_VERSIONES_INCONSISTENTES');
        const version = rows[0].version_activa;
        const referencias = {};
        for (const f of rows) {
          if (f.key_id !== keyId) throw new ErrorPersistenciaFacial('CLAVE_PLANTILLA_NO_DISPONIBLE');
          try {
            referencias[f.perfil_id] = descifrarPlantilla(
              sobre(f), { perfilId: f.perfil_id, versionGaleria: version, modeloSha256: f.modelo_sha256 }, secreto);
          } catch {
            for (const v of Object.values(referencias)) v.fill(0);
            throw new ErrorPersistenciaFacial('PLANTILLA_NO_AUTENTICADA');
          }
        }
        return { version, referencias };
      });
    },
    cerrar() { cerrado=true; secreto.fill(0); },
  });
}
