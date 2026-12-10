import { h, reemplazar } from './ui.mjs';
import { icono } from './iconos.mjs';

export function instalarMarco() {
  const principal = document.getElementById('contenido');
  const cabecera = document.querySelector('.cabecera');
  const compacto = window.matchMedia('(max-width: 50rem)');
  let abierto = false;
  const navegacion = h('nav', { id: 'hotbar-rutas', 'aria-label': 'Panel de guardia' });
  const etiqueta = h('span', { clase: 'hotbar__etiqueta' }, 'Mostrar menú');
  const alternar = h('button', { type: 'button', clase: 'hotbar__alternar',
    'aria-expanded': 'false', 'aria-controls': 'hotbar-rutas', 'aria-label': 'Mostrar menú',
    onclick: () => cambiar(!abierto) }, icono('chevron-right'), etiqueta);
  const salir = h('button', { type: 'button', clase: 'hotbar__salir', 'aria-label': 'Cerrar sesión',
    title: 'Cerrar sesión', onclick: () => document.getElementById('cerrar-sesion').click() },
  icono('logout'), h('span', { clase: 'hotbar__etiqueta' }, 'Cerrar sesión'));
  const barra = h('aside', { clase: 'hotbar', 'aria-label': 'Menú de la aplicación', hidden: true },
    alternar, navegacion, salir);
  const fondo = h('button', { type: 'button', clase: 'fondo-menu', tabindex: '-1',
    'aria-label': 'Cerrar menú', hidden: true, onclick: () => cambiar(false) });
  document.body.insertBefore(fondo, cabecera);
  document.body.insertBefore(barra, cabecera);

  function aplicarModal() {
    const modal = abierto && compacto.matches && !barra.hidden;
    fondo.hidden = !modal;
    principal.inert = modal;
    cabecera.inert = modal;
    if (modal) {
      barra.setAttribute('role', 'dialog');
      barra.setAttribute('aria-modal', 'true');
    } else {
      barra.removeAttribute('role');
      barra.removeAttribute('aria-modal');
    }
  }

  function cambiar(valor, enfocar = true) {
    abierto = valor;
    document.body.dataset.menu = abierto ? 'abierto' : 'plegado';
    alternar.setAttribute('aria-expanded', String(abierto));
    alternar.setAttribute('aria-label', abierto ? 'Contraer menú' : 'Mostrar menú');
    etiqueta.textContent = abierto ? 'Contraer menú' : 'Mostrar menú';
    aplicarModal();
    if (enfocar) alternar.focus();
  }
  compacto.addEventListener('change', aplicarModal);
  barra.addEventListener('keydown', evento => {
    if (evento.key === 'Escape' && abierto) {
      evento.preventDefault(); cambiar(false);
    }
    if (evento.key !== 'Tab' || !abierto || !compacto.matches) return;
    const controles = [...barra.querySelectorAll('button:not([disabled]), a[href]')];
    const primero = controles[0];
    const ultimo = controles.at(-1);
    if (evento.shiftKey && document.activeElement === primero) {
      evento.preventDefault(); ultimo.focus();
    } else if (!evento.shiftKey && document.activeElement === ultimo) {
      evento.preventDefault(); primero.focus();
    }
  });

  return function actualizarMarco(sesion, ruta, guardiaId) {
    barra.hidden = !sesion;
    cambiar(false, false);
    if (!sesion) { reemplazar(navegacion); return; }
    const entradas = [
      ['Guardias', 'list-details', '#/guardias', ['inicio', 'guardias', 'nueva'].includes(ruta.nombre)],
      ['Presencia', 'users', guardiaId && `#/guardias/${guardiaId}`, ['guardia', 'integrantes'].includes(ruta.nombre)],
      ['Bitácora', 'file-text', guardiaId && `#/guardias/${guardiaId}/bitacora`, ruta.nombre === 'bitacora'],
    ];
    if (sesion.usuario.rol === 'operador_registro') {
      entradas.push(['Prueba de cámara', 'circle-check', '#/camara', ruta.nombre === 'camara']);
    }
    reemplazar(navegacion, entradas.map(([nombre, imagen, href, activo]) => {
      const atributos = { clase: 'hotbar__enlace', 'aria-label': nombre,
        title: href ? nombre : 'Elija una guardia para continuar', 'data-etiqueta': nombre };
      if (activo) atributos['aria-current'] = 'page';
      return href
        ? h('a', { ...atributos, href, onclick: () => cambiar(false, false) },
          icono(imagen), h('span', { clase: 'hotbar__etiqueta' }, nombre))
        : h('button', { ...atributos, type: 'button', disabled: true },
          icono(imagen), h('span', { clase: 'hotbar__etiqueta' }, nombre));
    }));
  };
}
