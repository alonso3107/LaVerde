"""Ensayo TCP real Node → Python con pesos reales y JPEG negro; nunca con personas.

El servidor usa un puerto efímero de loopback y se detiene en finally. Los
secretos ficticios quedan privados bajo .runtime hasta enviarlos a la Papelera.
"""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import subprocess
from threading import Thread
from time import monotonic, sleep
from uuid import uuid4
import cv2
import numpy as np
import uvicorn
from laverde_vision.modelos import ModelosOpenCV
from laverde_vision.pipeline import Pipeline
from laverde_vision.motor import Motor
from laverde_vision.servidor import crear_app

NODE_PRUEBA = r'''
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { crearClienteVision } = await import(pathToFileURL(process.env.LV_CLIENTE));
const { leerTokenVision } = await import(pathToFileURL(process.env.LV_SECRETOS));
const token = leerTokenVision(process.env.LV_TOKEN_FIXTURE);
const cliente = crearClienteVision({url:process.env.LV_VISION_FIXTURE,token});
const jpeg=readFileSync(process.env.LV_JPEG_FIXTURE);
const estado=await cliente.estado();assert.equal(estado.aceptacionFacial,false);assert.equal(estado.versionGaleria,null);
const capturaId='00000000-0000-4000-8000-000000000099';
const noAuth=await fetch(process.env.LV_VISION_FIXTURE+'/v1/analisis',{method:'POST',body:jpeg});
assert.equal(noAuth.status,401);
const a=await cliente.analizar({capturaId,secuencia:1,jpeg});
assert.equal(a.estado,'revision'); assert.equal(a.motivo,'sin_rostro');
assert.equal(a.analisis.identidad,null);assert.equal(a.registroConfirmado,false);
assert.equal(a.pruebaDeVida,'no_implementada');assert.equal(a.cruce,null);
const b=await cliente.analizar({capturaId,secuencia:1,jpeg});assert.deepEqual(a,b);
const otro=Buffer.from(jpeg);otro[otro.length-3]^=1;
await assert.rejects(cliente.analizar({capturaId,secuencia:1,jpeg:otro}),/CAPTURA_VISION_PERDIDA/);
await cliente.detenerCaptura(capturaId);
await assert.rejects(cliente.analizar({capturaId,secuencia:2,jpeg}),/CAPTURA_VISION_PERDIDA/);
console.log(JSON.stringify({transporte:'Node-Python-TCP-loopback',casos:7,aprobados:7,
 imagen:'negra_sintetica',pesos:'YuNet-SFace-reales',registroConfirmado:a.registroConfirmado,
 pruebaDeVida:a.pruebaDeVida,personasEvaluadas:0}));
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--node', required=True, help='Binario Node >=24')
    args = ap.parse_args()
    prototipo = Path(__file__).resolve().parents[2]
    modelos_manifest = prototipo / 'vision/recursos.lock.json'
    modelos = ModelosOpenCV(prototipo / '.runtime/facial/modelos', modelos_manifest)
    motor = Motor(Pipeline(modelos), version_modelos=sha256(modelos_manifest.read_bytes()).hexdigest())
    carpeta = prototipo / '.runtime/facial/pruebas' / str(uuid4())
    carpeta.mkdir(parents=True, mode=0o700)
    os.chmod(carpeta.parent, 0o700)
    token = __import__('secrets').token_urlsafe(32)
    for nombre, datos in [('token', token.encode()), ('negro.jpg', cv2.imencode('.jpg', np.zeros((360,640,3),np.uint8))[1].tobytes())]:
        fd = os.open(carpeta / nombre, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'wb') as archivo: archivo.write(datos)
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0)); sock.listen(16)
    servidor = uvicorn.Server(uvicorn.Config(crear_app(motor, token), access_log=False,
        log_level='warning', proxy_headers=False, limit_concurrency=16))
    hilo = Thread(target=lambda: servidor.run(sockets=[sock]), daemon=True)
    hilo.start()
    try:
        plazo = monotonic() + 10
        while not servidor.started and hilo.is_alive() and monotonic() < plazo: sleep(.02)
        if not servidor.started: raise RuntimeError('El servicio de prueba no arrancó')
        env = {**os.environ, 'LV_CLIENTE': str(prototipo / 'api/src/vision/cliente.mjs'),
            'LV_SECRETOS': str(prototipo / 'api/src/vision/secretos.mjs'),
            'LV_TOKEN_FIXTURE': str(carpeta / 'token'), 'LV_JPEG_FIXTURE': str(carpeta / 'negro.jpg'),
            'LV_VISION_FIXTURE': f'http://127.0.0.1:{sock.getsockname()[1]}'}
        resultado = subprocess.run([args.node, '--input-type=module', '-e', NODE_PRUEBA], env=env,
            capture_output=True, text=True, timeout=20)
        if resultado.returncode: raise RuntimeError('Falló el ensayo Node-Python: ' + resultado.stderr[:2000])
        print(resultado.stdout.strip())
    finally:
        servidor.should_exit = True
        hilo.join(timeout=10)
        sock.close()
        if hilo.is_alive(): raise RuntimeError('No se confirmó detención del servidor de prueba')
        print(json.dumps({'servidorDetenido': True, 'temporalesPrivados': str(carpeta)}))


if __name__ == '__main__': main()
