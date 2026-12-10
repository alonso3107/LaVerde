# Pipeline CPU de reconocimiento facial

**Avance26/10, handoff56:** cincoPNG privadosV01 recibidos; diagnóstico local con una cara y representación128 en5/5 referencias, sin galería activada o calibración. Repositorio Node y migración002 probados en PostgreSQL18.6 aislado:19 regresiones y11 pruebas faciales aprobadas, respaldo/restauración comprobados. Python27 tests aprobados. Fotos/embeddings reales no entraron en esa BD. Las limitaciones actuales se precisan en [guía06](../docs/06_persistencia_facial_y_pruebas.md).

Estado del 26/10/2026: núcleo, filtros de calidad, seguimiento A/B y servicio HTTP interno autenticado implementados y probados en la Mac. Cliente Node y cifrado AES-256-GCM preparados como módulos internos. No está desplegado en Ubuntu ni conectado a la cámara web o a PostgreSQL. Enrolamiento, calibración con voluntarios, persistencia y registro automático pendientes. Handoff55 conserva la evidencia y el siguiente bloque.

El mecanismo principal previsto es la cámara. El sistema manual anterior se conserva como antecedente; no es el objetivo de la nueva demostración.

## Etapas disponibles

1. Validación de cuerpo JPEG y dimensiones de cabecera antes de decodificar.
2. Detección con YuNet 2023mar, con comprobación de cero, una o varias caras.
3. Validación geométrica, tamaño, nitidez por varianza del Laplaciano, iluminación media, inclinación de ojos y asimetría 2D de la nariz. Sus límites deben calibrarse; la asimetría es una heurística, no una estimación 3D de pose.
4. Alineación y representación con SFace 2021dec.
5. Comparación coseno contra un vector por identidad en memoria, con umbral y margen explícitos.
6. Seguimiento aislado por captura: identidad consistente en tres imágenes, origen y destino estables y paso por franja central. A→B propone ingreso; B→A propone salida. Un salto de secuencia, pérdida de identidad, varias caras o intervalo excesivo invalidan la trayectoria.

Estas reglas no implementan prueba de vida. Una foto o un video reproducido pueden engañar al reconocimiento. La respuesta declara `pruebaDeVida: no_implementada` y `registroConfirmado: false`.

El resultado es una propuesta o revisión con un motivo. La similitud no es un porcentaje de certeza. Si falta calibración, galería o calidad suficiente, no se propone identidad. Los resultados no contienen píxeles, vectores, nombres reales o excepciones internas. No hay credenciales de BD, envío a Internet o almacenamiento de capturas durante inferencia.

Los valores de los tests son ficticios. No se exportan a configuración real. El filtro 0.9 de detección YuNet no es el umbral de identidad. `Configuracion()` mantiene los umbrales de identidad y calidad en `None`.

## Entorno aislado comprobado

Python 3.12.14 en Mac ARM64, NumPy 2.2.6 y OpenCV Headless 4.12.0.88. HTTP: FastAPI0.162.0 y Uvicorn0.54.0, con transitivas fijadas por hashes. TestClient utiliza httpx2 2.16.0 como dependencia de pruebas. Las dependencias se instalaron únicamente en `.runtime/facial/venv-cpu`, con wheels oficiales y sin caché de descarga. No se modificó Python global. Linux ARM64 todavía no se ejecutó.

Los dos modelos, 38928942 bytes en conjunto, están en `.runtime/facial/modelos`; la carga verifica tamaños y SHA-256. Las licencias MIT de YuNet y Apache 2.0 de SFace se conservan junto a los modelos. `recursos.lock.json` contiene fuentes y huellas; no descarga durante inferencia. No se eligió automáticamente el modelo YuNet 2026may publicado en el repositorio: se conserva 2023mar, conforme al plan y al adaptador OpenCV4.

Desde `ProyectoFinal`, ejecutar sin VM:

```bash
PYTHONPATH=prototipo/vision/src prototipo/.runtime/facial/venv-cpu/bin/python -m unittest discover -s prototipo/vision/tests -v

PYTHONPATH=prototipo/vision/src prototipo/.runtime/facial/venv-cpu/bin/python -m laverde_vision

# Ensayo TCP real, puerto efímero; sustituir node por su ruta si no está en PATH.
PYTHONPATH=prototipo/vision/src prototipo/.runtime/facial/venv-cpu/bin/python prototipo/vision/herramientas/probar_http_local.py --node "$(command -v node)"
```

La autoprueba usa una imagen negra generada en memoria. Demuestra carga e inferencia; no mide reconocimiento de personas. El tiempo que imprime pertenece a esa ejecución sintética y no es una latencia de registro.

## Preparación reproducible

`herramientas/preparar_recursos.py` consulta PyPI y OpenCV oficiales, verifica modelos contra sus SHA-256 y obtiene sus licencias. Necesita acceso a Internet y se ejecuta antes de la exposición. El entorno se crea con Python3.12 y se instalan solamente los dos paquetes del lock usando `--require-hashes --no-deps --only-binary :all:`. El lock incluye Mac y Linux ARM64. No instalar otra distribución de OpenCV en el mismo entorno.

