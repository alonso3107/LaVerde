"""Preparación geométrica de referencias con imágenes/modelos ficticios."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest
import numpy as np

spec=spec_from_file_location('referencias',Path(__file__).resolve().parents[1]/'herramientas/revisar_referencias.py')
modulo=module_from_spec(spec);spec.loader.exec_module(modulo)


class ModeloFicticio:
    def __init__(self,n=1):self.n=n;self.extracciones=0;self.entrada=None
    def detectar(self,im):
        self.entrada=im
        return [np.array([230,70,100,160,*([0]*10),.99],dtype=np.float32)]*self.n
    def representar(self,im,rostro):
        self.extracciones+=1
        return np.array([1.,*([0.]*127)],dtype=np.float32)


class PruebasPreparacionReferencias(unittest.TestCase):
    def test_preserva_original_y_proporcion_sin_estirar(self):
        im=np.full((1296,729,3),80,dtype=np.uint8);antes=im.copy();m=ModeloFicticio()
        r,v=modulo.revisar(im,m)
        self.assertTrue(np.array_equal(im,antes))
        self.assertEqual(r['contenido_reducido'],[202,360]);self.assertEqual(m.entrada.shape,(360,640,3))
        self.assertTrue(np.all(m.entrada[:,219:421]==80));self.assertTrue(np.all(m.entrada[:,:219]==0))
        self.assertEqual(v.shape,(128,));self.assertTrue(r['embedding_generado'])

    def test_cero_o_varias_caras_no_extraen_representacion(self):
        for n in [0,2]:
            m=ModeloFicticio(n);r,v=modulo.revisar(np.zeros((1296,729,3),np.uint8),m)
            self.assertEqual(r['caras_detectadas'],n);self.assertIsNone(v);self.assertEqual(m.extracciones,0)

    def test_geometria_fuera_de_imagen_se_rechaza(self):
        m=ModeloFicticio();m.detectar=lambda im:[np.array([-1,0,100,100,*([0]*10),.99])]
        r,v=modulo.revisar(np.zeros((360,640,3),np.uint8),m)
        self.assertEqual(r['motivo'],'geometria_no_utilizable');self.assertIsNone(v);self.assertEqual(m.extracciones,0)


if __name__=='__main__':unittest.main()
