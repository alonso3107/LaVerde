from dataclasses import asdict
from pathlib import Path
import json
import math
import unittest
import cv2
import numpy as np
from laverde_vision.contratos import Configuracion
from laverde_vision.imagen import decodificar, dimensiones_jpeg
from laverde_vision.comparacion import comparar, normalizar
from laverde_vision.pipeline import Pipeline
from laverde_vision.modelos import ModelosOpenCV

ROOT = Path(__file__).resolve().parents[2]


def jpeg(ancho=160, alto=90):
    ok, datos = cv2.imencode('.jpg', np.zeros((alto, ancho, 3), dtype=np.uint8))
    assert ok
    return datos.tobytes()


class ModeloFicticio:
    def __init__(self, cantidad=1, vector=(1., 0.), falla=False):
        self.cantidad, self.vector, self.falla = cantidad, vector, falla
        self.extracciones = 0
        self.rostro = np.array([10., 10., 50., 50., 20., 20., 45., 20., 32.5, 32.5, 23., 45., 43., 45., .99], dtype=np.float32)

    def detectar(self, imagen):
        if self.falla:
            raise RuntimeError('DETALLE_PRIVADO_QUE_NO_DEBE_SALIR')
        return [self.rostro.copy() for _ in range(self.cantidad)]

    def representar(self, imagen, rostro):
        self.extracciones += 1
        return self.vector


CALIDAD_FICTICIA = dict(lado_rostro_minimo=20, nitidez_minima=0, luz_minima=0, luz_maxima=255, inclinacion_max_grados=30, asimetria_nariz_maxima=.5, version_calibracion='SOLO-TEST')
CALIBRACION_FICTICIA = Configuracion(**CALIDAD_FICTICIA, umbral_identidad=.8, margen_identidad=.1)


