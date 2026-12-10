import { api, enviarFotograma } from '../api.mjs';
import { crearEnvioCapturas, fotogramaJpeg } from '../envio-capturas.mjs';
import { crearCaptura } from '../captura.mjs';
import { h, montar, encabezado, enlaceBoton } from '../ui.mjs';

const indicacionesCalidad = Object.freeze({
  asimetria_excesiva: 'Mire de frente a la cámara al desplazarse. Evite girar la cabeza de perfil.',
  puntos_faciales_invalidos: 'Encuadre el rostro completo y deje visibles los ojos, la nariz y la boca.',
  nitidez_insuficiente: 'Muévase más despacio y mantenga fija la cámara.',
  rostro_insuficiente: 'Acérquese un poco sin cortar el rostro en el encuadre.',
  iluminacion_insuficiente: 'Ilumine el rostro de frente y evite el contraluz.',
  iluminacion_excesiva: 'Evite la luz directa sobre el rostro.',
  inclinacion_excesiva: 'Mantenga la cabeza erguida y la cámara a la altura de los ojos.',
  transicion_invalida: 'Revise la presencia en la guardia. El ingreso y la salida deben alternarse.',
});

function textoDeOrientacion(observacion) {
  if (observacion.registroConfirmado) return 'Puede continuar con el siguiente cruce.';
  if (observacion.resultadoRegistro === 'revision') {
    return indicacionesCalidad[observacion.motivoRegistro] ?? 'Observación para revisión. Consulte la bitácora.';
  }
  if (observacion.nombrePropuesto) {
    return 'Rostro reconocido. Complete el desplazamiento lateral manteniendo la mirada al frente.';
  }
  return 'Esperando una trayectoria válida.';
}