Preparación de HTTP en el mismo entorno, desde esta carpeta: `uv pip install --python ../.runtime/facial/venv-cpu/bin/python --require-hashes --only-binary :all: --no-cache -r requirements-http.lock.txt`. Para pruebas se instala `requirements-test.lock.txt`. Se conservan por separado del lock CPU. No instalar herramientas de prueba en la futura imagen de ejecución.

## Contrato HTTP interno

`GET /healthz` informa vida del proceso; `/readyz` informa inferencia disponible y aceptación bloqueada o habilitada según galería/configuración. Un200 de readiness no demuestra registro automático. La API Node ya ofrece rutas autenticadas de captura y consulta, probadas localmente con PostgreSQL aislado. Ubuntu conserva su versión anterior.

`POST /v1/analisis`: `Content-Type: image/jpeg`, token Bearer de servicio, UUID en `X-LV-Captura` y entero en `X-LV-Secuencia`. Límite512KiB,640×360, recepción máxima3s. Máximo3 imágenes/s por captura y una inferencia global simultánea, sin cola de inferencias. Hasta8 capturas, con expiración de120s. Un reenvío de la última secuencia con el mismo JPEG devuelve la respuesta guardada; cambiar el JPEG manteniendo la secuencia devuelve409. El historial de reintentos es RAM y no reemplaza idempotencia transaccional en PostgreSQL.

`PUT /v1/galeria`: exclusivo del cliente interno con token; JSON≤16KiB con `version` y `referencias`, hasta3 UUID de perfil con128 números cada uno. No existe lectura HTTP de embeddings. Cambiar la galería elimina las trayectorias anteriores. La galería inicial está vacía. El transporte comprobado es HTTP sobre loopback, sin acceso desde Android; aislamiento/TLS del despliegue se verificará antes de habilitar otra red.

`ModelosOpenCV` modifica el tamaño de su detector. `Motor` usa un candado sin espera para serializar inferencias. El servicio corre con un proceso, sin reload; escalar workers requerirá otro diseño de estado. El límite16KiB de nginx permanece intacto: aún no se habilitó recepción de JPEG pública.

## Arranque local explícito

Desde `ProyectoFinal`, generar una vez un token privado sin sobrescribir uno existente:

```bash
prototipo/.runtime/facial/venv-cpu/bin/python - <<'PY'
from pathlib import Path
import os, secrets
p = Path('prototipo/.runtime/facial/secretos')
p.mkdir(mode=0o700, exist_ok=True)
fd = os.open(p / 'vision.token', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
with os.fdopen(fd, 'w') as f:
    f.write(secrets.token_urlsafe(32))
print('Token privado preparado; no compartir su contenido.')
PY

PYTHONPATH=prototipo/vision/src prototipo/.runtime/facial/venv-cpu/bin/python -m laverde_vision.servir --token-file prototipo/.runtime/facial/secretos/vision.token
```

Sin configuración privada calibrada, no acepta identidades. No copiar valores ficticios de tests. Detener conCtrl+C. Este arranque requiere además configurar la API con el mismo archivo de token. El acceso Android de la nueva integración aún debe comprobarse en el destino. La prueba TCP genera su propio token ficticio y se detiene sola; sus temporales privados se envían después a la Papelera. Las fotos originales de enrolamiento necesitarán preparación privada antes de entrar por esta ruta.

## Protección de plantillas

`api/src/vision/plantillas.mjs` cifra128 float32 con AES-256-GCM; nonce aleatorio de12bytes y etiqueta16bytes. La autenticación vincula perfil, versión de galería, huella de modelo e identificador de clave. Una clave binaria de32bytes se leerá de archivo privado externo a BD/ZIP. Aún no se ha creado una clave de aplicación ni almacenado una plantilla real. Las pruebas solo usan vectores ficticios.

El cliente interno y Python necesitan vectores descifrados en RAM para comparar. No se promete borrado verificable de todas las copias en memoria de JavaScript/Python. No guardar fotos o vectores en logs; no devolverlos al navegador. Sin BD vectorial ni pgvector, confirmado de nuevo por Alonso el26/10.

## Pendientes

Activación/retirada operativa de galería y perfiles, resolución humana de revisión y reproductor de vídeo; comprobación física Android de la nueva integración; enrolamiento y calibración con material separado; contenedor ARM64 y recursos; evaluación independiente con desconocidos y suplantación. AWS/k3s después del flujo local. Mantener el volumen y el sistema anterior hasta comprobar recuperación.

El hardware de la mina, la energía nocturna, la fiabilidad con EPP y la adopción real necesitan evaluación específica. Este avance no habilita accesos físicos o decisiones de seguridad minera.

## Integración del 27 de octubre

Ver ../docs/07_integracion_captura_facial.md. Se añadieron estado autenticado y cierre de trayectoria, rutas públicas de captura y observaciones y registro transaccional con validaciones. Se comprobaron 29 pruebas Python y siete casos TCP reales. La integración real de Node, Python y PostgreSQL se probó con una imagen negra, sin activar perfiles reales. El bloque inmediato continúa solo con V01.
