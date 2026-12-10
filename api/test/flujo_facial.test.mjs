// PostgreSQL real nuevo y visión ficticia. No se usan fotos, claves ni perfiles reales.
import { after,before,describe,test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID,randomBytes } from 'node:crypto';
import pg from 'pg';
import { createServer } from '../src/server.mjs';
import { crearFlujoFacial } from '../src/vision/flujo.mjs';
import { readFileSync } from 'node:fs';
import { crearClienteVision } from '../src/vision/cliente.mjs';
import { leerTokenVision } from '../src/vision/secretos.mjs';
import { ErrorVision } from '../src/vision/cliente.mjs';
import { crearRepositorioFacial } from '../src/vision/repositorio.mjs';
import { leerMigraciones,migrar } from '../src/db/migrar.mjs';
import { sembrar } from '../src/db/sembrar.mjs';
import { crearUsuario } from '../src/db/crear-usuario.mjs';

const ACTIVA=process.env.LV_TEST_FACIAL_DB==='1',ORIGEN='https://127.0.0.1:8443',modelo='a'.repeat(64);
describe('Captura, observación y registro facial con PG real y propuestas ficticias',{skip:!ACTIVA},()=>{
 let m,db,server,base,autor,worker,device,perfil,repo,op,lector,otro;
 let estado={versionModelos:modelo,versionGaleria:'TEST-GALERIA',versionCalibracion:'TEST-CALIBRACION',aceptacionFacial:true};
 let accion='espera',llamadas=0;const cache=new Map();
 const vision={estado:async()=>({...estado}),detenerCaptura:async()=>{},analizar:async f=>{
  llamadas++;
  if(accion==='fallo')throw new ErrorVision('VISION_NO_DISPONIBLE');
  const k=`${f.capturaId}:${f.secuencia}`;
  if(cache.has(k))return structuredClone(cache.get(k));
  const cruce=accion==='ingreso'||accion==='salida';
  const r={estado:cruce?'propuesta':accion==='revision'?'revision':'espera',motivo:cruce?'cruce_propuesto':accion==='revision'?'sin_rostro':'estabilizando',
   analisis:{identidad:cruce?perfil:null,similitud:cruce?.99:null,centro_x:cruce?.8:null},
   cruce:cruce?{id:randomUUID(),perfilId:perfil,tipo:accion,secuencia:f.secuencia}:null,
   versionModelos:estado.versionModelos,versionGaleria:estado.versionGaleria,versionCalibracion:estado.versionCalibracion,
   registroConfirmado:false,pruebaDeVida:'no_implementada'};
  cache.set(k,r);return structuredClone(r);
 }};
 const sql=(q,a)=>m.query(q,a);
 before(async()=>{
  const host=process.env.LV_TEST_FACIAL_SOCKET;
  if(!host?.startsWith('/private/tmp/lvpg-'))throw Error('Solo admite runner privado');
  m=new pg.Client({host,port:25432,database:'laverde_flujo_prueba',user:'lv_migrador'});await m.connect();
  assert.equal((await sql("SELECT current_setting('laverde.test_aislado',true) sello")).rows[0].sello,process.env.LV_TEST_SELLO);
  assert.equal((await sql("SELECT * FROM pg_tables WHERE schemaname='laverde'")).rowCount,0);
  await migrar(m,await leerMigraciones(),()=>{});await sembrar(m);
  for(const [u,rol] of [['operador','operador_registro'],['otro','operador_registro'],['lector','lector_tablero']])await crearUsuario(m,u,rol,'CLAVE-SOLO-FICTICIA-123');
  autor=(await sql("SELECT id FROM laverde.usuarios WHERE usuario='operador'")).rows[0].id;
  worker=(await sql("SELECT id FROM laverde.catalogo_trabajadores WHERE codigo='TRB-01'")).rows[0].id;
  device=(await sql('SELECT id FROM laverde.catalogo_dispositivos LIMIT 1')).rows[0].id;
  db=new pg.Pool({host,port:25432,database:'laverde_flujo_prueba',user:'lv_app',max:10});
  repo=crearRepositorioFacial(db,{clave:randomBytes(32),keyId:'TEST'});
  perfil=(await repo.crearPerfil({codigo:'V01',nombreDemostracion:'FICTICIO',conservacionHasta:'2099-01-01',autorId:autor})).id;
  await repo.guardarPlantillaCandidata({perfilId:perfil,versionGaleria:estado.versionGaleria,modeloSha256:modelo,vector:[1,...Array(127).fill(0)],autorId:autor});
  await sql("UPDATE laverde.facial_perfiles SET trabajador_id=$2,activo=true,activado_en=now(),version_activa=$3 WHERE id=$1",[perfil,worker,estado.versionGaleria]);
  server=createServer({db,config:{sesionMinutos:60,origenesPermitidos:[ORIGEN]},facial:crearFlujoFacial(db,vision),log:()=>{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');base=`http://127.0.0.1:${server.address().port}`;
  [op,lector,otro]=await Promise.all(['operador','lector','otro'].map(async usuario=>{
   const r=await fetch(base+'/api/v1/sesiones',{method:'POST',headers:{'Content-Type':'application/json',Origin:ORIGEN},body:JSON.stringify({usuario,clave:'CLAVE-SOLO-FICTICIA-123'})});assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
  }));
 });
 after(async()=>{await new Promise(r=>{server?.close(r);server?.closeAllConnections();});repo?.cerrar();await db?.end();await m?.end();});
 const pedir=(ruta,{method='GET',cookie=op,body,headers={}}={})=>fetch(base+'/api/v1/facial'+ruta,{method,headers:{...(cookie?{Cookie:cookie}:{}),Origin:ORIGEN,...(body&&!Buffer.isBuffer(body)?{'Content-Type':'application/json'}:{}),...headers},body:body&&!Buffer.isBuffer(body)?JSON.stringify(body):body});
 async function guardia(){const id=randomUUID();await sql("INSERT INTO laverde.guardias(id,nombre,abierta_por) VALUES($1,'TEST',$2)",[id,autor]);await sql('INSERT INTO laverde.guardia_trabajadores(guardia_id,trabajador_id,agregado_por) VALUES($1,$2,$3)',[id,worker,autor]);await sql('INSERT INTO laverde.presencia(guardia_id,trabajador_id) VALUES($1,$2)',[id,worker]);return id;}
 async function abrir(g,extra={}){const r=await pedir('/capturas',{method:'POST',body:{guardiaId:g,dispositivoId:device,fuente:'vivo',...extra}});assert.equal(r.status,201,JSON.stringify(await r.clone().json()));return r.json();}
 async function cerrar(cap,cookie=op){const r=await pedir(`/capturas/${cap.id}`,{method:'DELETE',cookie});assert.equal(r.status,204);}
 const frame=(secuencia=1,extra={})=>({id:randomUUID(),secuencia,ocurridoEn:new Date().toISOString(),jpeg:Buffer.from([255,216,255,0]),...extra});
 const enviar=(cap,f,extra={})=>pedir(`/capturas/${cap.id}/fotogramas`,{method:'POST',body:f.jpeg,headers:{'Content-Type':'image/jpeg','X-LV-Observacion':f.id,'X-LV-Secuencia':String(f.secuencia),'X-LV-Ocurrido-En':f.ocurridoEn,...(f.tiempoFuenteMs===undefined?{}:{'X-LV-Tiempo-Fuente-Ms':String(f.tiempoFuenteMs)}),...extra.headers},...(extra.cookie?{cookie:extra.cookie}:{})});
 const cuenta=async(g)=>Number((await sql('SELECT count(*) n FROM laverde.bitacora WHERE guardia_id=$1',[g])).rows[0].n);

 test('sin sesión, lector y origen ajeno no abren captura ni invocan visión',async()=>{
  const n=llamadas;assert.equal((await pedir('/capturas',{method:'POST',cookie:null,body:{}})).status,401);
  assert.equal((await pedir('/capturas',{method:'POST',cookie:lector,body:{}})).status,403);
  assert.equal((await pedir('/capturas',{method:'POST',body:{},headers:{Origin:'https://ajeno.invalid'}})).status,403);assert.equal(llamadas,n);
 });
 test('galería ausente permite diagnóstico, sin confirmar movimientos',async()=>{
  const previo=estado;estado={...estado,versionGaleria:null,versionCalibracion:null,aceptacionFacial:false};accion='revision';
  const g=await guardia(),c=await abrir(g);assert.equal(c.registroAutomatico,false);
  const r=await enviar(c,frame());assert.equal(r.status,201);assert.equal((await r.json()).registroConfirmado,false);assert.equal(await cuenta(g),0);await cerrar(c);estado=previo;
 });
 test('propietario ajeno y lector no envían ni detienen capturas',async()=>{
  const c=await abrir(await guardia());assert.equal((await enviar(c,frame(),{cookie:otro})).status,404);assert.equal((await enviar(c,frame(),{cookie:lector})).status,403);
  assert.equal((await pedir(`/capturas/${c.id}`,{method:'DELETE',cookie:otro})).status,404);await cerrar(c);
 });
 test('JPEG y metadatos inválidos se rechazan sin llegar al analizador',async()=>{
  const c=await abrir(await guardia()),n=llamadas;
  assert.equal((await enviar(c,frame(),{headers:{'Content-Type':'image/png'}})).status,415);
  assert.equal((await enviar(c,frame(1,{jpeg:Buffer.alloc(524289)}))).status,413);
  assert.equal((await enviar(c,frame(1,{jpeg:Buffer.from('NO JPEG')}))).status,400);
  assert.equal((await enviar(c,frame(1),{headers:{'X-LV-Secuencia':'2.1'}})).status,400);assert.equal(llamadas,n);await cerrar(c);
 });
 test('ocho reintentos simultáneos guardan una observación y analizan solo una vez',async()=>{
  accion='espera';const g=await guardia(),c=await abrir(g),f=frame(),n=llamadas;
  const rs=await Promise.all(Array.from({length:8},()=>enviar(c,f)));assert.equal(rs.filter(r=>r.status===201).length,1);assert.equal(rs.filter(r=>r.status===200).length,7);assert.equal(llamadas,n+1);
  assert.equal((await sql('SELECT * FROM laverde.facial_observaciones WHERE captura_id=$1',[c.id])).rowCount,1);assert.equal(await cuenta(g),0);
  assert.equal((await enviar(c,{...f,jpeg:Buffer.from([255,216,255,9])})).status,409);await cerrar(c);
 });
 test('un salto de secuencia se rechaza y cerrar impide nuevas imágenes',async()=>{
  const c=await abrir(await guardia());assert.equal((await enviar(c,frame(2))).status,409);await cerrar(c);assert.equal((await enviar(c,frame())).status,409);
 });
 test('un cruce confirmado guarda observación, decisión, bitácora y presencia juntos',async()=>{
  accion='ingreso';const g=await guardia(),c=await abrir(g),f=frame();const r=await enviar(c,f);assert.equal(r.status,201);const d=await r.json();assert.equal(d.registroConfirmado,true);assert.ok(d.eventoId);assert.equal(d.nombrePropuesto,'FICTICIO');
  assert.equal(await cuenta(g),1);assert.equal((await sql('SELECT estado FROM laverde.presencia WHERE guardia_id=$1',[g])).rows[0].estado,'dentro');
  assert.equal((await sql('SELECT * FROM laverde.facial_decisiones WHERE observacion_id=$1',[f.id])).rowCount,1);
  await cerrar(c);assert.equal((await enviar(c,f)).status,200);
 });
 test('dos capturas concurrentes de un trabajador solo confirman un ingreso',async()=>{
  accion='ingreso';const g=await guardia(),a=await abrir(g),b=await abrir(g);
  const rs=await Promise.all([enviar(a,frame()),enviar(b,frame())]);
  const ds=await Promise.all(rs.map(r=>{assert.equal(r.status,201);return r.json();}));
  assert.equal(ds.filter(d=>d.registroConfirmado).length,1);assert.equal(ds.filter(d=>d.motivoRegistro==='transicion_invalida').length,1);
  assert.equal(await cuenta(g),1);await cerrar(a);await cerrar(b);
 });
 test('una transición inválida conserva propuesta y revisión sin alterar la presencia',async()=>{
  accion='salida';const g=await guardia(),c=await abrir(g),f=frame();const r=await enviar(c,f);assert.equal(r.status,201);const d=await r.json();assert.equal(d.estado,'propuesta');assert.equal(d.resultadoRegistro,'revision');assert.equal(d.motivoRegistro,'transicion_invalida');assert.equal(await cuenta(g),0);await cerrar(c);
 });
 test('perfil inactivo y video de prueba no registran aunque visión proponga un cruce',async()=>{
  accion='ingreso';const g=await guardia();await sql('UPDATE laverde.facial_perfiles SET activo=false,desactivado_en=now() WHERE id=$1',[perfil]);
  const c=await abrir(g);assert.equal((await (await enviar(c,frame())).json()).motivoRegistro,'perfil_no_habilitado');await cerrar(c);
  await sql('UPDATE laverde.facial_perfiles SET activo=true,activado_en=now(),desactivado_en=null WHERE id=$1',[perfil]);
  const v=await abrir(g,{fuente:'video_prueba'});assert.equal((await (await enviar(v,frame(1,{tiempoFuenteMs:1000}))).json()).motivoRegistro,'video_solo_diagnostico');assert.equal(await cuenta(g),0);await cerrar(v);
 });
 test('un perfil ajeno a PostgreSQL detiene la captura sin crear movimiento',async()=>{
  accion='ingreso';const g=await guardia(),c=await abrir(g),anterior=perfil;perfil=randomUUID();
  try{const r=await enviar(c,frame());assert.equal(r.status,409);assert.equal((await r.json()).error.codigo,'PERFIL_VISION_DESCONOCIDO');assert.equal(await cuenta(g),0);}
  finally{perfil=anterior;await cerrar(c);}
 });
 test('cambio de configuración y pérdida de visión cierran captura sin registrar',async()=>{
  const g=await guardia(),c=await abrir(g);estado={...estado,versionCalibracion:'OTRA'};assert.equal((await enviar(c,frame())).status,409);await cerrar(c);estado={...estado,versionCalibracion:'TEST-CALIBRACION'};
  const f=await abrir(g);accion='fallo';assert.equal((await enviar(f,frame())).status,503);assert.equal((await sql('SELECT estado FROM laverde.facial_capturas WHERE id=$1',[f.id])).rows[0].estado,'detenida');assert.equal(await cuenta(g),0);await cerrar(f);
 });
 test('fallo al guardar auditoría revierte también el movimiento y permite reintento idéntico',async()=>{
  accion='ingreso';const g=await guardia(),c=await abrir(g),f=frame();
  await sql("CREATE FUNCTION laverde.fallar_decision_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'FALLO-FICTICIO'; END $$");
  await sql('CREATE TRIGGER fallo_test BEFORE INSERT ON laverde.facial_decisiones FOR EACH ROW EXECUTE FUNCTION laverde.fallar_decision_test()');
  try {assert.equal((await enviar(c,f)).status,500);assert.equal(await cuenta(g),0);assert.equal((await sql('SELECT * FROM laverde.facial_observaciones WHERE id=$1',[f.id])).rowCount,0);}
  finally {await sql('DROP TRIGGER fallo_test ON laverde.facial_decisiones');await sql('DROP FUNCTION laverde.fallar_decision_test()');}
  assert.equal((await enviar(c,f)).status,201);assert.equal(await cuenta(g),1);await cerrar(c);
 });
 test('cadena HTTP real API → Python YuNet/SFace → PostgreSQL con JPEG sintético', {skip:process.env.LV_TEST_VISION_REAL!=='1'},async()=>{
  const cliente=crearClienteVision({url:process.env.LV_TEST_VISION_URL,token:leerTokenVision(process.env.LV_TEST_VISION_TOKEN_FILE)});
  const real=createServer({db,config:{sesionMinutos:60,origenesPermitidos:[ORIGEN]},facial:crearFlujoFacial(db,cliente),log:()=>{}});
  real.listen(0,'127.0.0.1');await once(real,'listening');const anterior=base;base=`http://127.0.0.1:${real.address().port}`;
  try{
   const g=await guardia(),c=await abrir(g);assert.equal(c.aceptacionFacial,false);
   const r=await enviar(c,frame(1,{jpeg:readFileSync(process.env.LV_TEST_JPEG_FILE)}));assert.equal(r.status,201);
   const d=await r.json();assert.equal(d.motivo,'sin_rostro');assert.equal(d.registroConfirmado,false);
   assert.equal((await sql('SELECT * FROM laverde.facial_observaciones WHERE id=$1',[d.id])).rowCount,1);assert.equal(await cuenta(g),0);await cerrar(c);
  }finally{base=anterior;await new Promise(r=>{real.close(r);real.closeAllConnections();});}
 });
 test('consulta paginada para lector omite imágenes, vectores y secretos',async()=>{
  accion='revision';const g=await guardia(),c=await abrir(g);await enviar(c,frame());await cerrar(c);
  const r=await pedir(`/observaciones?guardiaId=${g}&limit=1&offset=0`,{cookie:lector});assert.equal(r.status,200);const d=await r.json();assert.equal(d.data.length,1);
  for(const k of ['huella_jpeg','cifrado','nonce','similitud','vector'])assert.equal(Object.hasOwn(d.data[0],k),false);
 });
});
