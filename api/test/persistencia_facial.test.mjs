// Solo lo ejecuta el runner aislado. Nunca apunta a Ubuntu ni usa fotos o claves reales.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { leerMigraciones, migrar } from '../src/db/migrar.mjs';
import { sembrar } from '../src/db/sembrar.mjs';
import { crearUsuario } from '../src/db/crear-usuario.mjs';
import { crearRepositorioFacial } from '../src/vision/repositorio.mjs';
import { sincronizarGaleriaEnVision } from '../src/vision/galeria.mjs';

const ACTIVA = process.env.LV_TEST_FACIAL_DB === '1';
const host = process.env.LV_TEST_FACIAL_SOCKET;
const database = 'laverde_facial_prueba';
const clave = randomBytes(32), keyId = 'SOLO-TEST-KEY';
const modelo = 'a'.repeat(64), version = 'SOLO-TEST-GALERIA';
const vector = [1, ...Array(127).fill(0)];
const perfiles = [randomUUID(),randomUUID(),randomUUID()];
const codigoPG = code => e => e.code === code;

describe('Persistencia facial en PostgreSQL18 aislado', { skip: !ACTIVA && 'Usar runner privado; no hay BD de prueba indicada' }, () => {
  let migrador, app, repo, autor, trabajador, dispositivo, guardia, captura, observacion;
  let huellaAnterior;
  const cambios = () => migrador.query('SELECT accion FROM laverde.facial_perfil_cambios ORDER BY creado_en,id');

  before(async () => {
    if (!host?.startsWith('/private/tmp/lvpg-') || !/^[0-9a-f-]{36}$/.test(process.env.LV_TEST_SELLO || ''))
      throw new Error('Este test solo admite el socket del runner aislado');
    migrador = new pg.Client({ host, port: 25432, database, user:'lv_migrador' });
    await migrador.connect();
    const sello = (await migrador.query("SELECT current_setting('laverde.test_aislado',true) AS sello, inet_server_addr() AS ip")).rows[0];
    assert.equal(sello.sello,process.env.LV_TEST_SELLO);assert.equal(sello.ip,null);
    const existentes = await migrador.query("SELECT tablename FROM pg_tables WHERE schemaname='laverde'");
    assert.equal(existentes.rowCount,0,'El runner debe crear una BD nueva; no se borran tablas existentes');
    const migraciones = await leerMigraciones();
    await migrar(migrador,migraciones.filter(m=>m.version.startsWith('001_')),()=>{});
    await sembrar(migrador);
    await crearUsuario(migrador,'operador','operador_registro','clave-totalmente-ficticia-123');
    autor=(await migrador.query("SELECT id FROM laverde.usuarios WHERE usuario='operador'")).rows[0].id;
    trabajador=(await migrador.query("SELECT id FROM laverde.catalogo_trabajadores WHERE codigo='TRB-01'")).rows[0].id;
    dispositivo=(await migrador.query("SELECT id FROM laverde.catalogo_dispositivos ORDER BY codigo LIMIT 1")).rows[0].id;
    guardia=randomUUID();
    await migrador.query("INSERT INTO laverde.guardias(id,nombre,abierta_por) VALUES($1,'GUARDIA-FICTICIA',$2)",[guardia,autor]);
    await migrador.query('INSERT INTO laverde.guardia_trabajadores(guardia_id,trabajador_id,agregado_por) VALUES($1,$2,$3)',[guardia,trabajador,autor]);
    const evento=randomUUID();
    await migrador.query(`INSERT INTO laverde.bitacora(id,guardia_id,trabajador_id,dispositivo_id,tipo,ocurrido_en,registrado_por,huella)
      VALUES($1,$2,$3,$4,'ingreso','2026-01-01T12:00:00Z',$5,$6)`,[evento,guardia,trabajador,dispositivo,autor,Buffer.alloc(32,3)]);
    await migrador.query("INSERT INTO laverde.presencia(guardia_id,trabajador_id,estado,ultimo_evento_id) VALUES($1,$2,'dentro',$3)",[guardia,trabajador,evento]);
    huellaAnterior=await snapshotAnterior();
    await migrar(migrador,migraciones,()=>{});
    app=new pg.Pool({host,port:25432,database,user:'lv_app',max:10});
    repo=crearRepositorioFacial(app,{clave,keyId});
  });
  after(async()=>{repo?.cerrar();await app?.end();await migrador?.end();clave.fill(0);});

  async function snapshotAnterior() {
    const datos={};
    for (const tabla of ['catalogo_trabajadores','usuarios','guardias','guardia_trabajadores','bitacora','presencia']) {
      datos[tabla]=(await migrador.query(`SELECT row_to_json(t) AS fila FROM laverde.${tabla} t ORDER BY row_to_json(t)::text`)).rows;
    }
    return datos;
  }
  const crear=(i,extra={})=>repo.crearPerfil({id:perfiles[i],codigo:`V0${i+1}`,nombreDemostracion:`PERSONA-FICTICIA-${i+1}`,
    conservacionHasta:'2099-01-01',autorId:autor,...extra});
  const guardar=(i,extra={})=>repo.guardarPlantillaCandidata({perfilId:perfiles[i],versionGaleria:version,modeloSha256:modelo,vector,autorId:autor,...extra});

  test('002 conserva filas previas y repetir migraciones no modifica datos',async()=>{
    assert.deepEqual(await snapshotAnterior(),huellaAnterior);
    const otra=await migrar(migrador,await leerMigraciones(),()=>{});
    assert.ok(otra.every(m=>m.estado==='ya_aplicada'));
    assert.deepEqual(await snapshotAnterior(),huellaAnterior);
    const n=await migrador.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='laverde' AND tablename LIKE 'facial_%'");
    assert.equal(n.rows[0].n,6);
  });

  test('perfil se crea inactivo y la auditoría acompaña la transacción',async()=>{
    const p=await crear(0);
    assert.equal(p.activo,false);assert.equal(p.trabajadorId,null);
    assert.ok(!Object.hasOwn(p,'cifrado'));
    const antes=(await cambios()).rowCount;
    await assert.rejects(crear(0),e=>e.codigo==='RESTRICCION_FACIAL');
    assert.equal((await cambios()).rowCount,antes);
    for (const extra of [{codigo:'V04'},{nombreDemostracion:'\nprivado'},{conservacionHasta:'2026-02-31'}])
      await assert.rejects(crear(1,extra),e=>e.status===400);
  });

  test('una migración fallida revierte su DDL y no queda registrada',async()=>{
    await assert.rejects(migrar(migrador,[{version:'003_SOLO_PRUEBA.sql',sha256:'c'.repeat(64),
      sql:'CREATE TABLE laverde.no_debe_quedar(id int); SELECT 1/0;'}],()=>{}),codigoPG('22012'));
    const tabla=(await migrador.query("SELECT to_regclass('laverde.no_debe_quedar') AS tabla")).rows[0].tabla;
    assert.equal(tabla,null);
    const aplicada=await migrador.query("SELECT version FROM laverde.schema_migrations WHERE version='003_SOLO_PRUEBA.sql'");
    assert.equal(aplicada.rowCount,0);
  });

  test('plantilla se guarda cifrada y solo la herramienta interna puede descifrarla con la clave correcta',async()=>{
    const r=await guardar(0);assert.equal(r.estado,'guardada');assert.equal(r.activada,false);
    assert.ok(!JSON.stringify(r).includes('cifrado'));
    const f=(await migrador.query('SELECT * FROM laverde.facial_plantillas WHERE perfil_id=$1',[perfiles[0]])).rows[0];
    assert.deepEqual([f.nonce.length,f.etiqueta.length,f.cifrado.length,f.dimension],[12,16,512,128]);
    const plano=Buffer.alloc(512);plano.writeFloatLE(1,0);assert.ok(!plano.equals(f.cifrado));plano.fill(0);
    const candidata=await repo.leerCandidataParaEnrolamiento({perfilId:perfiles[0],versionGaleria:version});
    assert.deepEqual(candidata.vector,vector);candidata.vector.fill(0);
    const otra=crearRepositorioFacial(app,{clave:randomBytes(32),keyId});
    try {await assert.rejects(otra.leerCandidataParaEnrolamiento({perfilId:perfiles[0],versionGaleria:version}),e=>e.codigo==='PLANTILLA_NO_AUTENTICADA');}
    finally {otra.cerrar();}
  });

  test('reintentos concurrentes idénticos crean una plantilla y una sola entrada de auditoría',async()=>{
    await crear(1);
    const rs=await Promise.all(Array.from({length:8},()=>guardar(1)));
    assert.equal(rs.filter(r=>r.estado==='guardada').length,1);
    assert.equal(rs.filter(r=>r.estado==='ya_guardada').length,7);
    const n=await migrador.query("SELECT count(*)::int AS n FROM laverde.facial_perfil_cambios WHERE perfil_id=$1 AND accion='guardar_plantilla'",[perfiles[1]]);
    assert.equal(n.rows[0].n,1);
    await assert.rejects(guardar(1,{vector:[0,1,...Array(126).fill(0)]}),e=>e.codigo==='VERSION_PLANTILLA_CONFLICTIVA');
    await assert.rejects(guardar(1,{modeloSha256:'b'.repeat(64)}),e=>e.codigo==='VERSION_PLANTILLA_CONFLICTIVA');
  });

  test('conservación vencida impide guardar y leer plantillas; los errores no contienen detalles privados',async()=>{
    await crear(2,{conservacionHasta:'2000-01-01'});
    await assert.rejects(guardar(2),e=>e.codigo==='CONSERVACION_VENCIDA' && !e.message.includes('PERSONA'));
    await assert.rejects(repo.leerCandidataParaEnrolamiento({perfilId:perfiles[2],versionGaleria:version}),e=>e.codigo==='PLANTILLA_NO_ENCONTRADA');
    await assert.rejects(guardar(2,{vector:[NaN,...Array(127).fill(0)]}),e=>e.status===400);
  });

  test('SQL rechaza longitudes, NaN, activaciones incompletas y versión ajena al perfil',async()=>{
    await assert.rejects(app.query("UPDATE laverde.facial_perfiles SET activo=true,activado_en=now() WHERE id=$1",[perfiles[0]]),codigoPG('23514'));
    await assert.rejects(app.query("UPDATE laverde.facial_perfiles SET version_activa='AJENA' WHERE id=$1",[perfiles[0]]),codigoPG('23503'));
    await assert.rejects(app.query(`INSERT INTO laverde.facial_plantillas
      (perfil_id,version_galeria,modelo_sha256,algoritmo,key_id,nonce,etiqueta,cifrado,dimension,creado_por)
      VALUES($1,'MAL',$2,'A256GCM','TEST',$3,$4,$5,128,$6)`,
      [perfiles[0],modelo,Buffer.alloc(11),Buffer.alloc(16),Buffer.alloc(512),autor]),codigoPG('23514'));
    captura=randomUUID();
    await app.query(`INSERT INTO laverde.facial_capturas(id,propietario_id,guardia_id,dispositivo_id,fuente,modelo_sha256)
      VALUES($1,$2,$3,$4,'video_prueba',$5)`,[captura,autor,guardia,dispositivo,modelo]);
    await assert.rejects(app.query(`INSERT INTO laverde.facial_observaciones
      (id,captura_id,secuencia,huella_jpeg,estado,motivo,similitud,ocurrido_en)
      VALUES($1,$2,1,$3,'revision','sin_coincidencia','NaN',now())`,[randomUUID(),captura,Buffer.alloc(32)]),codigoPG('23514'));
  });

  test('observaciones impiden duplicar secuencia y cruces sin identidad',async()=>{
    observacion=randomUUID();
    const q=`INSERT INTO laverde.facial_observaciones
      (id,captura_id,secuencia,huella_jpeg,estado,motivo,ocurrido_en) VALUES($1,$2,1,$3,'revision','sin_coincidencia',now())`;
    await app.query(q,[observacion,captura,Buffer.alloc(32)]);
    await assert.rejects(app.query(q,[randomUUID(),captura,Buffer.alloc(32)]),codigoPG('23505'));
    await assert.rejects(app.query(`INSERT INTO laverde.facial_observaciones
      (id,captura_id,secuencia,huella_jpeg,estado,motivo,tipo_cruce,id_cruce,ocurrido_en)
      VALUES($1,$2,2,$3,'propuesta','cruce_propuesto','ingreso',$4,now())`,[randomUUID(),captura,Buffer.alloc(32),randomUUID()]),codigoPG('23514'));
  });

  test('decisiones conservan una cadena sin sobrescribir ni ramificar auditoría',async()=>{
    const inicial=randomUUID(),segunda=randomUUID();
    const insertar=(id,prev,obs=observacion)=>app.query(`INSERT INTO laverde.facial_decisiones
      (id,observacion_id,accion,metodo,autor_id,motivo,sustituye_a)
      VALUES($1,$2,'rechazar','operador',$3,'MOTIVO-FICTICIO',$4)`,[id,obs,autor,prev]);
    await insertar(inicial,null);
    await assert.rejects(insertar(randomUUID(),null),codigoPG('23505'));
    await insertar(segunda,inicial);
    await assert.rejects(insertar(randomUUID(),inicial),codigoPG('23505'));
    await assert.rejects(insertar(randomUUID(),randomUUID()),codigoPG('23503'));
    const rs=await app.query('SELECT id FROM laverde.facial_decisiones WHERE observacion_id=$1',[observacion]);
    assert.equal(rs.rowCount,2);
  });

  test('lv_app no modifica/borrar plantillas y auditoría ni conserva privilegios DDL',async()=>{
    for (const tabla of ['facial_plantillas','facial_perfil_cambios','facial_observaciones','facial_decisiones']) {
      await assert.rejects(app.query(`DELETE FROM laverde.${tabla}`),codigoPG('42501'));
      await assert.rejects(app.query(`UPDATE laverde.${tabla} SET creado_en=now()`.replace('creado_en',tabla==='facial_observaciones'?'recibida_en':tabla==='facial_decisiones'?'creada_en':'creado_en')),codigoPG('42501'));
    }
    await assert.rejects(app.query('ALTER TABLE laverde.facial_perfiles ADD COLUMN intrusa text'),codigoPG('42501'));
    await assert.rejects(app.query("UPDATE laverde.facial_perfiles SET conservacion_hasta='2099-12-31'"),codigoPG('42501'));
  });

  test('activarPerfil, cargarGaleriaActiva, sincronizarGaleriaEnVision y desactivarPerfil auditan y protegen',async()=>{
    assert.equal(await repo.cargarGaleriaActiva(modelo),null);
    const {rows:[t]}=await app.query("SELECT id FROM laverde.catalogo_trabajadores WHERE codigo='TRB-01'");
    const act=await repo.activarPerfil({perfilId:perfiles[0],trabajadorId:t.id,versionGaleria:version,autorId:autor});
    assert.equal(act.activo,true);assert.equal(act.trabajadorId,t.id);assert.equal(act.versionActiva,version);
    const gal=await repo.cargarGaleriaActiva(modelo);
    assert.equal(gal.version,version);assert.deepEqual(Object.keys(gal.referencias),[perfiles[0]]);
    assert.deepEqual(gal.referencias[perfiles[0]],vector);gal.referencias[perfiles[0]].fill(0);
    let cargada=null;
    const visionFake={estado:async()=>({versionModelos:modelo,versionGaleria:cargada?.version??null}),cargarGaleria:async g=>{cargada=g;}};
    const s1=await sincronizarGaleriaEnVision({repo,vision:visionFake});
    assert.equal(s1.cargada,true);assert.equal(s1.perfiles,1);assert.equal(s1.yaVigente,false);
    const s2=await sincronizarGaleriaEnVision({repo,vision:visionFake});
    assert.equal(s2.yaVigente,true);
    const des=await repo.desactivarPerfil({perfilId:perfiles[0],autorId:autor});
    assert.equal(des.activo,false);
    assert.equal(await repo.cargarGaleriaActiva(modelo),null);
  });

  test('cerrar repositorio bloquea nuevos cifrados con la clave ya retirada de la instancia',async()=>{
    const cerrado=crearRepositorioFacial(app,{clave:randomBytes(32),keyId:'TEST-CERRADO'});cerrado.cerrar();
    await assert.rejects(cerrado.crearPerfil({}),e=>e.codigo==='REPOSITORIO_FACIAL_CERRADO');
  });
});
