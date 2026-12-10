"""Arranque explícito y de una sola instancia; no descarga pesos ni carga fotos."""
import argparse
from pathlib import Path
import json
from hashlib import sha256
import uvicorn
from .modelos import ModelosOpenCV
from .pipeline import Pipeline
from .contratos import Configuracion
from .seguimiento import ConfiguracionCruce
from .motor import Motor
from .servidor import crear_app, leer_token


def leer_configuracion(ruta=None):
    config, cruce = Configuracion(), ConfiguracionCruce()
    if ruta is not None:
        ruta = Path(ruta)
        if ruta.is_symlink() or not ruta.is_file() or ruta.stat().st_size > 4096:
            raise ValueError('Configuración inválida')
        datos = json.loads(ruta.read_text())
        if not isinstance(datos, dict) or set(datos) != {'imagen', 'cruce'}:
            raise ValueError('Configuración inválida')
        config, cruce = Configuracion(**datos['imagen']), ConfiguracionCruce(**datos['cruce'])
    if config.max_bytes > 512 * 1024 or config.ancho_max > 640 or config.alto_max > 360:
        raise ValueError('La configuración supera los límites del contrato de inferencia')
    return config, cruce


def main():
    raiz = Path(__file__).resolve().parents[3]
    ap = argparse.ArgumentParser()
    ap.add_argument('--token-file', required=True)
    ap.add_argument('--modelos', type=Path, default=raiz / '.runtime/facial/modelos')
    ap.add_argument('--config', type=Path, help='Configuración privada obtenida tras calibración; ausente bloquea aceptación')
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=8000)
    args = ap.parse_args()
    # El secreto se valida antes de cargar modelos. No se imprime su contenido.
    token = leer_token(args.token_file)
    config, cruce = leer_configuracion(args.config)
    manifest = raiz / 'vision/recursos.lock.json'
    modelos = ModelosOpenCV(args.modelos, manifest)
    motor = Motor(Pipeline(modelos, config), cruce, version_modelos=sha256(manifest.read_bytes()).hexdigest())
    # Sin reload/workers múltiples: el seguimiento es RAM y el detector es mutable.
    uvicorn.run(crear_app(motor, token), host=args.host, port=args.port, workers=1, access_log=False,
                proxy_headers=False, limit_concurrency=16, timeout_keep_alive=5,
                h11_max_incomplete_event_size=16 * 1024)


if __name__ == '__main__':
    main()
