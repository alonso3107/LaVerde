import { icono } from './iconos.mjs';
import { instalarMarco } from './marco.mjs';
import { alCambiarConexion, api } from './api.mjs';
import { resolverRuta } from './rutas.mjs';
import { ROLES_CUENTA, reemplazar, anunciar, encabezado, enlaceBoton, h, montar } from './ui.mjs';
import { vistaInicio } from './vistas/inicio.mjs';
import { vistaGuardias } from './vistas/guardias.mjs';
import { vistaIntegrantes } from './vistas/integrantes.mjs';
import { vistaGuardia } from './vistas/guardia.mjs';
import { vistaBitacora } from './vistas/bitacora.mjs';
import { vistaObservaciones } from './vistas/observaciones.mjs';
import { vistaCamara } from './vistas/camara.mjs';

const actualizarMarco = instalarMarco();
let guardiaActiva = null;
let sesion = null;
let motivoSalida = null;
let liberarVista = () => {};
const barraSesion = document.getElementById('sesion');
const conexion = h('span', { clase: 'conexion conexion--ok', role: 'status' }, icono('circle-check'), 'Servidor conectado');
barraSesion.prepend(conexion);

alCambiarConexion(ok => {
  conexion.className = `conexion conexion--${ok ? 'ok' : 'sin-respuesta'}`;
  reemplazar(conexion, icono(ok ? 'circle-check' : 'info-circle'), ok ? 'Servidor conectado' : 'Servidor sin respuesta');
});

function navegar(hash) {
  if (location.hash === hash) mostrar();
  else location.hash = hash;
}

function pintarSesion() {
  barraSesion.hidden = !sesion;
  document.getElementById('sesion-usuario').textContent = sesion
    ? `${sesion.usuario.usuario} · ${sesion.usuario.rol === 'operador_registro' ? 'Operador' : (ROLES_CUENTA[sesion.usuario.rol] ?? sesion.usuario.rol)}` : '';
}

async function mostrar() {
  liberarVista();
  liberarVista = () => {};
  document.body.dataset.vista = sesion ? 'aplicacion' : 'inicio';
  const ruta = resolverRuta(location.hash);
  if (ruta.id) guardiaActiva = ruta.id;
  actualizarMarco(sesion, ruta, guardiaActiva);
  if (!sesion) {
    if (ruta.nombre !== 'inicio') {
      history.replaceState(null, '', '#/');
    }
    vistaInicio({
      motivo: motivoSalida,
      alIniciar: nueva => { sesion = nueva; motivoSalida = null; pintarSesion(); navegar('#/guardias'); },
    });
    return;
  }
  const esOperador = sesion.usuario.rol === 'operador_registro';
  switch (ruta.nombre) {
    case 'observaciones':
      await vistaObservaciones({id:ruta.id});
      return;
    case 'camara':
      if (!esOperador) return navegar('#/guardias');
      liberarVista = vistaCamara({ sesion });
      return;
    case 'inicio':
    case 'guardias':
      if (ruta.nombre === 'inicio') history.replaceState(null, '', '#/guardias');
      return vistaGuardias({ sesion });
    case 'nueva':
    case 'integrantes':
      if (!esOperador) return navegar('#/guardias');
      return vistaIntegrantes({ id: ruta.id, navegar });
    case 'guardia':
      return vistaGuardia({ id: ruta.id, sesion });
    case 'bitacora':
      return vistaBitacora({ id: ruta.id });
    default:
      return montar(encabezado({
        antes: 'Página no ', marcado: 'encontrada',
        subtitulo: 'La dirección no corresponde a ninguna pantalla.',
        acciones: [enlaceBoton('#/guardias', 'Ir a guardias', false)],
      }));
  }
}

document.getElementById('cerrar-sesion').addEventListener('click', async () => {
  liberarVista();
  liberarVista = () => {};
  try {
    await api('/sesiones/actual', { metodo: 'DELETE' });
    anunciar('Sesión cerrada.');
  } catch {
    anunciar('No se pudo confirmar el cierre en el servidor; la sesión vencerá sola.');
  }
  sesion = null;
  guardiaActiva = null;
  pintarSesion();
  navegar('#/');
});

window.addEventListener('sesion-vencida', () => {
  if (!sesion) return;
  sesion = null;
  guardiaActiva = null;
  motivoSalida = 'Su sesión terminó. Inicie sesión otra vez para continuar.';
  pintarSesion();
  navegar('#/');
});

window.addEventListener('hashchange', mostrar);

try {
  sesion = await api('/sesiones/actual');
} catch (error) {
  if (error.status !== 401) {
    montar(h('div', { clase: 'aviso aviso--error', role: 'alert' }, h('p', {}, error.message)));
  }
}
pintarSesion();
if (sesion || document.querySelector('#contenido .estado-carga')) await mostrar();