export function vistaCamara({ sesion }) {
  if (sesion?.usuario?.rol !== 'operador_registro') return () => {};
  let envio=null,camaraActiva=false,vigente=true;
  const video = h('video', { autoplay: true, playsinline: true, muted: true,
    'aria-label': 'Vista previa de la cámara', clase: 'captura__video' });
  const imagen = h('img', { alt: 'Última imagen de prueba, conservada solo en memoria', hidden: true });
  const lienzo = document.createElement('canvas');
  const estado = h('p', { role: 'status', 'aria-live': 'polite', clase: 'captura__estado' });
  const activar = h('button', { type: 'button', clase: 'boton boton--principal', id: 'camara-activar' }, 'Activar cámara');
  const capturar = h('button', { type: 'button', clase: 'boton boton--secundario', id: 'camara-capturar', disabled: true }, 'Capturar prueba');
  const detener = h('button', { type: 'button', clase: 'boton boton--secundario', id: 'camara-detener', disabled: true }, 'Detener cámara');
  const resultado = h('figure', { clase: 'captura__resultado' }, imagen,
    h('figcaption', {}, 'La captura se reemplaza al tomar otra y se descarta al detener la cámara.'));
  const panel = h('section', { clase: 'captura superficie', 'aria-label': 'Prueba de cámara' },
    h('div', { clase: 'captura__visor' }, video),
    h('div', { clase: 'captura__controles' }, activar, capturar, detener), estado, resultado);
  const guardias=h('select',{id:'analisis-guardia','aria-label':'Guardia para el análisis'});
  const dispositivos=h('select',{id:'analisis-dispositivo','aria-label':'Dispositivo de captura'});
  const cargar=h('button',{type:'button',clase:'boton boton--secundario'},'Cargar guardias');
  const analizar=h('button',{type:'button',id:'analisis-iniciar',clase:'boton boton--principal',disabled:true},'Iniciar análisis');
  const parar=h('button',{type:'button',id:'analisis-detener',clase:'boton boton--secundario',disabled:true},'Detener análisis');
  const estadoAnalisis=h('p',{role:'status','aria-live':'polite'},'Active la cámara y seleccione la guardia para analizar.');
  const observacion=h('p',{role:'status','aria-live':'polite',id:'analisis-observacion'});
  const ultimoMovimiento=h('p',{role:'status','aria-live':'polite',hidden:true});
  const analizador=h('section',{clase:'captura superficie','aria-label':'Análisis facial'},
    h('h2',{},'Análisis de cámara'),
    h('p',{},'Las imágenes se envían al servidor para analizarlas y no se guardan como fotografías. Esta versión no detecta de forma fiable fotos o pantallas de suplantación.'),
    cargar,h('div',{clase:'captura__seleccion'},
      h('div',{clase:'campo'},h('label',{for:'analisis-guardia'},'Guardia abierta'),guardias),
      h('div',{clase:'campo'},h('label',{for:'analisis-dispositivo'},'Dispositivo'),dispositivos)),
    h('div',{clase:'captura__controles'},analizar,parar),estadoAnalisis,observacion,ultimoMovimiento);
  cargar.addEventListener('click',async()=>{
    cargar.disabled=true;
    try{
      const [gs,ds]=await Promise.all([api('/guardias?limit=50&offset=0'),api('/dispositivos?limit=50&offset=0')]);
      if(!vigente)return;
      guardias.replaceChildren(...gs.data.filter(g=>g.estado==='abierta').map(g=>h('option',{value:g.id},g.nombre)));
      dispositivos.replaceChildren(...ds.data.filter(d=>d.activo).map(d=>h('option',{value:d.id},d.descripcion)));
      analizar.disabled=!camaraActiva||!guardias.value||!dispositivos.value;
      estadoAnalisis.textContent=guardias.value&&dispositivos.value?'Guardia y dispositivo preparados.':'No hay guardia abierta o dispositivo activo.';
    }catch(e){if(vigente)estadoAnalisis.textContent=e.message;}
    finally{if(vigente)cargar.disabled=false;}
  });
  const control = crearCaptura({ video, lienzo, imagen, alEstado: ({ estado: fase, mensaje, error }) => {
    camaraActiva=fase==='activa';
    if(!camaraActiva)envio?.detener();
    analizar.disabled=!camaraActiva||!guardias.value||!dispositivos.value;
    panel.dataset.estado = fase;
    estado.textContent = mensaje;
    estado.classList.toggle('captura__estado--error', error);
    activar.disabled = fase === 'activa' || fase === 'solicitando';
    capturar.disabled = fase !== 'activa';
    detener.disabled = fase !== 'activa' && fase !== 'solicitando';
    resultado.hidden = imagen.hidden;
  } });
  envio=crearEnvioCapturas({
    abrir:c=>api('/facial/capturas',{metodo:'POST',cuerpo:{...c,fuente:'vivo'}}),
    enviar:enviarFotograma,
    cerrar:id=>fetch(`/api/v1/facial/capturas/${id}`,{method:'DELETE',credentials:'same-origin',keepalive:true}),
    obtenerFotograma:()=>fotogramaJpeg(video,lienzo),
    alEstado:({estado:fase,mensaje,observacion:r})=>{
      if(!vigente)return;
      const activa=fase==='activo'||fase==='conectando';
      analizar.disabled=activa||!camaraActiva||!guardias.value||!dispositivos.value;
      parar.disabled=!activa;cargar.disabled=activa;guardias.disabled=activa;dispositivos.disabled=activa;
      estadoAnalisis.textContent=mensaje;
      if (r) {
        const orientacion=textoDeOrientacion(r);
        if (observacion.textContent !== orientacion) observacion.textContent=orientacion;
        if (r.registroConfirmado) {
          const movimiento=r.tipoCruce==='ingreso'?'Ingreso':'Salida';
          ultimoMovimiento.textContent=`${movimiento} confirmado: ${r.nombrePropuesto}.`;
          ultimoMovimiento.hidden=false;
        }
      }
    },
  });
  analizar.addEventListener('click',()=>{
    observacion.textContent='';
    ultimoMovimiento.hidden=true;
    ultimoMovimiento.textContent='';
    envio.iniciar({guardiaId:guardias.value,dispositivoId:dispositivos.value});
  });
  parar.addEventListener('click',()=>envio.detener());
  activar.addEventListener('click', control.iniciar);
  capturar.addEventListener('click', control.capturar);
  detener.addEventListener('click', () => control.detener());
  const alOcultar = () => { if (document.hidden) control.detener('Cámara detenida al ocultar la página. Actívela para continuar.'); };
  const alSalir = () => control.detener();
  document.addEventListener('visibilitychange', alOcultar);
  window.addEventListener('pagehide', alSalir);
  montar(encabezado({ antes: 'Prueba de ', marcado: 'cámara',
    subtitulo: 'Active la cámara, seleccione una guardia y compruebe el análisis.',
    acciones: [enlaceBoton('#/guardias', 'Volver a guardias')] }),
  h('p', { clase: 'aviso' }, 'Capturar prueba conserva la imagen solo en este dispositivo. Iniciar análisis la envía al servidor; el registro permanece bloqueado sin galería y calibración válidas.'),
  panel,analizador);
  return () => {
    vigente=false;envio.detener();
    document.removeEventListener('visibilitychange', alOcultar);
    window.removeEventListener('pagehide', alSalir);
    control.destruir();
  };
}
