import { createHash, randomUUID } from 'node:crypto';
import { ErrorHttp, enviar, leerJson } from '../http.mjs';
import { exigirMismoOrigen, exigirSesion } from '../sesion.mjs';
import { campos, uuid, opcion, fechaDispositivo } from '../validacion.mjs';
import { leerPaginacion, pagina } from '../paginacion.mjs';
import { registrarEventoEnTransaccion } from '../eventos.mjs';
import { aislarCaptura, ErrorVision } from './cliente.mjs';

const OPERADOR = ['operador_registro'];
const LECTORES = [...OPERADOR, 'lector_tablero'];
const error = (status, codigo, mensaje) => new ErrorHttp(status, codigo, mensaje);
const disponible = f => { if (!f) throw error(503, 'VISION_NO_CONFIGURADA', 'El analizador todavía no está conectado.'); return f; };
const contexto = c => aislarCaptura({ propietarioId:c.propietario_id, guardiaId:c.guardia_id,
  dispositivoId:c.dispositivo_id, capturaId:c.id, fuente:c.fuente });
const capturaJson = c => ({ id:c.id, guardiaId:c.guardia_id, dispositivoId:c.dispositivo_id,
  fuente:c.fuente, estado:c.estado, versionModelos:c.modelo_sha256,
  versionGaleria:c.version_galeria, versionCalibracion:c.version_calibracion });
const observacionJson = o => ({ id:o.id, capturaId:o.captura_id, secuencia:o.secuencia,
  estado:o.estado, motivo:o.motivo, resultadoRegistro:o.resultado_registro, motivoRegistro:o.motivo_registro,
  tipoCruce:o.tipo_cruce, ocurridoEn:o.ocurrido_en, recibidaEn:o.recibida_en,
  nombrePropuesto:o.nombre_demostracion ?? null, eventoId:o.evento_id ?? null,
  registroConfirmado:o.resultado_registro === 'confirmado', pruebaDeVida:'no_implementada' });
const SELECT_OBS = `SELECT o.*, p.nombre_demostracion, d.evento_id
  FROM laverde.facial_observaciones o LEFT JOIN laverde.facial_perfiles p ON p.id=o.perfil_id
  LEFT JOIN laverde.facial_decisiones d ON d.observacion_id=o.id AND d.sustituye_a IS NULL`;

async function transaccion(db, trabajo) {
  const c = await db.connect();
  try { await c.query('BEGIN'); const r=await trabajo(c); await c.query('COMMIT'); return r; }
  catch(e) { await c.query('ROLLBACK').catch(()=>{}); throw e; }
  finally { c.release(); }
}

async function leerJpeg(req) {
  if (req.headers['content-type']?.trim().toLowerCase() !== 'image/jpeg' || req.headers['content-encoding'])
    throw error(415,'TIPO_NO_ADMITIDO','Envíe una imagen JPEG sin compresión de transporte.');
  const longitud=req.headers['content-length'];
  if (longitud !== undefined && !/^\d+$/.test(longitud)) throw error(400,'LONGITUD_INVALIDA','Longitud inválida.');
  if (Number(longitud)>524288) throw error(413,'CUERPO_EXCESIVO','La imagen supera 512 KiB.');
  const partes=[]; let total=0;
  for await (const parte of req) {
    total+=parte.length;
    if (total>524288) throw error(413,'CUERPO_EXCESIVO','La imagen supera 512 KiB.');
    partes.push(parte);
  }
  const jpeg=Buffer.concat(partes);
  if (jpeg.length<3 || !jpeg.subarray(0,3).equals(Buffer.from([255,216,255])))
    throw error(400,'JPEG_INVALIDO','No se recibió una imagen JPEG válida.');
  return jpeg;
}

