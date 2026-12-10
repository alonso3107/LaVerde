import { h } from './ui.mjs';

// SVG oficiales de Tabler 3.34.1, servidos localmente. Licencia junto a los archivos.
export function icono(nombre, clase = '') {
  return h('img', { src: `/img/iconos/${nombre}.svg`, alt: '', width: '22', height: '22',
    'aria-hidden': 'true', clase: `icono ${clase}`.trim() });
}
