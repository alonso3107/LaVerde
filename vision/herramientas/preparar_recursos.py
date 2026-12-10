"""Descargas oficiales verificadas; no usa fotografías ni modifica Ubuntu."""
from pathlib import Path
from urllib.request import urlopen
import hashlib
import json
import os

ROOT = Path(__file__).resolve().parents[2]
PUBLICO = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / '.runtime' / 'facial' / 'modelos'
MODELOS = (
    ('yunet', 'face_detection_yunet', 'face_detection_yunet_2023mar.onnx',
     '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4', 232589, 'MIT'),
    ('sface', 'face_recognition_sface', 'face_recognition_sface_2021dec.onnx',
     '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79', 38696353, 'Apache-2.0'),
)


def leer(url):
    with urlopen(url, timeout=60) as response:
        return response.read()


def main():
    os.umask(0o077)
    RUNTIME.mkdir(parents=True, exist_ok=True)
    catalogo = []
    for nombre, carpeta, archivo, esperado, cantidad, licencia in MODELOS:
        url = f'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/{carpeta}/{archivo}'
        destino = RUNTIME / archivo
        if destino.is_symlink():
            raise ValueError('No se permiten enlaces en los modelos')
        if not destino.exists():
            datos = leer(url)
            if len(datos) != cantidad or hashlib.sha256(datos).hexdigest() != esperado:
                raise ValueError(f'Huella o tamaño inesperados: {nombre}')
            with destino.open('xb') as output:
                output.write(datos)
        if destino.stat().st_size != cantidad or hashlib.sha256(destino.read_bytes()).hexdigest() != esperado:
            raise ValueError(f'Modelo local alterado: {nombre}')
        licencia_url = f'https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/{carpeta}/LICENSE'
        licencia_archivo = RUNTIME / f'{nombre}.LICENSE'
        if not licencia_archivo.exists():
            with licencia_archivo.open('xb') as output:
                output.write(leer(licencia_url))
        catalogo.append({'nombre': nombre, 'archivo': archivo, 'sha256': esperado, 'bytes': cantidad,
                         'url': url, 'licencia': licencia, 'licencia_url': licencia_url,
                         'licencia_sha256': hashlib.sha256(licencia_archivo.read_bytes()).hexdigest()})

    # Bloquear versiones y huellas de wheels para Mac ARM64 y Linux ARM64 Python3.12.
    lineas, paquetes = [], []
    for nombre, version in [('numpy', '2.2.6'), ('opencv-python-headless', '4.12.0.88')]:
        meta = json.loads(leer(f'https://pypi.org/pypi/{nombre}/{version}/json'))
        wheels = [x for x in meta['urls'] if x['filename'].endswith('.whl') and (
            ('macosx' in x['filename'] and 'arm64' in x['filename']) or
            ('manylinux' in x['filename'] and 'aarch64' in x['filename'])) and
            (('cp312' in x['filename']) if nombre == 'numpy' else ('abi3' in x['filename']))]
        if not any('macosx' in x['filename'] for x in wheels) or not any('manylinux' in x['filename'] for x in wheels):
            raise ValueError(f'Faltan wheels ARM64: {nombre}')
        lineas.append(f'{nombre}=={version} ' + ' '.join(f'--hash=sha256:{x["digests"]["sha256"]}' for x in wheels))
        paquetes.append({'nombre': nombre, 'version': version, 'requires_dist': meta['info']['requires_dist'],
                         'wheels': [{'archivo': x['filename'], 'sha256': x['digests']['sha256']} for x in wheels]})
    (PUBLICO / 'requirements-cpu.lock.txt').write_text('\n'.join(lineas) + '\n')
    (PUBLICO / 'recursos.lock.json').write_text(json.dumps({'modelos': catalogo, 'paquetes': paquetes}, indent=2) + '\n')
    print(json.dumps({'modelos_verificados': len(catalogo), 'bytes_modelos': sum(x['bytes'] for x in catalogo),
                      'dependencias': [x['nombre'] + '==' + x['version'] for x in paquetes]}))


if __name__ == '__main__':
    main()