class PruebasPipeline(unittest.TestCase):
    def test_jpeg_real_y_limites_antes_de_decodificar(self):
        datos = jpeg()
        self.assertEqual(dimensiones_jpeg(datos), (160, 90))
        self.assertEqual(decodificar(datos, Configuracion()).shape, (90, 160, 3))
        for invalido in [b'', b'no-jpeg', datos[:20], b'\xff\xd8\xff\xc0\x00\x02']:
            self.assertEqual(Pipeline(ModeloFicticio()).analizar(invalido).motivo, 'imagen_invalida')
        with self.assertRaises(ValueError):
            decodificar(datos, Configuracion(max_bytes=10))
        with self.assertRaises(ValueError):
            decodificar(jpeg(641, 360), Configuracion())

    def test_sin_calibracion_no_propone_identidad(self):
        modelo = ModeloFicticio()
        for config, motivo in [(Configuracion(), 'calidad_sin_calibrar'),
                               (Configuracion(**CALIDAD_FICTICIA), 'identidad_sin_calibrar')]:
            resultado = Pipeline(modelo, config).analizar(jpeg(), {'V01': [1., 0.]})
            self.assertEqual(resultado.motivo, motivo)
            self.assertIsNone(resultado.identidad)
        self.assertEqual(modelo.extracciones, 0)

    def test_sin_rostro_o_varios_no_extrae_vector(self):
        for cantidad, motivo in [(0, 'sin_rostro'), (2, 'varios_rostros')]:
            modelo = ModeloFicticio(cantidad)
            self.assertEqual(Pipeline(modelo, CALIBRACION_FICTICIA).analizar(jpeg()).motivo, motivo)
            self.assertEqual(modelo.extracciones, 0)

    def test_rostro_incompleto_insuficiente_o_no_finito(self):
        for caja, motivo in [([-1, 0, 50, 50], 'rostro_incompleto'), ([10, 10, 1, 1], 'rostro_insuficiente'),
                            ([10, 10, 200, 50], 'rostro_incompleto'), ([math.nan, 0, 50, 50], 'deteccion_invalida')]:
            modelo = ModeloFicticio(); modelo.rostro[:4] = caja
            self.assertEqual(Pipeline(modelo, CALIBRACION_FICTICIA).analizar(jpeg()).motivo, motivo)
            self.assertEqual(modelo.extracciones, 0)

    def test_galeria_vacia_no_extrae_vector(self):
        modelo = ModeloFicticio()
        self.assertEqual(Pipeline(modelo, CALIBRACION_FICTICIA).analizar(jpeg()).motivo, 'galeria_vacia')
        self.assertEqual(modelo.extracciones, 0)

    def test_vecino_cercano_se_rechaza_por_umbral(self):
        identidad, score, motivo = comparar([1., 0.], {'V01': [0., 1.]}, .8, .1)
        self.assertIsNone(identidad); self.assertEqual(score, 0.); self.assertEqual(motivo, 'sin_coincidencia')

    def test_identidades_empatadas_o_proximas_se_rechazan(self):
        for ref in [[1., 0.], [.99, .01]]:
            resultado = comparar([1., 0.], {'V01': [1., 0.], 'V02': ref}, .8, .1)
            self.assertIsNone(resultado[0]); self.assertEqual(resultado[2], 'coincidencia_ambigua')

    def test_propuesta_sintetica_no_contiene_imagen_vector_o_excepcion(self):
        resultado = Pipeline(ModeloFicticio(), CALIBRACION_FICTICIA).analizar(jpeg(), {'V01': [1., 0.], 'V02': [0., 1.]})
        self.assertEqual(resultado.estado, 'propuesta'); self.assertEqual(resultado.identidad, 'V01')
        self.assertGreaterEqual(resultado.centro_x, 0); self.assertLessEqual(resultado.centro_x, 1)
        self.assertEqual(set(resultado.tiempos_ms), {'validacion', 'deteccion', 'calidad', 'alineacion_representacion', 'comparacion'})
        self.assertTrue(all(math.isfinite(x) and x >= 0 for x in resultado.tiempos_ms.values()))
        self.assertNotIn('vector', json.dumps(asdict(resultado)))
        fallo = Pipeline(ModeloFicticio(falla=True), CALIBRACION_FICTICIA).analizar(jpeg())
        self.assertEqual(fallo.motivo, 'fallo_analizador'); self.assertNotIn('DETALLE_PRIVADO', repr(fallo))

    def test_vectores_invalidos_y_dimensiones_distintas(self):
        for vector in [[0., 0.], [float('nan'), 1.], [float('inf'), 1.], [], [[1.]]]:
            with self.assertRaises(ValueError):
                normalizar(vector)
        with self.assertRaises(ValueError):
            comparar([1., 0.], {'V01': [1.]}, .8, .1)

    def test_configuracion_no_acepta_umbrales_invalidos(self):
        for campos in [{'umbral_identidad': float('nan')}, {'umbral_identidad': 2.},
                       {'margen_identidad': -1.}, {'ancho_max': 0}, {'lado_rostro_minimo': -1}]:
            with self.assertRaises(ValueError):
                Configuracion(**campos)


class PruebasModelosRealesSinPersonas(unittest.TestCase):
    def test_huellas_carga_y_deteccion_de_imagen_negra(self):
        # Inferencia real CPU. No prueba reconocimiento de personas o precisión.
        modelos = ModelosOpenCV(ROOT / '.runtime/facial/modelos', ROOT / 'vision/recursos.lock.json')
        self.assertEqual(modelos.detectar(np.zeros((360, 640, 3), dtype=np.uint8)), [])
        vector = modelos.reconocedor.feature(np.zeros((112, 112, 3), dtype=np.uint8)).reshape(-1)
        self.assertEqual(vector.shape, (128,)); self.assertTrue(np.all(np.isfinite(vector)))
        resultado = Pipeline(modelos).analizar(jpeg())
        self.assertEqual(resultado.motivo, 'sin_rostro'); self.assertIsNone(resultado.identidad)


if __name__ == '__main__':
    unittest.main(verbosity=2)
