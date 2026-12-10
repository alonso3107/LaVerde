"""Diagnóstico privado de referencias autorizadas, no calibración ni evaluación.

No guarda píxeles derivados o embeddings y no habilita la aceptación automática.
Las rutas de entrada/salida deben estar bajo .runtime/facial/materiales.
"""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
from uuid import uuid4
import cv2
import numpy as np
from laverde_vision.modelos import ModelosOpenCV
from laverde_vision.comparacion import normalizar


def revisar(imagen, modelos):
    alto, ancho = imagen.shape[:2]
    escala = min(640 / ancho, 360 / alto, 1)
    w, h = max(1, round(ancho * escala)), max(1, round(alto * escala))
    reducida = cv2.resize(imagen, (w, h), interpolation=cv2.INTER_AREA)
    # Ajuste proporcional, sin estirar rostros ni recortar los originales.
    lienzo = np.zeros((360, 640, 3), np.uint8)
    x0, y0 = (640-w)//2, (360-h)//2
    lienzo[y0:y0+h, x0:x0+w] = reducida
    filas = modelos.detectar(lienzo)
    resultado = {'caras_detectadas': len(filas), 'entrada_modelo': [640, 360],
        'contenido_reducido': [w, h], 'embedding_generado': False,
        'motivo': 'sin_rostro' if not filas else 'varios_rostros'}
    if len(filas) != 1:
        return resultado, None
    rostro = np.asarray(filas[0])
    x, y, rw, rh = map(float, rostro[:4])
    if not np.all(np.isfinite(rostro)) or min(x,y) < 0 or rw <= 0 or rh <= 0 or x+rw > 640 or y+rh > 360:
        resultado['motivo'] = 'geometria_no_utilizable'
        return resultado, None
    vector = normalizar(modelos.representar(lienzo, rostro))
    if vector.shape != (128,):
        raise ValueError('Dimensión SFace inesperada')
    gris = cv2.cvtColor(lienzo[int(y):int(y+rh),int(x):int(x+rw)],cv2.COLOR_BGR2GRAY)
    resultado.update({'embedding_generado': True, 'dimension_embedding': 128,
        'motivo': 'representacion_candidata_sin_calibracion',
        'tamano_rostro_px': [round(rw,2), round(rh,2)],
        'luz_media': round(float(gris.mean()),3),
        'varianza_laplaciano': round(float(cv2.Laplacian(gris,cv2.CV_64F).var()),3)})
    return resultado, vector


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--carpeta', required=True, type=Path)
    args = parser.parse_args()
    proto = Path(__file__).resolve().parents[2]
    permitida = (proto / '.runtime/facial/materiales').resolve()
    carpeta = args.carpeta.resolve()
    if not carpeta.is_relative_to(permitida) or args.carpeta.is_symlink():
        raise ValueError('Carpeta fuera del material privado')
    manifest = json.loads((carpeta/'recepcion.json').read_text())
    modelos = ModelosOpenCV(proto/'.runtime/facial/modelos',proto/'vision/recursos.lock.json')
    resultados, vectores = [], []
    for fila in manifest['fotos']:
        ruta = carpeta/fila['archivo']
        if ruta.parent != carpeta or ruta.is_symlink() or ruta.stat().st_size > 20*1024*1024:
            raise ValueError('Referencia no válida')
        datos = ruta.read_bytes()
        if sha256(datos).hexdigest() != fila['sha256']: raise ValueError('Referencia modificada')
        imagen = cv2.imdecode(np.frombuffer(datos,np.uint8),cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if imagen is None or [imagen.shape[1],imagen.shape[0]] != fila['dimensiones']:
            raise ValueError('Dimensiones inesperadas')
        resultado,vector = revisar(imagen,modelos)
        resultados.append({'id':fila['id'],**resultado})
        if vector is not None: vectores.append((fila['id'],vector))
    pares = [{'a':a,'b':b,'similitud_coseno':round(float(np.clip(np.dot(va,vb),-1,1)),6)}
        for i,(a,va) in enumerate(vectores) for b,vb in vectores[i+1:]]
    salida = {'fecha_utc':datetime.now(timezone.utc).isoformat(),
        'finalidad':'diagnóstico de enrolamiento, sin prueba independiente de identidad',
        'referencias':resultados,'similitudes_internas_no_accuracy':pares,
        'calibracion_realizada':False,'galeria_activada':False,'plantillas_persistidas':False,
        'prueba_de_vida':'no_implementada','nombres_asignados_por_modelo':False}
    destino=carpeta/'diagnostico.json'
    if destino.exists():
        destino=carpeta/f'diagnostico-{uuid4().hex[:12]}.json'
    fd=os.open(destino,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as f:json.dump(salida,f,indent=2)
    print(json.dumps({'referencias':len(resultados),
        'con_una_cara':sum(r['caras_detectadas']==1 for r in resultados),
        'representaciones_en_ram':len(vectores),'dimension':128,
        'calibracion':False,'evaluacion_independiente':False,'galeria_activada':False,
        'resultados':[{'id':r['id'],'caras':r['caras_detectadas'],'representacion':r['embedding_generado']} for r in resultados]}))


if __name__=='__main__': main()
