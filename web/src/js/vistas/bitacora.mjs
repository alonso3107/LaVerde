import { api } from '../api.mjs';
import { reemplazar, avisoError, cargando, encabezado, enlaceBoton, h, hora, montar } from '../ui.mjs';

const POR_PAGINA = 10;

export async function vistaBitacora({ id }) {
  const cuerpo = h('tbody');
  const tabla = h('div', { clase: 'tabla-contenedor', hidden: true, tabindex: '0', role: 'region', 'aria-label': 'Registros de la guardia; desplazamiento horizontal si es necesario' },
    h('table', { clase: 'tabla' },
      h('caption', { clase: 'visualmente-oculto' }, 'Registros de la guardia en orden de llegada'),
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, 'Recibido'), h('th', { scope: 'col' }, 'Persona'),
        h('th', { scope: 'col' }, 'Registro'), h('th', { scope: 'col' }, 'Hora del equipo'))),
      cuerpo));
  const pie = h('div', { clase: 'pie-lista' }, cargando('Cargando bitácora…'));
  const vacio = h('div');
  let siguiente = 0;
  let mostrados = 0;

  async function cargar() {
    reemplazar(pie, cargando('Cargando…'));
    try {
      const pagina = await api(`/bitacora?guardiaId=${id}&limit=${POR_PAGINA}&offset=${siguiente}`);
      for (const evento of pagina.data) {
        cuerpo.append(h('tr', {},
          h('td', {}, hora(evento.recibidoEn)), h('td', {}, evento.trabajadorNombre),
          h('td', {}, evento.tipo === 'ingreso' ? 'Ingreso' : 'Salida'), h('td', {}, hora(evento.ocurridoEn))));
      }
      mostrados += pagina.data.length;
      siguiente = pagina.pagination.nextOffset;
      tabla.hidden = mostrados === 0;
      reemplazar(vacio, mostrados === 0 && h('p', { clase: 'vacio' }, 'Todavía no hay registros en esta guardia.'));
      reemplazar(pie, 
        mostrados > 0 && h('span', {}, `Mostrando ${mostrados} ${mostrados === 1 ? 'registro' : 'registros'}`),
        siguiente !== null && h('button', { type: 'button', clase: 'boton boton--secundario', onclick: cargar }, 'Cargar más'));
    } catch (error) {
      reemplazar(pie, avisoError(error, cargar));
    }
  }

  montar(
    h('nav', { clase: 'migas', 'aria-label': 'Ruta' },
      h('a', { href: '#/guardias' }, 'Guardias'), ' › ', h('a', { href: `#/guardias/${id}` }, 'Presencia'), ' › Bitácora'),
    encabezado({
      antes: 'Bitácora de la ', marcado: 'guardia',
      subtitulo: 'Cada ingreso y salida queda registrado. Nada se borra: un error se corrige con un registro nuevo.',
      acciones: [enlaceBoton(`#/guardias/${id}`, 'Volver a presencia')],
    }),
    vacio, tabla, pie,
  );
  await cargar();
}
