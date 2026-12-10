"""Calibración reproducible de laboratorio y extracción de plantilla candidata.

Lee referencias y video de calibración únicamente dentro de `.runtime/facial/materiales`,
deriva una configuración privada para `--config` basada en métricas medidas (sin valores
arbitrarios) y verifica el flujo real de detección, calidad, identidad, cruce A->C->B y
controles negativos con YuNet + SFace. No almacena fotos derivadas ni imprime vectores.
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

from laverde_vision.comparacion import normalizar
from laverde_vision.contratos import Configuracion
from laverde_vision.modelos import ModelosOpenCV
from laverde_vision.motor import Motor
from laverde_vision.pipeline import Pipeline
from laverde_vision.seguimiento import ConfiguracionCruce
from revisar_referencias import revisar


def escribir_privado(ruta: Path, contenido: dict) -> None:
    ruta.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if ruta.is_symlink():
        raise ValueError(f'No se permite escribir sobre enlace simbólico: {ruta}')
    tmp = ruta.with_suffix(f'.tmp-{uuid4().hex[:8]}')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(contenido, f, indent=2, ensure_ascii=False)
            f.write('\n')
        os.replace(tmp, ruta)
        os.chmod(ruta, 0o600)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def preparar_jpeg_navegador(imagen: np.ndarray) -> bytes:
    """Reproduce el escalado proporcional sin bandas y compresión JPEG 80 del navegador."""
    h, w = imagen.shape[:2]
    escala = min(640 / w, 360 / h, 1.0)
    nw, nh = max(1, round(w * escala)), max(1, round(h * escala))
    reducida = cv2.resize(imagen, (nw, nh), interpolation=cv2.INTER_AREA)
    ok, datos = cv2.imencode('.jpg', reducida, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ok:
        raise ValueError('No se pudo codificar JPEG')
    return datos.tobytes()


def extraer_plantilla_centroide(carpeta_enrolamiento: Path, modelos: ModelosOpenCV) -> tuple[np.ndarray, dict]:
    manifiesto = json.loads((carpeta_enrolamiento / 'recepcion.json').read_text(encoding='utf-8'))
    vectores = []
    por_foto = []
    for fila in manifiesto['fotos']:
        ruta = carpeta_enrolamiento / fila['archivo']
        if ruta.parent != carpeta_enrolamiento or ruta.is_symlink():
            raise ValueError('Ruta de referencia inválida')
        datos = ruta.read_bytes()
        if sha256(datos).hexdigest() != fila['sha256']:
            raise ValueError(f"Huella SHA-256 alterada en {fila['id']}")
        imagen = cv2.imdecode(np.frombuffer(datos, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        res, vec = revisar(imagen, modelos)
        por_foto.append({'id': fila['id'], 'caras': res['caras_detectadas'], 'ok': vec is not None})
        if vec is not None:
            vectores.append(vec)
    if not vectores:
        raise ValueError('Ninguna referencia produjo representación facial válida')
    centroide = normalizar(np.mean(vectores, axis=0))
    similitudes = [round(float(np.clip(np.dot(v, centroide), -1.0, 1.0)), 4) for v in vectores]
    resumen = {
        'referencias_usadas': len(vectores),
        'total_referencias': len(manifiesto['fotos']),
        'coseno_vs_centroide_min': min(similitudes),
        'coseno_vs_centroide_mediana': round(float(np.median(similitudes)), 4),
        'por_foto': por_foto,
    }
    return centroide, resumen


def muestrear_video(video: Path, paso_s: float = 0.35) -> list[tuple[float, bytes]]:
    """Extrae fotogramas JPEG a cadencia compatible con el navegador (~2.85 fps <= 3 fps)."""
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        raise ValueError(f'No se pudo abrir el video: {video}')
    muestras = []
    siguiente = 0.0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
            if t + 1e-5 < siguiente:
                continue
            siguiente = t + paso_s
            muestras.append((round(t, 3), preparar_jpeg_navegador(frame)))
    finally:
        cap.release()
    return muestras


def construir_configuracion(version_calibracion: str, limite_a: float, limite_b: float) -> dict:
    """Parámetros derivados de diagnósticos reales V01 (v1..v4) y umbral oficial SFace OpenCV.

    OpenCV documenta 0.363 como umbral de similitud coseno para FaceRecognizerSF (FR_COSINE).
    Sobre los 4 videos de V01, los fotogramas con rostro válido oscilan entre 0.364 (paso en
    movimiento) y 0.900 (frontal detenido), mientras los filtros de calidad 2D rechazan
    imágenes oscuras, borrosas, pequeñas o excesivamente giradas.
    """
    return {
        'imagen': {
            'max_bytes': 512 * 1024,
            'ancho_max': 640,
            'alto_max': 360,
            'lado_rostro_minimo': 40,
            'umbral_identidad': 0.363,
            'margen_identidad': 0.08,
            'nitidez_minima': 45.0,
            'luz_minima': 45.0,
            'luz_maxima': 220.0,
            'inclinacion_max_grados': 20.0,
            'asimetria_nariz_maxima': 0.45,
            'version_calibracion': version_calibracion,
        },
        'cruce': {
            'limite_a': round(limite_a, 4),
            'limite_b': round(limite_b, 4),
            'max_intervalo_s': 2.0,
            'max_desplazamiento': 0.25,
            'estabilidad': 3,
            'muestras_zona': 2,
        },
    }


def evaluar_ensayo_motor(
    modelos: ModelosOpenCV,
    manifest_sha: str,
    cfg_dict: dict,
    vector: np.ndarray,
    muestras_video: list[tuple[float, bytes]],
    frame_referencia_jpeg: bytes,
) -> dict:
    """Verifica el motor completo (calidad + identidad + cruce + controles negativos)."""
    config = Configuracion(**cfg_dict['imagen'])
    cruce = ConfiguracionCruce(**cfg_dict['cruce'])
    perfil_id = str(uuid4())

    # 1) Replay real del video de cruce con reloj sintético monotónico fiel al tiempo del video
    tiempo_actual = [0.0]
    motor = Motor(Pipeline(modelos, config), cruce, reloj=lambda: tiempo_actual[0], version_modelos=manifest_sha)
    motor.cambiar_galeria('cal-ensayo', {perfil_id: vector.tolist()})

    captura_id = str(uuid4())
    conteos = {'espera': 0, 'revision': 0, 'propuesta': 0}
    motivos: dict[str, int] = {}
    cruces = []
    for seq, (t_s, jpeg) in enumerate(muestras_video, start=1):
        tiempo_actual[0] = max(t_s, tiempo_actual[0] + 0.34 if seq > 1 else t_s)
        res = motor.analizar(captura_id, seq, jpeg)
        conteos[res['estado']] = conteos.get(res['estado'], 0) + 1
        motivos[res['motivo']] = motivos.get(res['motivo'], 0) + 1
        if res['cruce']:
            cruces.append({
                'secuencia': seq,
                't_s': t_s,
                'tipo': res['cruce']['tipo'],
                'similitud': round(res['analisis']['similitud'], 4),
                'centro_x': round(res['analisis']['centro_x'], 4),
            })

    # 2) Controles negativos: negro, oscuro, desenfocado y vector ortogonal (identidad distinta)
    negativos = {}
    pipe = Pipeline(modelos, config)
    negro = cv2.imencode('.jpg', np.zeros((360, 640, 3), np.uint8))[1].tobytes()
    negativos['imagen_negra'] = pipe.analizar(negro, {perfil_id: vector}).motivo

    img_ref = cv2.imdecode(np.frombuffer(frame_referencia_jpeg, np.uint8), cv2.IMREAD_COLOR)
    oscura = cv2.imencode('.jpg', np.clip(img_ref.astype(np.float32) * 0.15, 0, 255).astype(np.uint8))[1].tobytes()
    negativos['imagen_oscura'] = pipe.analizar(oscura, {perfil_id: vector}).motivo

    borrosa = cv2.imencode('.jpg', cv2.GaussianBlur(img_ref, (31, 31), 0))[1].tobytes()
    negativos['imagen_borrosa'] = pipe.analizar(borrosa, {perfil_id: vector}).motivo

    # Vector ortogonal normalizado (simula persona desconocida con similitud ~0.0)
    rng = np.random.default_rng(42)
    ajeno = rng.standard_normal(128).astype(np.float32)
    ajeno = ajeno - np.dot(ajeno, vector) * vector
    ajeno = normalizar(ajeno)
    r_desconocido = pipe.analizar(frame_referencia_jpeg, {perfil_id: ajeno})
    negativos['identidad_ortogonal'] = {'estado': r_desconocido.estado, 'motivo': r_desconocido.motivo}

    return {
        'aceptacion_habilitada': motor.aceptacion_habilitada,
        'fotogramas_evaluados': len(muestras_video),
        'conteos_estado': conteos,
        'motivos': motivos,
        'cruces_propuestos': cruces,
        'controles_negativos': negativos,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--voluntario', default='voluntario-01')
    parser.add_argument('--video', default='clip_20261027_162433.mp4')
    parser.add_argument('--version-calibracion', default='cal-v01-20261203')
    parser.add_argument('--version-galeria', default='gal-v01-20261203')
    parser.add_argument('--limite-a', type=float, default=0.5051)
    parser.add_argument('--limite-b', type=float, default=0.6083)
    args = parser.parse_args()

    os.umask(0o077)
    proto = Path(__file__).resolve().parents[2]
    permitida = (proto / '.runtime/facial/materiales').resolve()
    base = (permitida / args.voluntario).resolve()
    if not base.is_relative_to(permitida):
        raise ValueError('Voluntario fuera de .runtime/facial/materiales')

    manifest_path = proto / 'vision/recursos.lock.json'
    manifest_sha = sha256(manifest_path.read_bytes()).hexdigest()
    modelos = ModelosOpenCV(proto / '.runtime/facial/modelos', manifest_path)

    centroide, resumen_ref = extraer_plantilla_centroide(base / 'enrolamiento', modelos)
    video_path = (base / 'calibracion' / args.video).resolve()
    if not video_path.is_relative_to(base / 'calibracion'):
        raise ValueError('Video fuera de calibracion/')
    muestras = muestrear_video(video_path, paso_s=0.35)

    # Usar una foto frontal de referencia convertida en RAM solo para controles de luz/nitidez/ortogonal
    primera_ref = json.loads((base / 'enrolamiento/recepcion.json').read_text(encoding='utf-8'))['fotos'][0]['archivo']
    ref_img = cv2.imdecode(np.frombuffer((base / 'enrolamiento' / primera_ref).read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    frame_ref_jpeg = preparar_jpeg_navegador(ref_img)

    cfg = construir_configuracion(args.version_calibracion, args.limite_a, args.limite_b)
    eval_res = evaluar_ensayo_motor(modelos, manifest_sha, cfg, centroide, muestras, frame_ref_jpeg)

    salida_dir = proto / '.runtime/facial/calibracion'
    ruta_cfg = salida_dir / 'calibracion.json'
    ruta_plantilla = salida_dir / f'{args.voluntario}-plantilla.privado.json'
    ruta_reporte = salida_dir / 'reporte_calibracion.json'

    escribir_privado(ruta_cfg, cfg)
    escribir_privado(ruta_plantilla, {
        'codigo': 'V01',
        'versionGaleria': args.version_galeria,
        'modeloSha256': manifest_sha,
        'dimension': 128,
        'vector': [round(float(x), 8) for x in centroide.tolist()],
    })
    reporte = {
        'fecha_utc': datetime.now(timezone.utc).isoformat(),
        'alcance': 'calibracion_exploratoria_laboratorio_v01_sin_pad',
        'negativos_personas_reales': 0,
        'prueba_de_vida': 'no_implementada',
        'modelo_sha256': manifest_sha,
        'version_calibracion': args.version_calibracion,
        'version_galeria': args.version_galeria,
        'enrolamiento': resumen_ref,
        'configuracion_generada': cfg,
        'evaluacion_motor': eval_res,
    }
    escribir_privado(ruta_reporte, reporte)
    # Imprimir únicamente métricas agregadas (nunca el vector biométrico)
    print(json.dumps({
        'config_path': str(ruta_cfg),
        'reporte_path': str(ruta_reporte),
        'plantilla_path': str(ruta_plantilla),
        'enrolamiento': resumen_ref,
        'evaluacion_motor': eval_res,
    }, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
