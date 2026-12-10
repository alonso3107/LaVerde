"""Fixtures sintéticos: validan reglas/transporte, nunca exactitud de personas."""
from dataclasses import replace
from pathlib import Path
from uuid import uuid4
import json
import tempfile
import unittest
from fastapi.testclient import TestClient
from laverde_vision.contratos import Configuracion, Resultado
from laverde_vision.pipeline import Pipeline
from laverde_vision.motor import Motor, RechazoServicio
from laverde_vision.servidor import crear_app, leer_token
from laverde_vision.servir import leer_configuracion
from laverde_vision.seguimiento import ConfiguracionCruce, Seguimiento
from test_pipeline import ModeloFicticio, CALIBRACION_FICTICIA, jpeg

CRUCE_FICTICIO = ConfiguracionCruce(.3, .7, 1.5, .4)
PERFIL = '00000000-0000-4000-8000-000000000001'


def proponer(x, identidad=PERFIL):
    return Resultado('propuesta','coincidencia_propuesta',identidad,.99,x)


class PruebasCalidad(unittest.TestCase):
    def test_configuracion_de_arranque_y_secreto_privado(self):
        config, cruce = leer_configuracion()
        self.assertIsNone(config.version_calibracion); self.assertFalse(cruce.preparada)
        carpeta = Path(tempfile.mkdtemp(prefix='laverde-fixture-'))
        ruta = carpeta / 'config.json'
        for campo, valor in [('max_bytes', 524289), ('ancho_max', 641), ('alto_max', 361)]:
            ruta.write_text(json.dumps({'imagen': {campo: valor}, 'cruce': {}}))
            with self.assertRaises(ValueError): leer_configuracion(ruta)
        secreto = carpeta / 'token'
        secreto.write_text('T'*43); secreto.chmod(0o600)
        self.assertEqual(leer_token(secreto), 'T'*43)
        secreto.chmod(0o644)
        with self.assertRaises(ValueError): leer_token(secreto)
        secreto.chmod(0o600)
        enlace = carpeta / 'enlace'; enlace.symlink_to(secreto)
        with self.assertRaises(ValueError): leer_token(enlace)

    def test_rechaza_luz_nitidez_inclinacion_y_asimetria_antes_de_extraer(self):
        casos=[(replace(CALIBRACION_FICTICIA,luz_minima=20),'iluminacion_insuficiente'),
               (replace(CALIBRACION_FICTICIA,nitidez_minima=10),'nitidez_insuficiente')]
        for config,motivo in casos:
            modelo=ModeloFicticio()
            r=Pipeline(modelo,config).analizar(jpeg(),{PERFIL:[1.,0.]})
            self.assertEqual(r.motivo,motivo);self.assertEqual(modelo.extracciones,0)
        for indices,valores,motivo in [([6,7],[20,45],'inclinacion_excesiva'),([8],[55],'asimetria_excesiva')]:
            modelo=ModeloFicticio();modelo.rostro[indices]=valores
            r=Pipeline(modelo,CALIBRACION_FICTICIA).analizar(jpeg(),{PERFIL:[1.,0.]})
            self.assertEqual(r.motivo,motivo);self.assertEqual(modelo.extracciones,0)

    def test_un_control_no_configurado_bloquea_identidad(self):
        for campo in ['nitidez_minima','luz_minima','luz_maxima','inclinacion_max_grados','asimetria_nariz_maxima']:
            r=Pipeline(ModeloFicticio(),replace(CALIBRACION_FICTICIA,**{campo:None})).analizar(jpeg(),{PERFIL:[1,0]})
            self.assertEqual(r.motivo,'calidad_sin_calibrar')
        for kwargs in [{'luz_minima':200,'luz_maxima':100},{'nitidez_minima':True},{'inclinacion_max_grados':float('inf')},{'version_calibracion':'secreto con espacios'}]:
            with self.assertRaises(ValueError):replace(CALIBRACION_FICTICIA,**kwargs)