export function crearFlujoFacial(db, vision, { sincronizar = null } = {}) {
  return Object.freeze({
    async abrir(propietarioId, {guardiaId,dispositivoId,fuente}) {
      let estado=await vision.estado();
      if(estado.versionGaleria===null && sincronizar) {
        await sincronizar().catch(()=>{});
        estado=await vision.estado();
      }
      return transaccion(db,async c=>{
        // Serializar aperturas del mismo usuario para que el límite no admita carreras.
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[propietarioId]);
        const g=(await c.query('SELECT estado FROM laverde.guardias WHERE id=$1 FOR SHARE',[guardiaId])).rows[0];
        if(!g) throw error(404,'GUARDIA_NO_ENCONTRADA','La guardia no existe.');
        if(g.estado!=='abierta') throw error(409,'GUARDIA_CERRADA','La guardia está cerrada.');
        if(!(await c.query('SELECT 1 FROM laverde.catalogo_dispositivos WHERE id=$1 AND activo',[dispositivoId])).rowCount)
          throw error(400,'DISPOSITIVO_INVALIDO','Seleccione un dispositivo activo.');
        const n=(await c.query(`SELECT count(*)::int n FROM laverde.facial_capturas
          WHERE propietario_id=$1 AND estado='abierta' AND creada_en>now()-interval '30 minutes'`,[propietarioId])).rows[0].n;
        if(n>=2) throw error(429,'LIMITE_CAPTURAS','Detenga una captura anterior antes de iniciar otra.');
        const r=await c.query(`INSERT INTO laverde.facial_capturas
          (id,propietario_id,guardia_id,dispositivo_id,fuente,modelo_sha256,version_galeria,version_calibracion)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[randomUUID(),propietarioId,guardiaId,dispositivoId,fuente,
          estado.versionModelos,estado.versionGaleria,estado.versionCalibracion]);
        return {...capturaJson(r.rows[0]),aceptacionFacial:estado.aceptacionFacial,
          registroAutomatico:estado.aceptacionFacial && fuente==='vivo',pruebaDeVida:'no_implementada'};
      });
    },
    async detener(id, propietarioId) {
      const cap=await transaccion(db,async c=>{
        const cap=(await c.query('SELECT * FROM laverde.facial_capturas WHERE id=$1 FOR UPDATE',[id])).rows[0];
        if(!cap || cap.propietario_id!==propietarioId) throw error(404,'CAPTURA_NO_ENCONTRADA','La captura no existe para esta cuenta.');
        if(cap.estado==='abierta') await c.query("UPDATE laverde.facial_capturas SET estado='detenida',detenida_en=now() WHERE id=$1",[id]);
        return cap;
      });
      await vision.detenerCaptura(contexto(cap)).catch(()=>{}); // DB cerrada incluso si Python está caído.
    },
    async guardar(id, propietarioId, f) {
      const huella=createHash('sha256').update(f.jpeg).digest();
      try {
        const resultado=await transaccion(db,async c=>{
          const cap=(await c.query(`SELECT *,creada_en>now()-interval '30 minutes' AS vigente
            FROM laverde.facial_capturas WHERE id=$1 FOR UPDATE`,[id])).rows[0];
          if(!cap || cap.propietario_id!==propietarioId) throw error(404,'CAPTURA_NO_ENCONTRADA','La captura no existe para esta cuenta.');
          const previo=(await c.query(`${SELECT_OBS} WHERE o.id=$1 OR (o.captura_id=$2 AND o.secuencia=$3)`,[f.id,id,f.secuencia])).rows;
          if(previo.length) {
            const o=previo[0];
            if(previo.length!==1 || o.id!==f.id || o.captura_id!==id || o.secuencia!==f.secuencia ||
              !o.huella_jpeg.equals(huella) || o.ocurrido_en.toISOString()!==f.ocurridoEn || o.tiempo_fuente_ms!==f.tiempoFuenteMs)
              throw error(409,'OBSERVACION_CONFLICTIVA','El identificador o la secuencia ya contienen otros datos.');
            return {status:200,body:{...observacionJson(o),yaProcesada:true}};
          }
          if(cap.estado!=='abierta' || !cap.vigente) throw error(409,'CAPTURA_DETENIDA','Inicie una captura nueva.');
          if(f.secuencia!==cap.ultima_secuencia+1) throw error(409,'SECUENCIA_INVALIDA','La captura perdió continuidad. Inicie otra.');
          if((cap.fuente==='video_prueba') !== (f.tiempoFuenteMs!==null)) throw error(400,'TIEMPO_FUENTE_INVALIDO','La fuente y su posición de video no coinciden.');
          let r;
          try { r=await vision.analizar({capturaId:contexto(cap),secuencia:f.secuencia,jpeg:f.jpeg}); }
          catch(e) {
            if(!(e instanceof ErrorVision)) throw e;
            // No unir una nueva trayectoria a una captura cuyo estado pudo perderse.
            await c.query("UPDATE laverde.facial_capturas SET estado='detenida',detenida_en=now() WHERE id=$1",[id]);
            return {fallo:error(e.status,e.codigo,'El análisis se interrumpió. Inicie una captura nueva.')};
          }
          if(r.versionModelos!==cap.modelo_sha256 || r.versionGaleria!==cap.version_galeria || r.versionCalibracion!==cap.version_calibracion) {
            await c.query("UPDATE laverde.facial_capturas SET estado='detenida',detenida_en=now() WHERE id=$1",[id]);
            return {fallo:error(409,'VERSION_VISION_CAMBIO','La configuración cambió. Inicie una captura nueva.')};
          }
          if(r.analisis.identidad && !(await c.query('SELECT 1 FROM laverde.facial_perfiles WHERE id=$1',[r.analisis.identidad])).rowCount) {
            await c.query("UPDATE laverde.facial_capturas SET estado='detenida',detenida_en=now() WHERE id=$1",[id]);
            return {fallo:error(409,'PERFIL_VISION_DESCONOCIDO','La galería no coincide con los perfiles disponibles. Reinicie su preparación.')};
          }
          let resultadoRegistro='sin_movimiento',motivoRegistro='sin_cruce',evento=null;
          if(r.cruce) {
            resultadoRegistro='revision';motivoRegistro='perfil_no_habilitado';
            const perfil=(await c.query(`SELECT p.*, t.modelo_sha256,
              p.conservacion_hasta >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Lima')::date AS vigente
              FROM laverde.facial_perfiles p LEFT JOIN laverde.facial_plantillas t
              ON t.perfil_id=p.id AND t.version_galeria=p.version_activa WHERE p.id=$1 FOR SHARE OF p`,[r.cruce.perfilId])).rows[0];
            if(cap.fuente==='video_prueba') motivoRegistro='video_solo_diagnostico';
            else if(perfil?.activo && perfil.vigente && perfil.trabajador_id && perfil.version_activa===cap.version_galeria &&
                perfil.modelo_sha256===cap.modelo_sha256 && cap.version_calibracion) {
              // Un conflicto de negocio se conserva como revisión. Nunca se cambia la presencia por defecto.
              try {
                await c.query('SAVEPOINT registro_facial');
                evento=await registrarEventoEnTransaccion(c,{id:r.cruce.id,guardiaId:cap.guardia_id,
                  trabajadorId:perfil.trabajador_id,dispositivoId:cap.dispositivo_id,tipo:r.cruce.tipo,ocurridoEn:f.ocurridoEn},propietarioId);
                await c.query('RELEASE SAVEPOINT registro_facial');
                resultadoRegistro='confirmado';motivoRegistro='cruce_confirmado';
              } catch(e) {
                await c.query('ROLLBACK TO SAVEPOINT registro_facial');
                if(!(e instanceof ErrorHttp) || !['GUARDIA_CERRADA','TRABAJADOR_NO_INTEGRANTE','DISPOSITIVO_INVALIDO','TRANSICION_INVALIDA'].includes(e.codigo)) throw e;
                motivoRegistro=e.codigo.toLowerCase();
              }
            }
          } else if(r.estado==='revision') {resultadoRegistro='revision';motivoRegistro=r.motivo;}
          await c.query(`INSERT INTO laverde.facial_observaciones
            (id,captura_id,secuencia,huella_jpeg,estado,motivo,perfil_id,similitud,centro_x,tipo_cruce,id_cruce,
             tiempo_fuente_ms,ocurrido_en,resultado_registro,motivo_registro)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,[f.id,id,f.secuencia,huella,r.estado,r.motivo,
            r.analisis.identidad,r.analisis.similitud,r.analisis.centro_x,r.cruce?.tipo??null,r.cruce?.id??null,
            f.tiempoFuenteMs,f.ocurridoEn,resultadoRegistro,motivoRegistro]);
          if(evento) await c.query(`INSERT INTO laverde.facial_decisiones
            (id,observacion_id,accion,metodo,perfil_id,evento_id,autor_id,motivo)
            VALUES($1,$2,'confirmar','automatico',$3,$4,$5,'Cruce validado por API')`,[randomUUID(),f.id,r.cruce.perfilId,evento.fila.id,propietarioId]);
          await c.query('UPDATE laverde.facial_capturas SET ultima_secuencia=$2 WHERE id=$1',[id,f.secuencia]);
          const fila=(await c.query(`${SELECT_OBS} WHERE o.id=$1`,[f.id])).rows[0];
          return {status:201,body:{...observacionJson(fila),yaProcesada:false}};
        });
        if(resultado.fallo) throw resultado.fallo;
        return resultado;
      } catch(e) {
        if(e.code==='23505') throw error(409,'OBSERVACION_CONFLICTIVA','Ya existe una observación o un cruce con ese identificador.');
        throw e;
      }
    },
    async listar(guardiaId,paginacion) {
      const {rows}=await db.query(`${SELECT_OBS} JOIN laverde.facial_capturas c ON c.id=o.captura_id
        WHERE c.guardia_id=$1 AND o.resultado_registro<>'sin_movimiento'
        ORDER BY o.recibida_en DESC,o.id DESC LIMIT $2 OFFSET $3`,[guardiaId,paginacion.limit+1,paginacion.offset]);
      const p=pagina(rows,paginacion);return {...p,data:p.data.map(observacionJson)};
    },
  });
}

