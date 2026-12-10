"""Inspección privada offline; no activa galería, no conserva embeddings ni audio.

Entrada: MP4 previamente recibido bajo materiales/V01/calibracion.
Salida: métricas descriptivas y contacto privado, sin elegir umbrales de identidad.
"""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from math import atan2, degrees, hypot
import os
from pathlib import Path

import cv2
import numpy as np
from laverde_vision.modelos import ModelosOpenCV
from laverde_vision.comparacion import normalizar
from revisar_referencias import revisar


def preparar(imagen, bandas=True):
    h, w = imagen.shape[:2]
    escala = min(640 / w, 360 / h, 1)
    nw, nh = round(w * escala), round(h * escala)
    reducida = cv2.resize(imagen, (nw, nh), interpolation=cv2.INTER_AREA)
    lienzo = reducida
    if bandas:
        lienzo = np.zeros((360, 640, 3), np.uint8)
        x, y = (640 - nw) // 2, (360 - nh) // 2
        lienzo[y:y+nh, x:x+nw] = reducida
    # Mismo JPEG con pérdidas que una captura del navegador, no píxeles PNG ideales.
    ok, datos = cv2.imencode('.jpg', lienzo, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ok:
        raise ValueError('No se pudo preparar JPEG')
    return cv2.imdecode(datos, cv2.IMREAD_COLOR), len(datos)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--video', type=Path, required=True)
    parser.add_argument('--salida', type=Path, required=True)
    parser.add_argument('--modo', choices=('bandas', 'navegador'), default='bandas',
                        help='navegador conserva dimensiones proporcionales sin bandas, como envio-capturas.mjs')
    args = parser.parse_args()
    os.umask(0o077)
    proto = Path(__file__).resolve().parents[2]
    base = (proto / '.runtime/facial/materiales/voluntario-01').resolve()
    video, salida = args.video.resolve(), args.salida.resolve()
    if not video.is_relative_to(base/'calibracion') or args.video.is_symlink():
        raise ValueError('El vídeo debe estar en calibración privada V01')
    if not salida.is_relative_to(base/'calibracion') or salida.exists():
        raise ValueError('Salida privada nueva obligatoria')
    salida.mkdir(mode=0o700)
    modelos = ModelosOpenCV(proto/'.runtime/facial/modelos', proto/'vision/recursos.lock.json')
    enrolamiento = base/'enrolamiento'
    manifiesto = json.loads((enrolamiento/'recepcion.json').read_text())
    referencias = []
    for fila in manifiesto['fotos']:
        ruta = enrolamiento/fila['archivo']
        if ruta.parent != enrolamiento or ruta.is_symlink():
            raise ValueError('Ruta de referencia inválida')
        datos = ruta.read_bytes()
        if sha256(datos).hexdigest() != fila['sha256']:
            raise ValueError('Referencia modificada')
        imagen = cv2.imdecode(np.frombuffer(datos, np.uint8), cv2.IMREAD_COLOR)
        _, vector = revisar(imagen, modelos)
        if vector is not None:
            referencias.append(vector)
    if not referencias:
        raise ValueError('Sin referencias utilizables')
    candidata = normalizar(np.mean(referencias, axis=0))
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        raise ValueError('Vídeo ilegible')
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not np.isfinite(fps) or fps <= 0:
        raise ValueError('FPS inválido')
    n, muestras, miniaturas = 0, [], []
    siguiente = 0.0
    try:
        while True:
            ok, imagen = cap.read()
            if not ok:
                break
            t = cap.get(cv2.CAP_PROP_POS_MSEC)/1000
            if not np.isfinite(t) or t < 0:
                raise ValueError('Tiempo de fuente inválido')
            n += 1
            if t + 1e-5 < siguiente:
                continue
            siguiente = t + 0.25
            marco, peso = preparar(imagen, bandas=args.modo == 'bandas')
            alto_marco, ancho_marco = marco.shape[:2]
            filas = modelos.detectar(marco)
            item = {'t_s': round(t, 3), 'caras': len(filas), 'jpeg_bytes': peso}
            if len(filas) == 1:
                r = np.asarray(filas[0])
                x, y, w, h = map(float, r[:4])
                if np.all(np.isfinite(r)) and min(x, y) >= 0 and min(w, h) > 0 and x+w <= ancho_marco and y+h <= alto_marco:
                    gris = cv2.cvtColor(marco[int(y):int(y+h), int(x):int(x+w)], cv2.COLOR_BGR2GRAY)
                    ojos = r[4:8].reshape(2, 2)
                    nariz = r[8:10]
                    dx, dy = ojos[1]-ojos[0]
                    d = hypot(float(dx), float(dy))
                    v = normalizar(modelos.representar(marco, r))
                    item.update(centro_x=round((x+w/2)/ancho_marco, 5), lado_min_px=round(min(w,h), 3),
                        luz=round(float(gris.mean()), 3), nitidez=round(float(cv2.Laplacian(gris,cv2.CV_64F).var()), 3),
                        inclinacion=round(degrees(atan2(abs(float(dy)), abs(float(dx)))), 3),
                        asimetria=round(abs(float(np.dot(nariz-ojos.mean(axis=0), (ojos[1]-ojos[0])/d)))/d, 4) if d >= 1 else None,
                        coseno_candidata=round(float(np.clip(np.dot(v,candidata),-1,1)), 6))
                    cv2.rectangle(marco, (int(x),int(y)),(int(x+w),int(y+h)),(80,210,210),1)
            muestras.append(item)
            if len(miniaturas) < 12 and t >= len(miniaturas)*2:
                escala_mini = min(320/ancho_marco, 180/alto_marco)
                mw, mh = round(ancho_marco*escala_mini), round(alto_marco*escala_mini)
                mini = np.zeros((180,320,3),np.uint8)
                mx, my = (320-mw)//2, (180-mh)//2
                mini[my:my+mh,mx:mx+mw] = cv2.resize(marco,(mw,mh))
                cv2.putText(mini, f'{t:.1f}s | caras {len(filas)}', (8,20), cv2.FONT_HERSHEY_SIMPLEX, .48, (255,255,255),1)
                miniaturas.append(mini)
    finally:
        cap.release()
    hoja = np.zeros((3*180,4*320,3), np.uint8)
    for i, mini in enumerate(miniaturas):
        hoja[(i//4)*180:(i//4+1)*180, (i%4)*320:(i%4+1)*320] = mini
    contacto = salida/'contacto_privado.jpg'
    if not cv2.imwrite(str(contacto),hoja):
        raise ValueError('No se pudo guardar contacto')
    os.chmod(contacto, 0o600)
    utiles = [m for m in muestras if 'centro_x' in m]
    resumen = {'fecha_utc':datetime.now(timezone.utc).isoformat(), 'fotogramas_decodificados':n,
        'fps_reportado':fps, 'modo_preparacion':args.modo,
        'muestras':len(muestras), 'una_cara_utilizable':len(utiles),
        'sin_cara':sum(m['caras']==0 for m in muestras), 'varias_caras':sum(m['caras']>1 for m in muestras),
        'cadencia':'aproximadamente 4 muestras/s de fuente; no benchmark en vivo',
        'estadisticas':{k:{'min':min(m[k] for m in utiles if m[k] is not None),
            'mediana':float(np.median([m[k] for m in utiles if m[k] is not None])),
            'max':max(m[k] for m in utiles if m[k] is not None)}
            for k in ('centro_x','lado_min_px','luz','nitidez','inclinacion','asimetria','coseno_candidata')} if utiles else {},
        'evaluacion_independiente':False,'calibracion_identidad':False,'galeria_activada':False,
        'plantillas_persistidas':False,'audio_procesado':False,'prueba_de_vida':'no_implementada',
        'identidad':'V01 por declaración del usuario; similitud descriptiva, no certeza',
        'fotogramas':muestras}
    with (salida/'diagnostico.json').open('x') as f:
        json.dump(resumen,f,indent=2)
    os.chmod(salida/'diagnostico.json',0o600)
    print(json.dumps({k:v for k,v in resumen.items() if k!='fotogramas'},indent=2))


if __name__ == '__main__':
    main()