class PruebasTrayectoria(unittest.TestCase):
    def recorrido(self,xs,identidades=None,tiempos=None,config=CRUCE_FICTICIO):
        s=Seguimiento('captura-ficticia',config);resultados=[]
        for i,x in enumerate(xs):
            identidad=(identidades or [PERFIL]*len(xs))[i]
            r=proponer(x,identidad) if identidad else Resultado('revision','varios_rostros')
            resultados.append(s.actualizar(r,i+1,(tiempos or [j*.4 for j in range(len(xs))])[i]))
        return s,resultados

    def test_ingreso_salida_y_solo_una_propuesta_por_recorrido(self):
        xs=[.1,.1,.1,.5,.8,.8,.8,.8,.5,.1,.1,.1]
        _,rs=self.recorrido(xs);cruces=[r['cruce'] for r in rs if r['cruce']]
        self.assertEqual([c['tipo'] for c in cruces],['ingreso','salida'])
        _,otra=self.recorrido(xs)
        self.assertEqual(cruces,[r['cruce'] for r in otra if r['cruce']])
        self.assertNotEqual(cruces[0]['id'],cruces[1]['id'])

    def test_pausa_y_retroceso_no_inventan_cruce(self):
        for xs in [[.1]*9,[.1,.1,.1,.5,.1,.1],[.5]*9,[.1,.1,.1,.8,.8]]:
            _,rs=self.recorrido(xs);self.assertTrue(all(r['cruce'] is None for r in rs))

    def test_identidad_distinta_multirostro_y_expiracion_invalidan_trayectoria(self):
        xs=[.1,.1,.1,.5,.8,.8]
        for ids,tiempos in [([PERFIL]*3+[None]+[PERFIL]*2,None),
                ([PERFIL]*3+['otro']*3,None),(None,[0,.4,.8,5,5.4,5.8])]:
            _,rs=self.recorrido(xs,ids,tiempos);self.assertTrue(all(r['cruce'] is None for r in rs))

    def test_orden_hueco_y_zonas_sin_configurar(self):
        s,_=self.recorrido([.1,.1,.1]);self.assertIsNone(s.actualizar(proponer(.5),5,1.6)['cruce'])
        self.assertIsNone(s.actualizar(proponer(.8),6,2)['cruce'])
        with self.assertRaises(ValueError):s.actualizar(proponer(.8),6,2.4)
        _,rs=self.recorrido([.1]*3,config=ConfiguracionCruce())
        self.assertTrue(all(r['motivo']=='cruce_sin_configurar' for r in rs))
        for params in [{'limite_a':.8,'limite_b':.2},{'estabilidad':True},{'max_intervalo_s':0}]:
            with self.assertRaises(ValueError):ConfiguracionCruce(**params)


