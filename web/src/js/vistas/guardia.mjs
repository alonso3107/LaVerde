import { api } from '../api.mjs';
import { ROLES_LABORALES, anunciar, avisoError, cargando, encabezado, enlaceBoton, fecha, h, hora, montar, reemplazar } from '../ui.mjs';
import { icono } from '../iconos.mjs';

const buscarTexto = valor => valor.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');

export async function vistaGuardia({ id, sesion }) {
  const esOperador = sesion.usuario.rol === 'operador_registro';
  const dentroCifra = h('strong', { clase: 'resumen__cifra cifra' }, '…');
  const fueraCifra = h('strong', { clase: 'resumen__cifra cifra' }, '…');
  const estadoGuardia = h('span', { clase: 'chip' }, 'Cargando');
  const resumen = h('section', { clase: 'resumen', 'aria-label': 'Resumen de presencia', 'aria-live': 'polite' },
    h('div', { clase: 'resumen__dato resumen__dato--dentro' }, icono('users'),
      h('div', {}, dentroCifra, h('span', {}, 'personas dentro'))),
    h('div', { clase: 'resumen__dato' }, icono('users'),
      h('div', {}, fueraCifra, h('span', {}, 'personas fuera'))));
  const cuerpo = h('tbody', { role: 'rowgroup' });
  const estado = h('div', {}, cargando('Cargando presencia…'));
  const resultados = h('p', { clase: 'personas__resultados', role: 'status' });
  const sinCoincidencias = h('p', { clase: 'vacio', hidden: true }, 'No hay personas que coincidan con la búsqueda.');
  const buscador = h('input', { id: 'buscar', type: 'search', autocomplete: 'off', placeholder: 'Buscar por nombre',
    'aria-describedby': 'personas-total', oninput: filtrar });
  const total = h('p', { id: 'personas-total', clase: 'personas__total' }, 'Cargando personas…');
  const tabla = h('table', { clase: 'tabla tabla-presencia', role: 'table' },
    h('caption', { clase: 'visualmente-oculto' }, 'Personas de la guardia y su presencia actual'),
    h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' },
      h('th', { scope: 'col', id: 'presencia-numero', clase: 'col-numero' }, '#'),
      h('th', { scope: 'col', id: 'presencia-persona' }, 'Persona'),
      h('th', { scope: 'col', id: 'presencia-rol', clase: 'col-rol' }, 'Rol'),
      h('th', { scope: 'col', id: 'presencia-estado' }, 'Estado'),
      esOperador && h('th', { scope: 'col', id: 'presencia-accion' }, 'Acción'))), cuerpo);
  const panel = h('section', { clase: 'personas superficie', 'aria-labelledby': 'personas-titulo' },
    h('div', { clase: 'personas__cabecera' },
      h('div', {}, h('h2', { id: 'personas-titulo' }, 'Personas de la guardia'), total),
      h('div', { clase: 'campo buscador' },
        h('label', { for: 'buscar', clase: 'visualmente-oculto' }, 'Buscar por nombre'),
        h('div', { clase: 'buscador__entrada' }, icono('search'), buscador))),
    h('div', { clase: 'tabla-contenedor presencia-contenedor' }, tabla), sinCoincidencias, resultados);
  const pendientes = new Map();
  let guardia;
  let dispositivoId;
  let personas = [];

  function filtrar() {
    const texto = buscarTexto(buscador.value.trim());
    let visibles = 0;
    for (const fila of cuerpo.children) {
      fila.hidden = texto !== '' && !fila.dataset.nombre.includes(texto);
      if (!fila.hidden) visibles++;
    }
    sinCoincidencias.hidden = personas.length === 0 || visibles > 0;
    resultados.textContent = texto ? `${visibles} de ${personas.length} personas coinciden` : '';
  }

  function pintarConteo() {
    const dentro = personas.filter(p => p.estado === 'dentro').length;
    dentroCifra.textContent = String(dentro);
    fueraCifra.textContent = String(personas.length - dentro);
    total.textContent = `${personas.length} ${personas.length === 1 ? 'persona' : 'personas'} · Datos ficticios`;
  }

  function filaPersona(persona, indice, modo = 'normal', mensaje = null) {
    const dentro = persona.estado === 'dentro';
    const tipo = dentro ? 'salida' : 'ingreso';
    const acciones = [];
    if (esOperador && guardia.estado === 'abierta') {
      if (modo === 'confirmar' || modo === 'reintentar') {
        acciones.push(
          h('button', { type: 'button', clase: 'boton boton--confirmar', onclick: () => registrar(persona) },
            modo === 'reintentar' ? 'Reintentar' : `Confirmar ${tipo}`),
          h('button', { type: 'button', clase: 'boton boton--secundario', onclick: () => reemplazarFila(persona) }, 'Cancelar'));
      } else if (modo === 'enviando') {
        acciones.push(h('button', { type: 'button', clase: 'boton', disabled: true, 'aria-busy': 'true' }, 'Registrando…'));
      } else {
        acciones.push(h('button', { type: 'button', clase: 'boton boton--registro', disabled: !dispositivoId,
          'aria-label': `Registrar ${tipo} de ${persona.nombre}`, onclick: () => reemplazarFila(persona, 'confirmar') },
        dentro ? 'Registrar salida' : 'Registrar ingreso'));
      }
    }
    const rol = ROLES_LABORALES[persona.rolLaboral] ?? persona.rolLaboral;
    const fila = h('tr', { role: 'row', clase: dentro ? 'persona persona--dentro' : 'persona',
      'data-nombre': buscarTexto(persona.nombre), 'data-trabajador': persona.trabajadorId },
      h('td', { role: 'cell', headers: 'presencia-numero', clase: 'col-numero cifra' }, String(indice + 1).padStart(2, '0')),
      h('td', { role: 'cell', headers: 'presencia-persona', clase: 'persona__nombre' },
        h('strong', {}, persona.nombre), h('span', { clase: 'persona__rol-movil' }, rol),
        persona.ultimoEventoId && h('small', {}, `Último registro: ${hora(persona.actualizadoEn)}`)),
      h('td', { role: 'cell', headers: 'presencia-rol', clase: 'col-rol' }, rol),
      h('td', { role: 'cell', headers: 'presencia-estado', clase: 'persona__estado' },
        h('span', { clase: `chip chip--${persona.estado}` }, dentro ? 'Dentro' : 'Fuera')),
      esOperador && h('td', { role: 'cell', headers: 'presencia-accion', clase: 'persona__accion' },
        h('div', { clase: 'persona__botones' }, acciones),
        modo === 'confirmar' && h('p', { clase: 'persona__confirmacion' }, `¿Confirma el ${tipo} de ${persona.nombre}?`), mensaje));
    return fila;
  }

  function reemplazarFila(persona, modo, mensaje) {
    const actual = cuerpo.querySelector(`[data-trabajador="${persona.trabajadorId}"]`);
    const nueva = filaPersona(persona, personas.indexOf(persona), modo, mensaje);
    actual.replaceWith(nueva);
    nueva.querySelector('button:not([disabled])')?.focus();
    filtrar();
  }

  async function registrar(persona) {
    const tipo = persona.estado === 'dentro' ? 'salida' : 'ingreso';
    const clave = `${persona.trabajadorId}:${tipo}`;
    if (!pendientes.has(clave)) pendientes.set(clave, { id: crypto.randomUUID(), ocurridoEn: new Date().toISOString() });
    const { id: eventoId, ocurridoEn } = pendientes.get(clave);
    reemplazarFila(persona, 'enviando');
    try {
      const evento = await api('/eventos', { metodo: 'POST',
        cuerpo: { id: eventoId, guardiaId: id, trabajadorId: persona.trabajadorId, dispositivoId, tipo, ocurridoEn } });
      pendientes.delete(clave);
      persona.estado = tipo === 'ingreso' ? 'dentro' : 'fuera';
      persona.ultimoEventoId = evento.id;
      persona.actualizadoEn = evento.recibidoEn;
      reemplazarFila(persona); pintarConteo();
      anunciar(`${tipo === 'ingreso' ? 'Ingreso' : 'Salida'} registrado: ${persona.nombre}, ${hora(evento.recibidoEn)}.`);
    } catch (error) {
      if (error.status === 409 && error.codigo === 'TRANSICION_INVALIDA') {
        pendientes.delete(clave); anunciar(error.message); await cargar(); return;
      }
      if (error.status >= 400 && error.status < 500) pendientes.delete(clave);
      reemplazarFila(persona, error.status === 0 || error.status >= 500 ? 'reintentar' : 'normal', avisoError(error, null));
    }
  }

  async function cargar() {
    try {
      const [datosGuardia, presencia, dispositivos] = await Promise.all([
        api(`/guardias/${id}`), api(`/guardias/${id}/presencia`), api('/dispositivos?limit=1&offset=0')]);
      guardia = datosGuardia; personas = presencia.data; dispositivoId = dispositivos.data[0]?.id;
      estadoGuardia.textContent = guardia.estado === 'abierta' ? 'Abierta' : 'Cerrada';
      estadoGuardia.className = `chip chip--${guardia.estado}`;
      document.getElementById('subtitulo-guardia').textContent = `${guardia.nombre} · ${fecha(guardia.abiertaEn)}`;
      reemplazar(estado,
        !dispositivoId && h('p', { clase: 'aviso aviso--atencion' }, 'No hay un dispositivo de registro activo.'),
        !esOperador && h('p', { clase: 'aviso aviso--info' }, icono('info-circle'), 'Modo consulta. Los registros los realiza el operador.'),
        personas.length === 0 && h('div', { clase: 'vacio' }, h('p', {}, 'Esta guardia aún no tiene personas en la lista.'),
          esOperador && enlaceBoton(`#/guardias/${id}/integrantes`, 'Completar la lista', false)));
      reemplazar(cuerpo, personas.map((persona, indice) => filaPersona(persona, indice)));
      pintarConteo(); filtrar();
    } catch (error) { reemplazar(estado, avisoError(error, cargar)); }
  }

  const cabecera = encabezado({ antes: 'Presencia de la ', marcado: 'guardia', subtitulo: 'Cargando guardia…',
    acciones: [estadoGuardia, enlaceBoton(`#/guardias/${id}/bitacora`, 'Ver bitácora'),enlaceBoton(`#/guardias/${id}/observaciones`,'Observaciones de cámara'),esOperador&&enlaceBoton('#/camara','Abrir cámara')] });
  cabecera.querySelector('.encabezado-vista__subtitulo').id = 'subtitulo-guardia';
  montar(cabecera, resumen, estado, panel);
  await cargar();
}
