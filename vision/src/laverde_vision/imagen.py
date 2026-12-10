import cv2
import numpy as np
from .contratos import Configuracion


def dimensiones_jpeg(datos: bytes) -> tuple[int, int]:
    """Leer dimensiones antes de asignar la matriz de píxeles."""
    if not isinstance(datos, bytes) or datos[:2] != b'\xff\xd8':
        raise ValueError('JPEG requerido')
    pos = 2
    while pos < len(datos):
        if datos[pos] != 0xff:
            raise ValueError('Cabecera JPEG inválida')
        while pos < len(datos) and datos[pos] == 0xff:
            pos += 1
        if pos >= len(datos):
            break
        marca = datos[pos]
        pos += 1
        if marca in (0xda, 0xd9):
            break
        if marca in (0x01, 0xd8) or 0xd0 <= marca <= 0xd7:
            continue
        if pos + 2 > len(datos):
            break
        largo = int.from_bytes(datos[pos:pos + 2], 'big')
        if largo < 2 or pos + largo > len(datos):
            raise ValueError('Segmento JPEG truncado')
        if marca in (0xc0, 0xc1, 0xc2):
            if largo < 8:
                raise ValueError('Dimensiones JPEG truncadas')
            alto = int.from_bytes(datos[pos + 3:pos + 5], 'big')
            ancho = int.from_bytes(datos[pos + 5:pos + 7], 'big')
            if min(alto, ancho) <= 0:
                raise ValueError('Dimensiones JPEG inválidas')
            return ancho, alto
        pos += largo
    raise ValueError('JPEG sin cabecera de dimensiones admitida')


def decodificar(datos: bytes, config: Configuracion):
    if not isinstance(datos, bytes) or not 0 < len(datos) <= config.max_bytes:
        raise ValueError('Tamaño de cuerpo inválido')
    ancho, alto = dimensiones_jpeg(datos)
    if ancho > config.ancho_max or alto > config.alto_max:
        raise ValueError('Resolución fuera del límite')
    imagen = cv2.imdecode(np.frombuffer(datos, dtype=np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if imagen is None or imagen.shape[:2] != (alto, ancho):
        raise ValueError('JPEG no decodificable o dimensiones incompatibles')
    return imagen
