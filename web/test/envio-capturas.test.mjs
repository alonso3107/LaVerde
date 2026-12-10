import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as paso} from 'node:timers/promises';
import {crearEnvioCapturas,fotogramaJpeg} from '../src/js/envio-capturas.mjs';

test('mantiene una solicitud pendiente y programa el siguiente fotograma después de la respuesta',async()=>{
 let resolver,peticiones=0;const timers=[],cerradas=[];
 const c=crearEnvioCapturas({abrir:async()=>({id:'captura',registroAutomatico:false}),
  enviar:async()=>{peticiones++;return new Promise(r=>resolver=r);},cerrar:async id=>cerradas.push(id),
  obtenerFotograma:async()=>new Blob(['JPEG-FICTICIO']),alEstado:()=>{},programar:(f,ms)=>{timers.push({f,ms});return timers.length;},cancelar:()=>{}});
 const tarea=c.iniciar({});await paso();await c.iniciar({});assert.equal(peticiones,1);assert.equal(timers.length,0);
 resolver({registroConfirmado:false});await tarea;assert.equal(timers[0].ms,400);
 c.detener();await timers[0].f();assert.equal(peticiones,1);assert.deepEqual(cerradas,['captura']);
});
test('un reintento usa el mismo ID, hora, secuencia y JPEG sin tomar otra imagen',async()=>{
 const frames=[];let fotos=0;const c=crearEnvioCapturas({abrir:async()=>({id:'c'}),enviar:async(_id,f)=>{frames.push(f);if(frames.length===1)throw{status:0};return{};},
  cerrar:async()=>{},obtenerFotograma:async()=>{fotos++;return new Blob(['FICTICIO']);},alEstado:()=>{},programar:()=>1,cancelar:()=>{}});
 await c.iniciar({});assert.equal(fotos,1);assert.equal(frames.length,2);assert.equal(frames[0],frames[1]);c.detener();
});
test('salir durante una apertura tardía cierra la captura sin enviar una imagen',async()=>{
 let resolver,envios=0;const cerradas=[];
 const c=crearEnvioCapturas({abrir:()=>new Promise(r=>resolver=r),enviar:async()=>envios++,cerrar:async id=>cerradas.push(id),obtenerFotograma:async()=>new Blob(),alEstado:()=>{}});
 const t=c.iniciar({});c.detener();resolver({id:'tardia'});await t;assert.equal(envios,0);assert.deepEqual(cerradas,['tardia']);
});
test('un error de permisos no se reintenta y detiene el envío',async()=>{
 let n=0;const estados=[];
 const c=crearEnvioCapturas({abrir:async()=>({id:'c'}),enviar:async()=>{n++;throw{status:403,message:'Permiso insuficiente'};},cerrar:async()=>{},obtenerFotograma:async()=>new Blob(['x']),alEstado:s=>estados.push(s)});
 await c.iniciar({});assert.equal(n,1);assert.equal(estados.at(-1).estado,'error');
});
test('el JPEG conserva proporción y no refleja las coordenadas de la cámara',async()=>{
 let dimensiones;const lienzo={getContext:()=>({drawImage:(v,x,y,w,h)=>dimensiones=[x,y,w,h]}),toBlob:f=>f(new Blob(['jpeg'],{type:'image/jpeg'}))};
 const blob=await fotogramaJpeg({readyState:2,videoWidth:1080,videoHeight:1920,srcObject:{}},lienzo);
 assert.deepEqual(dimensiones,[0,0,203,360]);assert.equal(blob.type,'image/jpeg');
});
