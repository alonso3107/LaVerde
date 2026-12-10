from time import perf_counter
import numpy as np
from .contratos import Configuracion, Resultado
from .imagen import decodificar
from .comparacion import comparar
from .calidad import evaluar_calidad


class Pipeline:
    """Etapas inyectables. Sin nombres reales, persistencia, red o registros de imágenes."""
    def __init__(self, modelos, config: Configuracion | None = None):
        self.modelos = modelos
        self.config = config or Configuracion()

    def analizar(self, datos: bytes, galeria=None) -> Resultado:
        tiempos = {}

        def etapa(nombre, funcion):
            inicio = perf_counter()
            try:
                return funcion()
            finally:
                tiempos[nombre] = (perf_counter() - inicio) * 1000

        def salida(motivo, identidad=None, similitud=None, centro=None):
            return Resultado('propuesta' if identidad else 'revision', motivo, identidad, similitud, centro, dict(tiempos))

        try:
            imagen = etapa('validacion', lambda: decodificar(datos, self.config))
        except ValueError:
            return salida('imagen_invalida')
        try:
            rostros = etapa('deteccion', lambda: self.modelos.detectar(imagen))
            if len(rostros) != 1:
                return salida('sin_rostro' if not rostros else 'varios_rostros')
            rostro = np.asarray(rostros[0])
            if rostro.ndim != 1 or len(rostro) < 15 or not np.all(np.isfinite(rostro)):
                return salida('deteccion_invalida')
            x, y, ancho, alto = map(float, rostro[:4])
            if min(x, y) < 0 or min(ancho, alto) <= 0 or x + ancho > imagen.shape[1] or y + alto > imagen.shape[0]:
                return salida('rostro_incompleto')
            c = self.config
            motivo = etapa('calidad', lambda: evaluar_calidad(imagen, rostro, c))
            if motivo:
                return salida(motivo)
            if c.umbral_identidad is None or c.margen_identidad is None or c.version_calibracion is None:
                return salida('identidad_sin_calibrar')
            if not galeria:
                return salida('galeria_vacia')
            vector = etapa('alineacion_representacion', lambda: self.modelos.representar(imagen, rostros[0]))
            identidad, score, motivo = etapa('comparacion', lambda: comparar(vector, galeria, c.umbral_identidad, c.margen_identidad))
            return salida(motivo, identidad, score, (x + ancho / 2) / imagen.shape[1])
        except Exception:
            # El contrato nunca expone excepciones de adaptadores, píxeles o vectores.
            return salida('fallo_analizador')
