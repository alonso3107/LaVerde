"""Autoprueba CPU sin rostros, sin red, sin acceso a la cámara o a PostgreSQL."""
from pathlib import Path
from dataclasses import asdict
import json
import platform
import sys
import cv2
import numpy as np
from .modelos import ModelosOpenCV
from .pipeline import Pipeline


def main():
    raiz = Path(__file__).resolve().parents[3]
    modelos = ModelosOpenCV(raiz / '.runtime/facial/modelos', raiz / 'vision/recursos.lock.json')
    ok, datos = cv2.imencode('.jpg', np.zeros((360, 640, 3), dtype=np.uint8))
    if not ok:
        raise RuntimeError('No se pudo crear el fixture JPEG')
    resultado = Pipeline(modelos).analizar(datos.tobytes())
    print(json.dumps({'prueba': 'imagen_sintetica_negra_sin_personas',
                      'python': platform.python_version(), 'arquitectura': platform.machine(),
                      'opencv': cv2.__version__, 'numpy': np.__version__,
                      'resultado': asdict(resultado), 'calibracion': 'pendiente',
                      'identificacion_real': 'no_evaluada'}, ensure_ascii=False, indent=2))
    return 0 if resultado.motivo == 'sin_rostro' else 1


if __name__ == '__main__':
    sys.exit(main())