class PruebasServicio(unittest.TestCase):
    def setUp(self):
        self.reloj=[0.]
        self.motor=Motor(Pipeline(ModeloFicticio()),reloj=lambda:self.reloj[0],max_sesiones=2,ttl_s=2)
        self.token='T'*43
        self.client=TestClient(crear_app(self.motor,self.token))
        self.id=str(uuid4())

    def enviar(self,seq=1,datos=None,**headers):
        return self.client.post('/v1/analisis',headers={'Authorization':'Bearer '+self.token,
            'Content-Type':'image/jpeg','X-LV-Captura':self.id,'X-LV-Secuencia':str(seq),**headers},content=jpeg() if datos is None else datos)

    def test_auth_tipo_limite_y_metadatos(self):
        for ruta in ['/v1/analisis','/v1/galeria']:
            r=self.client.post(ruta,content='contenido-privado');self.assertEqual(r.status_code,401)
            self.assertNotIn('contenido-privado',r.text)
        self.assertEqual(self.enviar(**{'Authorization':'Bearer incorrecto'}).status_code,401)
        self.assertEqual(self.enviar(**{'Content-Type':'image/png'}).status_code,415)
        self.assertEqual(self.enviar(**{'Content-Encoding':'gzip'}).status_code,415)
        self.assertEqual(self.enviar(datos=b'x'*(512*1024+1)).status_code,413)
        self.assertEqual(self.enviar(seq=0).status_code,400)
        self.assertEqual(self.enviar(**{'X-LV-Captura':'no-uuid'}).status_code,400)
        self.assertEqual(self.enviar(datos=b'jpeg-invalido').status_code,400)

    def test_sin_calibracion_no_declara_identidad_registro_o_prueba_de_vida(self):
        r=self.enviar();self.assertEqual(r.status_code,200);d=r.json()
        self.assertEqual(d['estado'],'revision');self.assertFalse(d['registroConfirmado'])
        self.assertIsNone(d['cruce']);self.assertEqual(d['pruebaDeVida'],'no_implementada')
        self.assertIsNone(d['analisis']['identidad']);self.assertNotIn('vector',r.text)
        ready=self.client.get('/readyz');self.assertFalse(ready.json()['aceptacionFacial'])
        self.assertEqual(ready.headers['Cache-Control'],'no-store')

    def test_reenvio_conflicto_cadencia_y_ttl(self):
        primero=self.enviar().json();self.assertEqual(self.enviar().json(),primero)
        self.assertEqual(self.enviar(datos=jpeg(100,80)).status_code,409)
        self.assertEqual(self.enviar(seq=2).status_code,429)
        self.reloj[0]=.4;self.assertEqual(self.enviar(seq=2).status_code,200)
        self.assertEqual(self.enviar(seq=1).status_code,409)
        self.reloj[0]=3;self.assertEqual(self.enviar(seq=3).status_code,409)

    def test_maximo_sesiones_y_sin_cola_de_inferencia(self):
        self.enviar();self.id=str(uuid4());self.enviar();self.id=str(uuid4())
        self.assertEqual(self.enviar().status_code,429)
        self.motor.candado.acquire()
        try:self.assertEqual(self.enviar().status_code,503)
        finally:self.motor.candado.release()

    def test_galeria_acotada_versionada_sin_exponer_vectores(self):
        cab={'Authorization':'Bearer '+self.token}
        referencias={PERFIL:[1.]+[0.]*127}
        payload={'version':'SOLO-TEST','referencias':referencias}
        self.enviar()
        r=self.client.put('/v1/galeria',headers=cab,json=payload)
        self.assertEqual(r.status_code,200);self.assertNotIn('referencias',r.text)
        self.assertEqual(len(self.motor.sesiones),0)
        r=self.client.put('/v1/galeria',headers=cab,json=payload);self.assertEqual(r.status_code,200)
        referencias[PERFIL]=[0.,1.]+[0.]*126
        self.assertEqual(self.client.put('/v1/galeria',headers=cab,json=payload).status_code,409)
        payload['referencias']={PERFIL:[False]*128}
        self.assertEqual(self.client.put('/v1/galeria',headers=cab,json=payload).status_code,400)
        payload['referencias']={'persona-no-vinculada':[1.]+[0.]*127}
        self.assertEqual(self.client.put('/v1/galeria',headers=cab,json=payload).status_code,400)

    def test_fallo_del_modelo_es_503_sin_detalles_internos(self):
        self.motor.pipeline.modelos.falla=True
        r=self.enviar();self.assertEqual(r.status_code,503);self.assertNotIn('DETALLE_PRIVADO',r.text)


class PruebasCicloCaptura(unittest.TestCase):
    def test_estado_es_autenticado_y_sin_representaciones(self):
        motor=Motor(Pipeline(ModeloFicticio(),CALIBRACION_FICTICIA),version_modelos='a'*64)
        with TestClient(crear_app(motor,'T'*43)) as c:
            self.assertEqual(c.get('/v1/estado').status_code,401)
            r=c.get('/v1/estado',headers={'Authorization':'Bearer '+'T'*43})
            self.assertEqual(r.status_code,200)
            self.assertFalse(r.json()['aceptacionFacial'])
            self.assertNotIn('galeria',r.json())

    def test_detener_invalida_trayectoria_y_requiere_secuencia_inicial(self):
        motor=Motor(Pipeline(ModeloFicticio(),CALIBRACION_FICTICIA),version_modelos='a'*64)
        captura=str(uuid4())
        motor.analizar(captura,1,jpeg())
        with TestClient(crear_app(motor,'T'*43)) as c:
            url='/v1/capturas/'+captura
            self.assertEqual(c.delete(url).status_code,401)
            self.assertEqual(c.delete(url,headers={'Authorization':'Bearer '+'T'*43}).status_code,204)
        self.assertNotIn(captura,motor.sesiones)
        with self.assertRaises(RechazoServicio):motor.analizar(captura,2,jpeg())


if __name__=='__main__':unittest.main(verbosity=2)
