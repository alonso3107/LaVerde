// Prueba local: una cámara y una imagen en memoria. Sin red ni almacenamiento.
export function crearCaptura({ video, lienzo, imagen, alEstado,
  medios = globalThis.navigator?.mediaDevices, seguro = globalThis.isSecureContext }) {
  let flujo = null;
  let generacion = 0;
  let pendiente = false;
  let destruida = false;
  const notificar = (estado, mensaje, error = false) => alEstado({ estado, mensaje, error });
  const liberar = stream => stream?.getTracks().forEach(track => track.stop());

  function detener(mensaje = 'Cámara detenida. La imagen de prueba se ha descartado.') {
    generacion++;
    pendiente = false;
    liberar(flujo);
    flujo = null;
    video.srcObject = null;
    imagen.removeAttribute('src');
    imagen.hidden = true;
    lienzo.width = 0;
    lienzo.height = 0;
    if (!destruida) notificar('detenida', mensaje);
  }

  async function iniciar() {
    if (destruida || pendiente || flujo) return;
    if (!seguro || !medios?.getUserMedia) {
      notificar('error', 'La cámara requiere HTTPS confiable y un navegador compatible. Abra esta página en Chrome.', true);
      return;
    }
    const intento = ++generacion;
    pendiente = true;
    notificar('solicitando', 'Esperando permiso de cámara. Puede cancelar con Detener cámara.');
    try {
      const nuevo = await medios.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 360 } },
      });
      // Un permiso puede resolverse después de salir, cancelar o bloquear el teléfono.
      if (intento !== generacion || destruida) { liberar(nuevo); return; }
      flujo = nuevo;
      nuevo.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
        if (flujo === nuevo) detener('La cámara dejó de estar disponible. Pulse Activar cámara para reintentar.');
      }, { once: true }));
      video.srcObject = nuevo;
      video.muted = true;
      await video.play();
      if (intento !== generacion || destruida) return;
      pendiente = false;
      notificar('activa', 'Cámara activa. Encuadre un objeto para hacer la prueba.');
    } catch (error) {
      if (intento !== generacion || destruida) return;
      detener();
      const mensajes = {
        NotAllowedError: 'Permiso de cámara denegado. Revise el permiso de cámara de este sitio en Chrome y vuelva a activar.',
        NotFoundError: 'No se encontró una cámara disponible en este dispositivo.',
        NotReadableError: 'No se pudo abrir la cámara. Cierre otras aplicaciones que la estén utilizando y reintente.',
        OverconstrainedError: 'La cámara no admite la configuración solicitada en este dispositivo.',
        AbortError: 'La apertura de la cámara se interrumpió. Puede reintentar.',
      };
      notificar('error', mensajes[error.name] ?? 'No se pudo iniciar el video. Detenga la cámara y vuelva a intentar.', true);
    }
  }

  function capturar() {
    if (!flujo || pendiente || destruida) return null;
    const { videoWidth: ancho, videoHeight: alto } = video;
    if (video.readyState < 2 || !ancho || !alto) {
      notificar('activa', 'Todavía no hay una imagen disponible. Espere un momento y vuelva a capturar.');
      return null;
    }
    const escala = Math.min(1, 640 / ancho, 360 / alto);
    lienzo.width = Math.max(1, Math.round(ancho * escala));
    lienzo.height = Math.max(1, Math.round(alto * escala));
    try {
      const contexto = lienzo.getContext('2d');
      if (!contexto) throw new Error('Canvas no disponible');
      contexto.drawImage(video, 0, 0, lienzo.width, lienzo.height);
      imagen.src = lienzo.toDataURL('image/jpeg', 0.8);
      imagen.hidden = false;
      notificar('activa', `Imagen de prueba: ${lienzo.width} × ${lienzo.height} píxeles. Permanece solo en este dispositivo.`);
      return { ancho: lienzo.width, alto: lienzo.height };
    } catch {
      notificar('activa', 'No se pudo obtener la imagen. La cámara sigue abierta; puede reintentar.', true);
      return null;
    }
  }

  notificar('detenida', 'Cámara detenida. Actívela cuando esté listo para probar.');
  return { iniciar, detener, capturar, destruir() { detener(); destruida = true; } };
}
