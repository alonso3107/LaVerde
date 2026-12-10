import { api } from '../api.mjs';
import { reemplazar, ROLES_LABORALES, anunciar, avisoError, cargando, encabezado, h, montar } from '../ui.mjs';

// Sirve para abrir una guardia nueva (sin id) o completar la lista de una existente (con id).
export async function vistaIntegrantes({ id = null, navegar }) {
  let guardiaId = id;
  const error = h('div', { 'aria-live': 'assertive' });
  const nombre = h('input', {
    id: 'nombre-guardia', name: 'nombre', required: true, maxlength: '80',
    value: `Guardia del ${new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeZone: 'America/Lima' }).format(new Date())}`,
  });
  const opciones = h('div', { clase: 'seleccion__opciones' }, cargando('Cargando trabajadores…'));
  const contador = h('span', { 'aria-live': 'polite' });
  const enviar = h('button', { type: 'submit', clase: 'boton boton--principal' }, 'Abrir guardia');
  const marcados = () => [...opciones.querySelectorAll('input:checked')].map(c => c.value);
  const actualizar = () => {
    const n = marcados().length;
    contador.textContent = `${n} de ${opciones.querySelectorAll('input').length} seleccionados`;
    enviar.textContent = guardiaId ? `Guardar lista (${n})` : `Abrir guardia con ${n} personas`;
  };

  async function guardar(evento) {
    evento.preventDefault();
    reemplazar(error);
    const ids = marcados();
    if (!guardiaId && !nombre.value.trim()) {
      nombre.setAttribute('aria-invalid', 'true');
      error.append(h('p', { clase: 'aviso aviso--error' }, 'Escriba un nombre para la guardia.'));
      return;
    }
    if (ids.length === 0) {
      error.append(h('p', { clase: 'aviso aviso--error' }, 'Marque al menos una persona de la lista.'));
      return;
    }
    enviar.disabled = true;
    try {
      if (!guardiaId) {
        guardiaId = (await api('/guardias', { metodo: 'POST', cuerpo: { nombre: nombre.value.trim() } })).id;
      }
      await api(`/guardias/${guardiaId}/integrantes`, { metodo: 'POST', cuerpo: { trabajadorIds: ids } });
      anunciar(`Lista guardada con ${ids.length} personas.`);
      navegar(`#/guardias/${guardiaId}`);
    } catch (fallo) {
      // Si la guardia ya se creó, el reintento solo vuelve a enviar la lista.
      error.append(avisoError(fallo, null));
      actualizar();
    } finally {
      enviar.disabled = false;
    }
  }

  const formulario = h('form', { novalidate: true, onsubmit: guardar },
    !id && h('div', { clase: 'campo campo--corto' }, h('label', { for: 'nombre-guardia' }, 'Nombre de la guardia'), nombre),
    h('fieldset', { clase: 'seleccion' },
      h('legend', {}, 'Personas en la lista de esta guardia'),
      h('div', { clase: 'seleccion__barra' },
        h('button', { type: 'button', clase: 'boton boton--secundario', onclick: () => marcarTodos(true) }, 'Marcar todos'),
        h('button', { type: 'button', clase: 'boton boton--enlace', onclick: () => marcarTodos(false) }, 'Quitar todos'),
        contador),
      opciones),
    error, enviar,
    h('a', { href: id ? `#/guardias/${id}` : '#/guardias', clase: 'boton boton--enlace' }, 'Cancelar'));

  function marcarTodos(valor) {
    for (const casilla of opciones.querySelectorAll('input')) casilla.checked = valor;
    actualizar();
  }

  montar(
    encabezado(id
      ? { antes: 'Completar la ', marcado: 'lista', subtitulo: 'Solo quien figura en la lista puede ingresar.' }
      : { antes: 'Abrir una ', marcado: 'guardia', subtitulo: 'Marque a quienes figuran en la lista. Solo ellos podrán ingresar.' }),
    formulario,
  );

  try {
    const { data } = await api('/trabajadores?limit=50&offset=0');
    reemplazar(opciones, ...data.filter(t => t.activo).map(t => h('label', { clase: 'seleccion__opcion' },
      h('input', { type: 'checkbox', name: 'trabajador', value: t.id, onchange: actualizar }),
      h('span', {}, h('strong', {}, t.nombre), ` · ${ROLES_LABORALES[t.rolLaboral] ?? t.rolLaboral}`))));
    actualizar();
  } catch (fallo) {
    reemplazar(opciones, avisoError(fallo, () => vistaIntegrantes({ id, navegar })));
  }
}
