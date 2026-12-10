import { api } from '../api.mjs';
import { reemplazar, avisoError, cargando, encabezado, enlaceBoton, fecha, h, montar } from '../ui.mjs';

const POR_PAGINA = 10;

export async function vistaGuardias({ sesion }) {
  const esOperador = sesion.usuario.rol === 'operador_registro';
  const lista = h('ul', { clase: 'lista', 'aria-label': 'Guardias' });
  const pie = h('div', { clase: 'pie-lista' });
  const estado = h('div', {}, cargando('Cargando guardias…'));
  let siguiente = 0;
  let mostradas = 0;

  async function cargar() {
    reemplazar(pie, cargando('Cargando…'));
    try {
      const pagina = await api(`/guardias?limit=${POR_PAGINA}&offset=${siguiente}`);
      reemplazar(estado);
      for (const guardia of pagina.data) {
        lista.append(h('li', { clase: 'fila' },
          h('div', {},
            h('p', { clase: 'fila__nombre' }, h('a', { href: `#/guardias/${guardia.id}` }, guardia.nombre)),
            h('p', { clase: 'fila__detalle' }, `Abierta el ${fecha(guardia.abiertaEn)}`)),
          h('div', { clase: 'fila__acciones' },
            h('span', { clase: `chip chip--${guardia.estado}` }, guardia.estado === 'abierta' ? 'Abierta' : 'Cerrada'),
            enlaceBoton(`#/guardias/${guardia.id}`, 'Ver presencia'))));
      }
      mostradas += pagina.data.length;
      siguiente = pagina.pagination.nextOffset;
      if (mostradas === 0) {
        reemplazar(estado, h('p', { clase: 'vacio' }, esOperador
          ? 'Aún no hay guardias. Abra la primera para empezar a registrar.'
          : 'Aún no hay guardias registradas.'));
      }
      reemplazar(pie, 
        mostradas > 0 && h('span', {}, `Mostrando ${mostradas} ${mostradas === 1 ? 'guardia' : 'guardias'}`),
        siguiente !== null && h('button', { type: 'button', clase: 'boton boton--secundario', onclick: cargar }, 'Cargar más'));
    } catch (error) {
      reemplazar(pie, avisoError(error, cargar));
      reemplazar(estado);
    }
  }

  montar(
    encabezado({
      antes: 'Guardias ', marcado: 'de la mina',
      subtitulo: esOperador
        ? 'Abra una guardia o elija una para registrar ingresos y salidas.'
        : 'Elija una guardia para consultar quién está dentro.',
      acciones: esOperador ? [enlaceBoton('#/camara', 'Probar cámara'), h('a', { href: '#/guardias/nueva', clase: 'boton boton--principal' }, 'Abrir guardia')] : [],
    }),
    estado, lista, pie,
  );
  await cargar();
}
