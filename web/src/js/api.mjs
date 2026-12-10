// Cliente de /api/v1. La cookie HttpOnly la gestiona el navegador: este código no la lee ni la guarda.
const ESPERA_MS = 8000;
const oyentesConexion = new Set();

export class ErrorApi extends Error {
  constructor(status, codigo, mensaje) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
  }
}

export function alCambiarConexion(oyente) {
  oyentesConexion.add(oyente);
}

function avisarConexion(ok) {
  for (const oyente of oyentesConexion) oyente(ok);
}

// Mensajes en lenguaje de la guardia; el código técnico queda para los registros.
const MENSAJES = {
  CREDENCIALES_INVALIDAS: 'Usuario o clave incorrectos. Revise ambos y vuelva a intentar.',
  CUENTA_BLOQUEADA_TEMPORALMENTE: 'Hubo demasiados intentos fallidos. Espere 5 minutos y vuelva a intentar.',
  SESION_REQUERIDA: 'Su sesión terminó. Inicie sesión otra vez.',
  PERMISO_INSUFICIENTE: 'Su cuenta solo permite consultar. Pida a un operador que haga este registro.',
  TRANSICION_INVALIDA: 'El estado de esta persona cambió desde otro registro. Se actualizó la lista.',
  TRABAJADOR_NO_INTEGRANTE: 'Esta persona no figura en la lista de la guardia; no puede ingresar.',
  GUARDIA_CERRADA: 'La guardia ya está cerrada.',
  EVENTO_CONFLICTIVO: 'Ya existe un registro con ese identificador y datos distintos. Recargue la página.',
  FECHA_FUERA_DE_RANGO: 'La hora de este equipo no coincide con la del servidor. Revise el reloj del equipo.',
};

export async function api(ruta, { metodo = 'GET', cuerpo } = {}) {
  let respuesta;
  try {
    respuesta = await fetch(`/api/v1${ruta}`, {
      method: metodo,
      credentials: 'same-origin',
      headers: cuerpo === undefined ? {} : { 'Content-Type': 'application/json' },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(ESPERA_MS),
    });
  } catch (error) {
    avisarConexion(false);
    const agotado = error.name === 'TimeoutError';
    throw new ErrorApi(0, agotado ? 'TIEMPO_AGOTADO' : 'SIN_RESPUESTA', agotado
      ? 'El servidor no respondió a tiempo. No se pudo confirmar la operación.'
      : 'No se pudo conectar con el servidor. Revise la conexión y vuelva a intentar.');
  }
  avisarConexion(respuesta.status < 500);
  if (respuesta.status === 204) return null;
  const datos = await respuesta.json().catch(() => null);
  if (!respuesta.ok) {
    const codigo = datos?.error?.codigo ?? 'ERROR';
    if (respuesta.status === 401 && ruta !== '/sesiones') {
      window.dispatchEvent(new CustomEvent('sesion-vencida'));
    }
    const mensaje = MENSAJES[codigo] ?? (respuesta.status >= 500
      ? 'El servidor tuvo un problema. Espere un momento y vuelva a intentar.'
      : datos?.error?.mensaje ?? 'No se pudo completar la operación.');
    throw new ErrorApi(respuesta.status, codigo, mensaje);
  }
  return datos;
}

// Ruta binaria separada, sin ampliar el contrato JSON de la API.
export async function enviarFotograma(capturaId,f) {
  let r;
  try {
    r=await fetch(`/api/v1/facial/capturas/${capturaId}/fotogramas`,{method:'POST',credentials:'same-origin',
      headers:{'Content-Type':'image/jpeg','X-LV-Observacion':f.id,'X-LV-Secuencia':String(f.secuencia),'X-LV-Ocurrido-En':f.ocurridoEn},
      body:f.jpeg,signal:AbortSignal.timeout(ESPERA_MS)});
  }catch{avisarConexion(false);throw new ErrorApi(0,'SIN_RESPUESTA','No llegó la confirmación. Se reintentará la misma imagen una vez.');}
  avisarConexion(r.status<500);const d=await r.json().catch(()=>null);
  if(!r.ok){if(r.status===401)window.dispatchEvent(new CustomEvent('sesion-vencida'));
    throw new ErrorApi(r.status,d?.error?.codigo??'ERROR',d?.error?.mensaje??'El análisis se interrumpió. Reinícielo.');}
  return d;
}
