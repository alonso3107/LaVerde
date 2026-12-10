import { api } from '../api.mjs';
import { h,montar,encabezado,enlaceBoton,reemplazar,fecha,avisoError } from '../ui.mjs';

export async function vistaObservaciones({id}) {
  let offset=0;const limit=10;
  const lista=h('div',{clase:'lista-guardias','aria-live':'polite'});
  const anterior=h('button',{type:'button',clase:'boton boton--secundario'},'Anterior');
  const siguiente=h('button',{type:'button',clase:'boton boton--secundario'},'Siguiente');
  const estado=h('p',{role:'status'});
  async function cargar(){
    anterior.disabled=true;siguiente.disabled=true;
    try {
      const p=await api(`/facial/observaciones?guardiaId=${id}&limit=${limit}&offset=${offset}`);
      reemplazar(lista,p.data.length?p.data.map(o=>h('article',{clase:'superficie guardia-tarjeta'},
        h('h2',{},o.registroConfirmado?'Movimiento confirmado':'Observación para revisión'),
        h('p',{},o.nombrePropuesto??'Sin identidad confirmada'),
        h('p',{},`${fecha(o.recibidaEn)} · ${o.tipoCruce??'Sin cruce confirmado'}`),
        h('p',{},o.registroConfirmado?'El movimiento se guardó en la bitácora.':'No se cambió la presencia. La resolución humana todavía no está habilitada.'))):h('p',{},'No hay observaciones en esta página.'));
      estado.textContent=`Mostrando ${p.data.length} observaciones. El análisis puede estar detenido; esta lista conserva los resultados guardados.`;
      anterior.disabled=offset===0;siguiente.disabled=p.pagination.nextOffset===null;
    }catch(e){reemplazar(lista,avisoError(e,cargar));}
  }
  anterior.addEventListener('click',()=>{offset=Math.max(0,offset-limit);cargar();});
  siguiente.addEventListener('click',()=>{offset+=limit;cargar();});
  montar(encabezado({antes:'Observaciones de la ',marcado:'cámara',subtitulo:'Consulte registros y casos que requieren revisión.',acciones:[enlaceBoton(`#/guardias/${id}`,'Ver presencia'),enlaceBoton(`#/guardias/${id}/bitacora`,'Ver bitácora')]}),estado,lista,h('div',{clase:'captura__controles'},anterior,siguiente));
  await cargar();
}
