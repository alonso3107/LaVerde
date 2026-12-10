import { api } from '../api.mjs';
import { reemplazar, anunciar, h, montar } from '../ui.mjs';

const flecha = () => h('img', { src: '/img/flecha.svg', alt: '', width: '22', height: '22', 'aria-hidden': 'true' });

export function vistaInicio({ alIniciar, motivo }) {
  const error = h('div', { clase: 'acceso__error', 'aria-live': 'assertive' });
  const errorUsuario = h('p', { id: 'usuario-error', clase: 'acceso__campo-error', 'aria-live': 'polite' });
  const errorClave = h('p', { id: 'clave-error', clase: 'acceso__campo-error', 'aria-live': 'polite' });
  const usuario = h('input', {
    id: 'usuario', name: 'usuario', autocomplete: 'username', required: true, maxlength: '32',
    autocapitalize: 'none', spellcheck: 'false', placeholder: 'Ej.: operador',
    'aria-describedby': 'usuario-ayuda usuario-error',
  });
  const clave = h('input', {
    id: 'clave', name: 'clave', type: 'password', autocomplete: 'current-password',
    required: true, minlength: '12', maxlength: '256', placeholder: 'Escribe tu clave',
    'aria-describedby': 'clave-ayuda clave-error',
  });
  const mostrar = h('button', {
    type: 'button', clase: 'acceso__mostrar', 'aria-controls': 'clave',
    'aria-label': 'Mostrar clave', 'aria-pressed': 'false',
    onclick: () => {
      const visible = clave.type === 'password';
      clave.type = visible ? 'text' : 'password';
      mostrar.textContent = visible ? 'Ocultar' : 'Mostrar';
      mostrar.setAttribute('aria-label', visible ? 'Ocultar clave' : 'Mostrar clave');
      mostrar.setAttribute('aria-pressed', String(visible));
    },
  }, 'Mostrar');
  const textoEnviar = h('span', {}, 'Entrar a la guardia');
  const enviar = h('button', { type: 'submit', clase: 'boton acceso__enviar' }, textoEnviar, flecha());

  for (const [campo, aviso] of [[usuario, errorUsuario], [clave, errorClave]]) {
    campo.addEventListener('input', () => {
      campo.removeAttribute('aria-invalid');
      aviso.textContent = '';
      reemplazar(error);
    });
  }

  async function iniciar(evento) {
    evento.preventDefault();
    if (enviar.disabled) return;
    reemplazar(error);
    errorUsuario.textContent = '';
    errorClave.textContent = '';
    for (const campo of [usuario, clave]) campo.removeAttribute('aria-invalid');
    if (!usuario.value.trim()) errorUsuario.textContent = 'Escribe tu usuario para continuar.';
    if (!clave.value) errorClave.textContent = 'Escribe tu clave para continuar.';
    else if (clave.value.length < 12) errorClave.textContent = 'La clave debe tener al menos 12 caracteres.';
    for (const [campo, aviso] of [[usuario, errorUsuario], [clave, errorClave]]) {
      if (aviso.textContent) campo.setAttribute('aria-invalid', 'true');
    }
    const primerInvalido = [usuario, clave].find(campo => campo.hasAttribute('aria-invalid'));
    if (primerInvalido) { primerInvalido.focus(); return; }

    enviar.disabled = true;
    enviar.setAttribute('aria-busy', 'true');
    textoEnviar.textContent = 'Iniciando sesión…';
    try {
      const sesion = await api('/sesiones', {
        metodo: 'POST', cuerpo: { usuario: usuario.value.trim(), clave: clave.value },
      });
      clave.value = '';
      anunciar(`Sesión iniciada como ${sesion.usuario.usuario}.`);
      alIniciar(sesion);
    } catch (fallo) {
      error.append(h('p', { clase: 'aviso aviso--error', role: 'alert' }, fallo.message));
      clave.value = '';
      clave.focus();
    } finally {
      enviar.disabled = false;
      enviar.removeAttribute('aria-busy');
      textoEnviar.textContent = 'Entrar a la guardia';
    }
  }

  const tituloAyuda = h('h2', { id: 'titulo-ayuda', tabindex: '-1' },
    'Cómo ', h('span', { clase: 'subrayado-pincel' }, 'funciona'));
  const tituloAcceso = h('h1', { id: 'titulo-acceso', tabindex: '-1' }, 'Inicia sesión');
  const tituloPortada = h('h1', { id: 'hero-titulo', clase: 'hero__titulo', tabindex: '-1' },
    h('span', { clase: 'hero__linea' }, 'Nadie entra'),
    h('span', { clase: 'hero__linea' }, 'sin estar en ', h('span', { clase: 'marca-pincel' }, 'la lista')));
  const pasos = [
    ['Prepara la guardia', 'El operador abre la guardia y elige a sus integrantes.'],
    ['Registra cada movimiento', 'Confirma cada ingreso y salida desde bocamina.'],
    ['Consulta la presencia', 'Revisa quién sigue dentro y los registros de la bitácora.'],
  ];

  const portada = h('section', {
    clase: 'hero pantalla', id: 'pantalla-portada', 'aria-labelledby': 'hero-titulo',
    'aria-roledescription': 'diapositiva',
  },
    h('div', { clase: 'hero__texto' }, tituloPortada,
      h('p', { clase: 'hero__subtitulo' },
        'Registro de ingresos y salidas de la guardia en bocamina para Minera La Verde.'),
      h('div', { clase: 'hero__acciones' },
        h('button', { type: 'button', clase: 'boton hero__principal', onclick: () => abrir('acceso') },
          'Iniciar sesión', flecha()),
        h('button', { type: 'button', clase: 'boton hero__secundario', onclick: () => abrir('acceso', 'guia') },
          'Cómo funciona'))),
    h('picture', { clase: 'hero__media', 'aria-hidden': 'true' },
      h('img', {
        clase: 'hero__escena', alt: '', width: '1536', height: '1024', decoding: 'async', fetchpriority: 'high',
        src: '/img/hero-casco-1536.webp',
        srcset: '/img/hero-casco-768.webp 768w, /img/hero-casco-1536.webp 1536w', sizes: '100vw',
      })),
    h('p', { clase: 'hero__nota' }, 'Escena conceptual generada con IA.'));

  const formulario = h('section', { clase: 'acceso__formulario', id: 'panel-formulario', 'aria-labelledby': 'titulo-acceso' },
    tituloAcceso,
    h('p', { clase: 'acceso__intro' }, 'Usa tu cuenta para registrar o consultar la guardia.'),
    motivo && h('p', { clase: 'aviso aviso--atencion' }, motivo), error,
    h('form', { novalidate: true, onsubmit: iniciar, 'aria-labelledby': 'titulo-acceso' },
      h('div', { clase: 'acceso__campo' },
        h('label', { for: 'usuario' }, 'Usuario'), usuario,
        h('p', { id: 'usuario-ayuda', clase: 'acceso__ayuda-campo' }, 'Hasta 32 caracteres. Usa la cuenta asignada.'), errorUsuario),
      h('div', { clase: 'acceso__campo' },
        h('label', { for: 'clave' }, 'Clave'),
        h('div', { clase: 'acceso__clave' }, clave, mostrar),
        h('p', { id: 'clave-ayuda', clase: 'acceso__ayuda-campo' }, 'De 12 a 256 caracteres. Respeta mayúsculas y minúsculas.'), errorClave),
      enviar,
      h('p', { clase: 'acceso__bloqueo' }, 'Después de 5 intentos fallidos, espera 5 minutos.')));
  const guia = h('aside', { clase: 'ayuda', id: 'panel-guia', 'aria-labelledby': 'titulo-ayuda' },
    tituloAyuda,
    h('ol', { clase: 'ayuda__pasos', role: 'list' }, pasos.map(([titulo, descripcion]) =>
      h('li', {}, h('h3', {}, titulo), h('p', {}, descripcion)))),
    h('p', { clase: 'ayuda__alcance' },
      'Prototipo con datos ficticios. Sin autorización de disparo ni operación sin conexión.'));

  const elegirFormulario = h('button', { type: 'button', 'aria-controls': 'panel-formulario', 'aria-pressed': 'true',
    onclick: () => abrir('acceso', 'formulario') }, 'Iniciar sesión');
  const elegirGuia = h('button', { type: 'button', 'aria-controls': 'panel-guia', 'aria-pressed': 'false',
    onclick: () => abrir('acceso', 'guia') }, 'Cómo funciona');
  const acceso = h('section', { clase: 'acceso pantalla', id: 'pantalla-acceso', hidden: true,
    'aria-label': 'Acceso y guía del registro de guardia', 'aria-roledescription': 'diapositiva' },
    h('nav', { clase: 'acceso__selector', 'aria-label': 'Formulario y guía' }, elegirFormulario, elegirGuia),
    h('div', { clase: 'acceso__rejilla' }, formulario, guia));
  const irPortada = h('button', { type: 'button', 'aria-controls': 'pantalla-portada', 'aria-current': 'step',
    onclick: () => abrir('portada') }, 'Portada');
  const irAcceso = h('button', { type: 'button', 'aria-controls': 'pantalla-acceso',
    onclick: () => abrir('acceso') }, 'Acceso');
  const estado = h('p', { clase: 'visualmente-oculto', role: 'status', 'aria-live': 'polite' });
  const pantallas = h('div', { clase: 'pantallas', 'data-pantalla': 'portada', 'data-seccion': 'formulario' },
    h('div', { clase: 'pantallas__escenario' }, portada, acceso),
    h('nav', { clase: 'pantallas__navegacion', 'aria-label': 'Pantallas del acceso' }, irPortada, irAcceso), estado);

  function seccion(nombre) {
    pantallas.dataset.seccion = nombre;
    elegirFormulario.setAttribute('aria-pressed', String(nombre === 'formulario'));
    elegirGuia.setAttribute('aria-pressed', String(nombre === 'guia'));
  }
  function abrir(nombre, parte = 'formulario', enfocar = true) {
    const esPortada = nombre === 'portada';
    portada.hidden = !esPortada;
    acceso.hidden = esPortada;
    pantallas.dataset.pantalla = nombre;
    seccion(parte);
    for (const boton of [irPortada, irAcceso]) boton.removeAttribute('aria-current');
    (esPortada ? irPortada : irAcceso).setAttribute('aria-current', 'step');
    if (esPortada) {
      clave.value = '';
      clave.type = 'password';
      mostrar.textContent = 'Mostrar';
      mostrar.setAttribute('aria-label', 'Mostrar clave');
      mostrar.setAttribute('aria-pressed', 'false');
    }
    estado.textContent = esPortada ? 'Portada' : (parte === 'guia' ? 'Cómo funciona' : 'Acceso');
    if (enfocar) (esPortada ? tituloPortada : (parte === 'guia' ? tituloAyuda : tituloAcceso)).focus({ preventScroll: true });
  }
  // Al reducir el ancho, conservar la sección donde estaba el foco.
  formulario.addEventListener('focusin', () => seccion('formulario'));
  guia.addEventListener('focusin', () => seccion('guia'));
  pantallas.addEventListener('keydown', evento => {
    if (evento.key === 'Escape' && !acceso.hidden) { evento.preventDefault(); abrir('portada'); }
  });
  montar(pantallas);
  abrir(motivo ? 'acceso' : 'portada');
}
