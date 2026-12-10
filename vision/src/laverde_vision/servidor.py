"""HTTP interno autenticado. No recibe sesiones web, nombres o credenciales de BD."""
import asyncio
import json
import re
import secrets
import os
import stat
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from .motor import RechazoServicio

TOKEN = re.compile(r'[A-Za-z0-9_-]{43,128}')


def leer_token(ruta):
    try:
        fd = os.open(ruta, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as archivo:
            st = os.fstat(archivo.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_mode & 0o077 or st.st_uid != os.getuid() or not 43 <= st.st_size <= 130:
                raise ValueError()
            token = archivo.read(131).decode('ascii').strip()
    except (OSError, ValueError, UnicodeError):
        raise ValueError('El secreto de servicio debe ser un archivo privado válido') from None
    if not TOKEN.fullmatch(token): raise ValueError('Secreto de servicio inválido')
    return token


def crear_app(motor, token):
    if not isinstance(token, str) or not TOKEN.fullmatch(token): raise ValueError('Secreto inválido')
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware('http')
    async def control(request, call_next):
        if request.url.path not in ('/healthz', '/readyz'):
            autorizado = request.headers.get('authorization', '')
            recibido = autorizado.removeprefix('Bearer ')
            if not autorizado.startswith('Bearer ') or not TOKEN.fullmatch(recibido) or not secrets.compare_digest(recibido, token):
                return error(401, 'SERVICIO_NO_AUTORIZADO')
            if 'content-encoding' in request.headers:
                return error(415, 'CODIFICACION_NO_ADMITIDA')
        try:
            response = await call_next(request)
        except Exception:
            # No incluir cuerpo, cabeceras, excepciones o plantillas en respuestas/logs.
            return error(500, 'ERROR_INTERNO')
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response

    def error(status, codigo):
        return JSONResponse({'error': {'codigo': codigo}}, status_code=status,
                            headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})

    async def cuerpo_limitado(request, limite):
        length = request.headers.get('content-length')
        if length is not None and (not length.isascii() or not length.isdecimal()):
            raise RechazoServicio(400, 'LONGITUD_INVALIDA')
        if length and int(length) > limite: raise RechazoServicio(413, 'CUERPO_EXCESIVO')
        contenido = bytearray()
        try:
            async with asyncio.timeout(3):
                async for parte in request.stream():
                    if len(contenido) + len(parte) > limite: raise RechazoServicio(413, 'CUERPO_EXCESIVO')
                    contenido.extend(parte)
        except TimeoutError:
            raise RechazoServicio(408, 'CUERPO_INCOMPLETO') from None
        return bytes(contenido)

    @app.exception_handler(RechazoServicio)
    async def manejar_rechazo(request, exc):
        return error(exc.status, exc.codigo)

    @app.get('/healthz')
    async def healthz():
        return {'estado': 'ok', 'alcance': 'proceso'}

    @app.get('/readyz')
    async def readyz():
        return {'estado': 'listo', 'alcance': 'inferencia',
                'aceptacionFacial': motor.aceptacion_habilitada,
                'registroAutomatico': False, 'pruebaDeVida': 'no_implementada'}

    @app.get('/v1/estado')
    async def estado():
        return {'versionModelos': motor.version_modelos,
                'versionGaleria': motor.version_galeria,
                'versionCalibracion': motor.pipeline.config.version_calibracion,
                'aceptacionFacial': motor.aceptacion_habilitada,
                'pruebaDeVida': 'no_implementada'}

    @app.delete('/v1/capturas/{captura_id}', status_code=204)
    async def detener_captura(captura_id: str):
        await run_in_threadpool(motor.detener_captura, captura_id)
        from fastapi.responses import Response
        return Response(status_code=204)

    @app.put('/v1/galeria')
    async def galeria(request: Request):
        if request.headers.get('content-type', '').lower() != 'application/json':
            return error(415, 'TIPO_NO_ADMITIDO')
        datos = await cuerpo_limitado(request, 16 * 1024)
        try:
            cuerpo = json.loads(datos)
            if not isinstance(cuerpo, dict) or set(cuerpo) != {'version', 'referencias'}: raise ValueError()
        except (ValueError, TypeError, UnicodeError):
            return error(400, 'GALERIA_INVALIDA')
        await run_in_threadpool(motor.cambiar_galeria, cuerpo['version'], cuerpo['referencias'])
        return {'estado': 'cargada', 'version': motor.version_galeria}

    @app.post('/v1/analisis')
    async def analisis(request: Request):
        if request.headers.get('content-type', '').lower() != 'image/jpeg': return error(415, 'TIPO_NO_ADMITIDO')
        captura = request.headers.get('x-lv-captura', '')
        secuencia = request.headers.get('x-lv-secuencia', '')
        if not re.fullmatch(r'[1-9][0-9]{0,9}', secuencia): return error(400, 'SECUENCIA_INVALIDA')
        datos = await cuerpo_limitado(request, motor.pipeline.config.max_bytes)
        resultado = await run_in_threadpool(motor.analizar, captura, int(secuencia), datos)
        return JSONResponse(resultado)

    return app
