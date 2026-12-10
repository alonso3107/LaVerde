// Una fuente, una solicitud pendiente y ningún almacenamiento de imágenes.
export function crearEnvioCapturas({abrir,enviar,cerrar,obtenerFotograma,alEstado,
  programar=(f,ms)=>setTimeout(f,ms),cancelar=clearTimeout,ahora=()=>new Date().toISOString()}) {
  let generacion=0,captura=null,timer=null,ocupado=false;
  const informar=(estado,mensaje,extra={})=>alEstado({estado,mensaje,...extra});
  function detener(mensaje='Análisis detenido. La cámara puede seguir mostrando la vista previa.') {
    generacion++;if(timer!==null)cancelar(timer);timer=null;
    const anterior=captura;captura=null;
    if(anterior)Promise.resolve(cerrar(anterior.id)).catch(()=>{});
    informar('detenido',mensaje);
  }
  async function iniciar(contexto) {
    if(ocupado || captura)return;
    const g=++generacion;ocupado=true;informar('conectando','Comprobando guardia y analizador…');
    try {
      const c=await abrir(contexto);
      if(g!==generacion){await cerrar(c.id).catch(()=>{});return;}
      captura=c;let secuencia=0;
      informar('activo',c.registroAutomatico?'Análisis activo. Solo un cruce válido puede confirmar un registro.':'Diagnóstico activo. Sin galería y calibración no se registran movimientos.',{captura:c});
      async function paso() {
        if(g!==generacion || !captura)return;
        try {
          const jpeg=await obtenerFotograma();
          if(g!==generacion)return;
          if(!jpeg)throw new Error('No hay una imagen de cámara disponible. Active la cámara y vuelva a intentar.');
          const f={id:crypto.randomUUID(),secuencia:++secuencia,ocurridoEn:ahora(),jpeg};
          let respuesta;
          for(let intento=0;intento<2;intento++){
            try {respuesta=await enviar(c.id,f);break;}
            catch(e){if(g!==generacion)return;if(intento || !(e.status===0 || e.status>=500))throw e;}
          }
          if(g!==generacion)return;
          informar('activo',c.registroAutomatico?'Análisis activo.':'Diagnóstico activo, registro automático bloqueado.',{captura:c,observacion:respuesta});
          // El intervalo comienza al terminar la respuesta, no se forma una cola de fotogramas.
          timer=programar(paso,400);
        }catch(e){if(g===generacion){detener();informar('error',e.message||'No se pudo confirmar el análisis. Consulte la bitácora antes de reintentar.');}}
      }
      await paso();
    }catch(e){if(g===generacion){captura=null;informar('error',e.message||'No se pudo iniciar el análisis.');}}
    finally{ocupado=false;}
  }
  return {iniciar,detener};
}

export function fotogramaJpeg(video,lienzo) {
  if(video.readyState<2 || !video.videoWidth || !video.videoHeight || !video.srcObject)return Promise.resolve(null);
  const escala=Math.min(1,640/video.videoWidth,360/video.videoHeight);
  lienzo.width=Math.max(1,Math.round(video.videoWidth*escala));lienzo.height=Math.max(1,Math.round(video.videoHeight*escala));
  const ctx=lienzo.getContext('2d');if(!ctx)return Promise.resolve(null);
  ctx.drawImage(video,0,0,lienzo.width,lienzo.height); // Sin reflejo, mismas coordenadas que Python.
  return new Promise(resolve=>lienzo.toBlob(blob=>resolve(blob&&blob.size<=524288?blob:null),'image/jpeg',.8));
}