async function abrir({db,req,res,config,facial}) {
  exigirMismoOrigen(req,config.origenesPermitidos);const s=await exigirSesion(db,req,OPERADOR);
  const f=disponible(facial), b=await leerJson(req);campos(b,['guardiaId','dispositivoId','fuente']);
  const c=await f.abrir(s.id,{guardiaId:uuid(b.guardiaId,'guardiaId'),dispositivoId:uuid(b.dispositivoId,'dispositivoId'),fuente:opcion(b.fuente,'fuente',['vivo','video_prueba'])});
  enviar(req,res,201,c,{Location:`/api/v1/facial/capturas/${c.id}`});
}
async function detener({db,req,res,config,facial,parametros}) {
  exigirMismoOrigen(req,config.origenesPermitidos);const s=await exigirSesion(db,req,OPERADOR);
  await disponible(facial).detener(uuid(parametros[0],'capturaId'),s.id);enviar(req,res,204);
}
async function guardar({db,req,res,config,facial,parametros}) {
  exigirMismoOrigen(req,config.origenesPermitidos);const s=await exigirSesion(db,req,OPERADOR);const f=disponible(facial);
  const id=uuid(parametros[0],'capturaId');const sec=req.headers['x-lv-secuencia'];
  if(!/^[1-9][0-9]{0,9}$/.test(sec??'') || Number(sec)>1e9) throw error(400,'SECUENCIA_INVALIDA','La secuencia no es válida.');
  const observacionId=uuid(req.headers['x-lv-observacion'],'observacionId');
  const ocurridoEn=fechaDispositivo(req.headers['x-lv-ocurrido-en'],'ocurridoEn');
  const tiempo=req.headers['x-lv-tiempo-fuente-ms'];
  if(tiempo!==undefined && (!/^\d{1,8}$/.test(tiempo)||Number(tiempo)>86400000)) throw error(400,'TIEMPO_FUENTE_INVALIDO','Posición de video no válida.');
  const jpeg=await leerJpeg(req);
  const r=await f.guardar(id,s.id,{id:observacionId,secuencia:Number(sec),ocurridoEn,tiempoFuenteMs:tiempo===undefined?null:Number(tiempo),jpeg});
  enviar(req,res,r.status,r.body);
}
async function listar({db,req,res,url,facial}) {
  await exigirSesion(db,req,LECTORES);const valores=url.searchParams.getAll('guardiaId');
  if(valores.length!==1) throw error(400,'PARAMETRO_INVALIDO','Indique una guardia.');
  enviar(req,res,200,await (facial??crearFlujoFacial(db,null)).listar(uuid(valores[0],'guardiaId'),leerPaginacion(url.searchParams)));
}
const ID='([0-9a-fA-F-]{36})';
export const RUTAS_FACIALES=[
  ['POST',/^\/api\/v1\/facial\/capturas$/,abrir],
  ['DELETE',new RegExp(`^/api/v1/facial/capturas/${ID}$`),detener],
  ['POST',new RegExp(`^/api/v1/facial/capturas/${ID}/fotogramas$`),guardar],
  ['GET',/^\/api\/v1\/facial\/observaciones$/,listar],
];
