"""Orquestación serial y estado acotado. Galería RAM; sin persistencia o acceso a BD."""
from dataclasses import asdict, dataclass
from hashlib import sha256
from threading import Lock
from time import monotonic
from uuid import UUID
from copy import deepcopy
import re
import numpy as np
from .comparacion import normalizar
from .seguimiento import ConfiguracionCruce, Seguimiento


class RechazoServicio(Exception):
    def __init__(self, status, codigo):
        self.status, self.codigo = status, codigo
        super().__init__(codigo)


@dataclass
class SesionTemporal:
    seguimiento: Seguimiento
    ultimo: float
    secuencia: int = 0
    huella: str | None = None
    respuesta: dict | None = None


class Motor:
    def __init__(self, pipeline, cruce=None, *, reloj=monotonic, max_sesiones=8, ttl_s=120,
                 version_modelos='no_especificada'):
        self.pipeline = pipeline
        self.cruce = cruce or ConfiguracionCruce()
        self.reloj, self.max_sesiones, self.ttl_s = reloj, max_sesiones, ttl_s
        if type(max_sesiones) is not int or not 1 <= max_sesiones <= 32 or not 1 <= ttl_s <= 600:
            raise ValueError('Límites de sesión inválidos')
        self.candado = Lock()
        self.sesiones = {}
        self.galeria = {}
        self.version_galeria = None
        self.version_modelos = version_modelos

    @property
    def aceptacion_habilitada(self):
        c = self.pipeline.config
        return bool(self.galeria and self.cruce.preparada and c.version_calibracion and all(v is not None for v in (
            c.lado_rostro_minimo, c.umbral_identidad, c.margen_identidad, c.nitidez_minima,
            c.luz_minima, c.luz_maxima, c.inclinacion_max_grados, c.asimetria_nariz_maxima)))

    def cambiar_galeria(self, version, referencias):
        if not isinstance(version, str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', version):
            raise RechazoServicio(400, 'GALERIA_INVALIDA')
        if not isinstance(referencias, dict) or not 1 <= len(referencias) <= 3:
            raise RechazoServicio(400, 'GALERIA_INVALIDA')
        nueva = {}
        try:
            for perfil, vector in referencias.items():
                if str(UUID(perfil)) != perfil: raise ValueError('ID no canónico')
                if not isinstance(vector, list) or len(vector) != 128 or any(type(x) not in (float, int) for x in vector):
                    raise ValueError('Representación inválida')
                v = normalizar(vector).copy(); v.flags.writeable = False
                nueva[perfil] = v
        except (ValueError, TypeError, AttributeError, OverflowError):
            raise RechazoServicio(400, 'GALERIA_INVALIDA') from None
        if not self.candado.acquire(blocking=False): raise RechazoServicio(503, 'ANALIZADOR_OCUPADO')
        try:
            if version == self.version_galeria:
                if set(nueva) == set(self.galeria) and all(np.array_equal(v,self.galeria[k]) for k,v in nueva.items()):
                    return
                raise RechazoServicio(409, 'VERSION_GALERIA_CONFLICTIVA')
            self.galeria, self.version_galeria = nueva, version
            self.sesiones.clear()  # Ninguna trayectoria puede mezclar versiones.
        finally:
            self.candado.release()

    def detener_captura(self, captura_id):
        try:
            if str(UUID(captura_id)) != captura_id: raise ValueError()
        except (ValueError, AttributeError):
            raise RechazoServicio(400, 'CAPTURA_INVALIDA') from None
        if not self.candado.acquire(blocking=False): raise RechazoServicio(503, 'ANALIZADOR_OCUPADO')
        try:
            self.sesiones.pop(captura_id, None)
        finally:
            self.candado.release()

    def analizar(self, captura_id, secuencia, datos):
        try:
            if not isinstance(captura_id, str) or str(UUID(captura_id)) != captura_id: raise ValueError()
        except (ValueError, AttributeError):
            raise RechazoServicio(400, 'CAPTURA_INVALIDA') from None
        if type(secuencia) is not int or not 1 <= secuencia <= 1_000_000_000:
            raise RechazoServicio(400, 'SECUENCIA_INVALIDA')
        if not isinstance(datos, bytes) or not 0 < len(datos) <= self.pipeline.config.max_bytes:
            raise RechazoServicio(413, 'IMAGEN_FUERA_DE_LIMITE')
        # Se toma antes de invocar modelos mutables; no hay cola de trabajo ilimitada.
        if not self.candado.acquire(blocking=False): raise RechazoServicio(503, 'ANALIZADOR_OCUPADO')
        try:
            ahora = self.reloj()
            for key in list(self.sesiones):
                if ahora - self.sesiones[key].ultimo > self.ttl_s: del self.sesiones[key]
            sesion = self.sesiones.get(captura_id)
            if sesion is None:
                if secuencia != 1: raise RechazoServicio(409, 'CAPTURA_NO_VIGENTE')
                if len(self.sesiones) >= self.max_sesiones: raise RechazoServicio(429, 'LIMITE_CAPTURAS')
                sesion = SesionTemporal(Seguimiento(captura_id, self.cruce), ahora)
                self.sesiones[captura_id] = sesion
            huella = sha256(datos).hexdigest()
            if secuencia == sesion.secuencia:
                if huella != sesion.huella: raise RechazoServicio(409, 'SECUENCIA_CONFLICTIVA')
                return deepcopy(sesion.respuesta)
            if secuencia < sesion.secuencia: raise RechazoServicio(409, 'SECUENCIA_ANTIGUA')
            if sesion.secuencia and ahora - sesion.ultimo < 1 / 3:
                raise RechazoServicio(429, 'CADENCIA_EXCEDIDA')
            resultado = self.pipeline.analizar(datos, self.galeria)
            if resultado.motivo == 'imagen_invalida': raise RechazoServicio(400, 'IMAGEN_INVALIDA')
            if resultado.motivo == 'fallo_analizador': raise RechazoServicio(503, 'FALLO_ANALIZADOR')
            decision = sesion.seguimiento.actualizar(resultado, secuencia, ahora)
            respuesta = {'analisis': asdict(resultado), **decision,
                         'versionModelos': self.version_modelos,
                         'versionGaleria': self.version_galeria,
                         'versionCalibracion': self.pipeline.config.version_calibracion,
                         'registroConfirmado': False, 'pruebaDeVida': 'no_implementada'}
            sesion.secuencia, sesion.ultimo, sesion.huella = secuencia, ahora, huella
            sesion.respuesta = deepcopy(respuesta)
            return respuesta
        except RechazoServicio:
            # Una falla técnica no permite unir la trayectoria anterior con la siguiente imagen.
            if captura_id in self.sesiones: self.sesiones[captura_id].seguimiento.reiniciar()
            raise
        finally:
            self.candado.release()
