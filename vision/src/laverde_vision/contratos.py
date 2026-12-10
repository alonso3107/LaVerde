from dataclasses import dataclass, field
from math import isfinite
import re


@dataclass(frozen=True)
class Configuracion:
    max_bytes: int = 512 * 1024
    ancho_max: int = 640
    alto_max: int = 360
    # Ningún valor publicado por un modelo se presenta como calibración local.
    lado_rostro_minimo: int | None = None
    umbral_identidad: float | None = None
    margen_identidad: float | None = None
    nitidez_minima: float | None = None
    luz_minima: float | None = None
    luz_maxima: float | None = None
    inclinacion_max_grados: float | None = None
    asimetria_nariz_maxima: float | None = None
    version_calibracion: str | None = None

    def __post_init__(self):
        if any(type(v) is not int or v <= 0 for v in (self.max_bytes, self.ancho_max, self.alto_max)):
            raise ValueError('Límites de imagen inválidos')
        if self.lado_rostro_minimo is not None and (type(self.lado_rostro_minimo) is not int or self.lado_rostro_minimo <= 0):
            raise ValueError('Tamaño de rostro inválido')
        for value, minimo, maximo in [(self.umbral_identidad, -1, 1), (self.margen_identidad, 0, 2),
                (self.nitidez_minima, 0, 1e9), (self.luz_minima, 0, 255), (self.luz_maxima, 0, 255),
                (self.inclinacion_max_grados, 0, 90), (self.asimetria_nariz_maxima, 0, 2)]:
            if value is not None and (type(value) not in (int, float) or not isfinite(value) or not minimo <= value <= maximo):
                raise ValueError('Umbral o margen inválido')
        if self.luz_minima is not None and self.luz_maxima is not None and self.luz_minima >= self.luz_maxima:
            raise ValueError('Intervalo de luz inválido')
        if self.version_calibracion is not None and (not isinstance(self.version_calibracion, str) or
                not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', self.version_calibracion)):
            raise ValueError('Versión de calibración inválida')


@dataclass(frozen=True)
class Resultado:
    estado: str
    motivo: str
    identidad: str | None = None
    similitud: float | None = None
    centro_x: float | None = None
    tiempos_ms: dict[str, float] = field(default_factory=dict)
