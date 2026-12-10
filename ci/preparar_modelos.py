"""Prepara únicamente los modelos públicos fijados para las pruebas de CI."""
from hashlib import sha256
import json
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
DESTINO = ROOT / '.runtime' / 'facial' / 'modelos'


def preparar():
    lista = json.loads((ROOT / 'vision' / 'recursos.lock.json').read_text())['modelos']
    if {item['nombre'] for item in lista} != {'yunet', 'sface'} or len(lista) != 2:
        raise ValueError('Se requieren exactamente YuNet y SFace')
    DESTINO.mkdir(parents=True, exist_ok=True, mode=0o700)
    for item in lista:
        archivo, url = item['archivo'], item['url']
        if Path(archivo).name != archivo or urlparse(url).hostname != 'media.githubusercontent.com' or not url.startswith('https://'):
            raise ValueError('Ruta o servidor del modelo inválido')
        destino = DESTINO / archivo
        if destino.is_symlink():
            raise ValueError('No se admiten enlaces simbólicos')
        if destino.exists():
            datos = destino.read_bytes()
        else:
            with urlopen(url, timeout=90) as respuesta:
                datos = respuesta.read(item['bytes'] + 1)
        if len(datos) != item['bytes'] or sha256(datos).hexdigest() != item['sha256']:
            raise ValueError(f'Modelo {item["nombre"]}: tamaño o huella no coinciden')
        if not destino.exists():
            with destino.open('xb') as salida:
                salida.write(datos)
        print(f'Modelo {item["nombre"]} verificado')


if __name__ == '__main__':
    preparar()
