// Construye nodos con textContent: ningún dato del servidor se interpreta como HTML.
export function h(etiqueta, atributos = {}, ...hijos) {
  const nodo = document.createElement(etiqueta);
  for (const [clave, valor] of Object.entries(atributos)) {
    if (valor === false || valor === null || valor === undefined) continue;
    if (clave.startsWith('on')) nodo.addEventListener(clave.slice(2).toLowerCase(), valor);
    else if (clave === 'clase') nodo.className = valor;
    else nodo.setAttribute(clave, valor === true ? '' : valor);
  }
  for (const hijo of hijosValidos(hijos)) {
    nodo.append(hijo instanceof Node ? hijo : document.createTextNode(String(hijo)));
  }
  return nodo;
}

// replaceChildren convierte booleanos en texto. Un único filtro también conserva el cero.
export function hijosValidos(hijos) {
  return hijos.flat(Infinity).filter(hijo => hijo !== null && hijo !== undefined && typeof hijo !== 'boolean');
}

export function reemplazar(nodo, ...hijos) {
  nodo.replaceChildren(...hijosValidos(hijos));
}

const formatoFecha = new Intl.DateTimeFormat('es-PE', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Lima',
});
const formatoHora = new Intl.DateTimeFormat('es-PE', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Lima',
});

export const fecha = valor => (valor ? formatoFecha.format(new Date(valor)) : '');
export const hora = valor => (valor ? formatoHora.format(new Date(valor)) : '');

export const ROLES_LABORALES = {
  capataz: 'Capataz', perforista: 'Perforista', ayudante: 'Ayudante', winchero: 'Winchero', carrero: 'Carrero',
};
export const ROLES_CUENTA = { operador_registro: 'Operador de registro', lector_tablero: 'Lector' };

let temporizadorAnuncio;
export function anunciar(texto) {
  const zona = document.getElementById('anuncio');
  clearTimeout(temporizadorAnuncio);
  zona.textContent = texto;
  temporizadorAnuncio = setTimeout(() => { zona.textContent = ''; }, 6000);
}

// Al cambiar de vista, el foco va al título para que lectores de pantalla y teclado se orienten.
export function montar(...nodos) {
  const principal = document.getElementById('contenido');
  reemplazar(principal, nodos);
  const titulo = principal.querySelector('h1');
  if (titulo) {
    titulo.setAttribute('tabindex', '-1');
    titulo.focus({ preventScroll: false });
  }
}

export function titulo(antes, marcado, despues = '') {
  return h('h1', {}, antes, h('span', { clase: 'marca-pincel' }, marcado), despues);
}

export function encabezado({ antes, marcado, despues, subtitulo, acciones = [] }) {
  return h('header', { clase: 'encabezado-vista' },
    titulo(antes, marcado, despues),
    subtitulo && h('p', { clase: 'encabezado-vista__subtitulo' }, subtitulo),
    acciones.length > 0 && h('div', { clase: 'encabezado-vista__acciones' }, acciones));
}

export const cargando = texto => h('p', { clase: 'estado-carga', role: 'status' }, texto);

export function avisoError(error, reintentar) {
  return h('div', { clase: 'aviso aviso--error', role: 'alert' },
    h('div', {}, h('p', {}, error.message),
      reintentar && h('button', { type: 'button', clase: 'boton boton--enlace', onclick: reintentar }, 'Reintentar')));
}

export function enlaceBoton(href, texto, secundario = true) {
  return h('a', { href, clase: secundario ? 'boton boton--secundario' : 'boton' }, texto);
}
