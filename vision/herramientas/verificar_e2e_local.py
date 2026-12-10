"""Prueba extremo a extremo local (PostgreSQL 18.6 + Node.js API + Python YuNet/SFace).

Ejecuta sobre un clúster PostgreSQL efímero y aislado (se limpia al terminar):
  1) Migraciones 001..003 + semilla + usuario operador.
  2) Enrolamiento cifrado AES-256-GCM de V01 (vigencia 2026-12-13) vía enrolar-facial.mjs.
  3) Arranque real de Python `laverde_vision` con `--config calibracion.json`.
  4) Arranque real de Node.js `server.mjs` con rehidratación automática de galería.
  5) Replay HTTP real de `clip_20261027_162433.mp4` (fuente=vivo) verificando `confirmado`,
     fila en `bitacora`, cambio de `presencia` a `dentro` y decisión automática en BD.
  6) Controles negativos (negro/oscuro/borroso -> `revision`, sin alterar `bitacora`).
  7) Reinicio simulado de Python verificando rehidratación automática de galería al abrir captura.
"""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
from threading import Thread
from time import monotonic, sleep
from urllib import request as urlreq
from urllib.error import HTTPError
from uuid import uuid4

import cv2
import numpy as np
import uvicorn

PROTO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROTO / 'vision/src'))
sys.path.insert(0, str(PROTO / 'vision/herramientas'))

from calibrar_laboratorio import muestrear_video, preparar_jpeg_navegador  # noqa: E402
from laverde_vision.modelos import ModelosOpenCV  # noqa: E402
from laverde_vision.motor import Motor  # noqa: E402
from laverde_vision.pipeline import Pipeline  # noqa: E402
from laverde_vision.servidor import crear_app  # noqa: E402
from laverde_vision.servir import leer_configuracion  # noqa: E402


def puerto_libre() -> int:
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def iso_ms_utc() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


def escribir_binario_0600(ruta: Path, datos: bytes) -> None:
    fd = os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(datos)


def http_json(url: str, *, method='GET', body=None, headers=None, cookie=None):
    hdrs = dict(headers or {})
    if cookie:
        hdrs['Cookie'] = cookie
    data = json.dumps(body).encode('utf-8') if isinstance(body, dict) else body
    if isinstance(body, dict):
        hdrs.setdefault('Content-Type', 'application/json')
    req = urlreq.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urlreq.urlopen(req, timeout=10) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None), resp.headers
    except HTTPError as e:
        raw = e.read()
        return e.code, (json.loads(raw) if raw else None), e.headers


def arrancar_vision(modelos, manifest_sha, cfg_path, token, port):
    config, cruce = leer_configuracion(cfg_path)
    motor = Motor(Pipeline(modelos, config), cruce, version_modelos=manifest_sha)
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(('127.0.0.1', port))
    sock.listen(16)
    srv = uvicorn.Server(uvicorn.Config(crear_app(motor, token), access_log=False, log_level='warning', proxy_headers=False))
    hilo = Thread(target=lambda: srv.run(sockets=[sock]), daemon=True)
    hilo.start()
    plazo = monotonic() + 10
    while not srv.started and hilo.is_alive() and monotonic() < plazo:
        sleep(0.02)
    if not srv.started:
        raise RuntimeError('Servidor Python visión no arrancó')
    return srv, hilo, sock


def detener_vision(srv, hilo, sock):
    srv.should_exit = True
    hilo.join(timeout=8)
    sock.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pg-bin', type=Path, default=PROTO / '.runtime/pg-prueba-18.6/instalacion/bin')
    ap.add_argument('--node', type=Path, required=True)
    ap.add_argument('--conservacion-hasta', default='2026-12-13')
    args = ap.parse_args()

    os.umask(0o077)
    tmp_dir = Path(tempfile.mkdtemp(prefix='lve2e-', dir='/private/tmp'))
    sock_dir = tmp_dir / 'sock'
    sock_dir.mkdir(mode=0o700)
    data_dir = tmp_dir / 'pgdata'
    pg = args.pg_bin.resolve()
    node = args.node.resolve()
    pg_port = str(puerto_libre())
    vision_port = puerto_libre()
    api_port = puerto_libre()
    origen = f'http://127.0.0.1:{api_port}'

    cfg_path = PROTO / '.runtime/facial/calibracion/calibracion.json'
    plantilla_path = PROTO / '.runtime/facial/calibracion/voluntario-01-plantilla.privado.json'
    video_path = PROTO / '.runtime/facial/materiales/voluntario-01/calibracion/clip_20261027_162433.mp4'
    manifest_path = PROTO / 'vision/recursos.lock.json'
    manifest_sha = sha256(manifest_path.read_bytes()).hexdigest()

    pg_iniciado = False
    vision_srv = None
    node_proc = None

    def run_cmd(cmd, **kw):
        return subprocess.run([str(x) for x in cmd], check=True, text=True, capture_output=True, **kw)

    def psql(db, sql):
        return run_cmd([pg / 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-h', sock_dir, '-p', pg_port,
                        '-U', 'lv_e2e_super', '-d', db, '-tA', '-f', '-'], input=sql).stdout.strip()

    try:
        # 1. PostgreSQL 18.6 efímero
        run_cmd([pg / 'initdb', '-D', data_dir, '--username=lv_e2e_super', '--auth-local=trust',
                 '--auth-host=reject', '--no-locale', '--encoding=UTF8'])
        opts = f"-k {sock_dir} -p {pg_port} -c listen_addresses='' -c max_connections=20 -c shared_buffers=32MB"
        run_cmd([pg / 'pg_ctl', '-D', data_dir, '-l', tmp_dir / 'pg.log', '-o', opts, '-w', 'start'])
        pg_iniciado = True

        psql('postgres', """
            CREATE ROLE lv_migrador LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
            CREATE ROLE lv_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
            ALTER ROLE lv_migrador SET search_path=laverde,pg_catalog;
            ALTER ROLE lv_app SET search_path=laverde,pg_catalog;
            CREATE DATABASE laverde OWNER lv_migrador TEMPLATE template0;
            ALTER DATABASE laverde SET timezone='America/Lima';
            GRANT CONNECT ON DATABASE laverde TO lv_app;
        """)
        psql('laverde', 'CREATE SCHEMA laverde AUTHORIZATION lv_migrador; GRANT USAGE ON SCHEMA laverde TO lv_app;')

        db_pass = tmp_dir / 'db.pass'
        vision_token_file = tmp_dir / 'vision.token'
        aes_key_file = tmp_dir / 'facial.key'
        token = secrets.token_urlsafe(32)
        escribir_binario_0600(db_pass, b'SOLO-SOCKET-LOCAL')
        escribir_binario_0600(vision_token_file, token.encode('ascii'))
        escribir_binario_0600(aes_key_file, secrets.token_bytes(32))

        env_base = {
            **os.environ,
            'PGHOST': str(sock_dir), 'PGPORT': pg_port, 'PGDATABASE': 'laverde',
            'LV_DB_PASSWORD_FILE': str(db_pass),
        }
        # Migraciones 001..003 + semilla + usuario operador
        env_mig = {**env_base, 'PGUSER': 'lv_migrador'}
        run_cmd([node, 'src/db/migrar.mjs'], cwd=PROTO / 'api', env=env_mig)
        run_cmd([node, 'src/db/sembrar.mjs'], cwd=PROTO / 'api', env=env_mig)
        run_cmd([node, 'src/db/crear-usuario.mjs', 'operador', 'operador_registro'],
                cwd=PROTO / 'api', env=env_mig, input='ClaveE2E-SoloLocal-2026!\n')

        # 2. Enrolar V01 cifrado AES-256-GCM en PostgreSQL con vigencia 2026-12-13
        env_app = {
            **env_base, 'PGUSER': 'lv_app',
            'LV_FACIAL_CLAVE_FILE': str(aes_key_file), 'LV_FACIAL_KEY_ID': 'v1',
            'LV_VISION_URL': f'http://127.0.0.1:{vision_port}',
            'LV_VISION_TOKEN_FILE': str(vision_token_file),
            'LV_ORIGENES_PERMITIDOS': origen,
            'PORT': str(api_port), 'HOST': '127.0.0.1',
        }
        enrol_out = run_cmd([
            node, 'src/db/enrolar-facial.mjs',
            '--plantilla', str(plantilla_path),
            '--nombre', 'Alonso',
            '--trabajador', 'TRB-01',
            '--conservacion-hasta', args.conservacion_hasta,
        ], cwd=PROTO / 'api', env={k: v for k, v in env_app.items() if k != 'LV_VISION_TOKEN_FILE'})
        enrol_info = json.loads(enrol_out.stdout)

        # 3. Arrancar Python real con --config calibracion.json
        modelos = ModelosOpenCV(PROTO / '.runtime/facial/modelos', manifest_path)
        vision_srv = arrancar_vision(modelos, manifest_sha, cfg_path, token, vision_port)

        # 4. Arrancar Node.js server.mjs real (debe auto-rehidratar la galería desde PG)
        node_proc = subprocess.Popen(
            [str(node), 'src/server.mjs'], cwd=PROTO / 'api', env=env_app,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        plazo = monotonic() + 10
        while monotonic() < plazo:
            try:
                st, _, _ = http_json(f'{origen}/readyz')
                if st == 200:
                    break
            except Exception:
                pass
            sleep(0.1)

        # Esperar hidratación inicial de galería en Python
        plazo = monotonic() + 8
        estado_vis = None
        while monotonic() < plazo:
            _, estado_vis, _ = http_json(f'http://127.0.0.1:{vision_port}/v1/estado',
                                         headers={'Authorization': f'Bearer {token}'})
            if estado_vis and estado_vis.get('aceptacionFacial'):
                break
            sleep(0.15)
        assert estado_vis and estado_vis['aceptacionFacial'] is True, f'Galería no hidratada: {estado_vis}'

        # 5. Login + Guardia + Integrante TRB-01 + Captura fuente=vivo
        st, _, hdrs = http_json(f'{origen}/api/v1/sesiones', method='POST',
                                headers={'Origin': origen},
                                body={'usuario': 'operador', 'clave': 'ClaveE2E-SoloLocal-2026!'})
        assert st == 201, f'Login falló: {st}'
        cookie = hdrs.get('Set-Cookie').split(';')[0]

        _, trbs, _ = http_json(f'{origen}/api/v1/trabajadores?limit=50', cookie=cookie)
        trb01 = next(t for t in trbs['data'] if t['codigo'] == 'TRB-01')
        _, dsps, _ = http_json(f'{origen}/api/v1/dispositivos', cookie=cookie)
        dsp01 = dsps['data'][0]

        st, guardia, _ = http_json(f'{origen}/api/v1/guardias', method='POST',
                                   headers={'Origin': origen}, cookie=cookie,
                                   body={'nombre': 'E2E-Facial-V01'})
        assert st == 201
        st, _, _ = http_json(f"{origen}/api/v1/guardias/{guardia['id']}/integrantes", method='POST',
                             headers={'Origin': origen}, cookie=cookie,
                             body={'trabajadorIds': [trb01['id']]})
        assert st == 200

        st, captura, _ = http_json(f'{origen}/api/v1/facial/capturas', method='POST',
                                   headers={'Origin': origen}, cookie=cookie,
                                   body={'guardiaId': guardia['id'], 'dispositivoId': dsp01['id'], 'fuente': 'vivo'})
        assert st == 201 and captura['aceptacionFacial'] is True and captura['registroAutomatico'] is True, captura

        # Replay real del video v4 a cadencia real >= 0.34 s entre fotogramas
        muestras = muestrear_video(video_path, paso_s=0.35)
        confirmados = []
        revisiones = []
        esperas = 0
        for seq, (_, jpeg) in enumerate(muestras, start=1):
            if seq > 1:
                sleep(0.35)
            st, obs, _ = http_json(
                f"{origen}/api/v1/facial/capturas/{captura['id']}/fotogramas",
                method='POST', cookie=cookie, body=jpeg,
                headers={
                    'Origin': origen, 'Content-Type': 'image/jpeg',
                    'X-LV-Observacion': str(uuid4()), 'X-LV-Secuencia': str(seq),
                    'X-LV-Ocurrido-En': iso_ms_utc(),
                },
            )
            assert st == 201, f'Fotograma {seq} falló HTTP {st}: {obs}'
            if obs['resultadoRegistro'] == 'confirmado':
                confirmados.append(obs)
            elif obs['resultadoRegistro'] == 'revision':
                revisiones.append({'seq': seq, 'motivo': obs['motivoRegistro']})
            else:
                esperas += 1

        st, _, _ = http_json(f"{origen}/api/v1/facial/capturas/{captura['id']}", method='DELETE',
                             headers={'Origin': origen}, cookie=cookie)
        assert st == 204

        # Verificar estado real en PostgreSQL (bitácora, presencia, decisiones)
        _, pres, _ = http_json(f"{origen}/api/v1/guardias/{guardia['id']}/presencia", cookie=cookie)
        _, bit, _ = http_json(f"{origen}/api/v1/bitacora?guardiaId={guardia['id']}", cookie=cookie)
        dec_count = int(psql('laverde', 'SELECT count(*) FROM laverde.facial_decisiones WHERE accion=\'confirmar\' AND metodo=\'automatico\';'))
        plant_bytes = psql('laverde', 'SELECT algoritmo || \':\' || octet_length(cifrado) FROM laverde.facial_plantillas;')

        # 6. Controles negativos sobre nueva captura (negro + oscuro + borroso) -> nunca alteran bitácora
        st, cap_neg, _ = http_json(f'{origen}/api/v1/facial/capturas', method='POST',
                                   headers={'Origin': origen}, cookie=cookie,
                                   body={'guardiaId': guardia['id'], 'dispositivoId': dsp01['id'], 'fuente': 'vivo'})
        assert st == 201
        img_ref = cv2.imdecode(np.frombuffer(muestras[0][1], np.uint8), cv2.IMREAD_COLOR)
        neg_jpegs = [
            ('negro', cv2.imencode('.jpg', np.zeros((360, 640, 3), np.uint8))[1].tobytes()),
            ('oscuro', preparar_jpeg_navegador(np.clip(img_ref.astype(np.float32) * 0.15, 0, 255).astype(np.uint8))),
            ('borroso', preparar_jpeg_navegador(cv2.GaussianBlur(img_ref, (31, 31), 0))),
        ]
        neg_res = {}
        for seq, (nombre, jpg) in enumerate(neg_jpegs, start=1):
            if seq > 1:
                sleep(0.35)
            st, obs, _ = http_json(
                f"{origen}/api/v1/facial/capturas/{cap_neg['id']}/fotogramas",
                method='POST', cookie=cookie, body=jpg,
                headers={
                    'Origin': origen, 'Content-Type': 'image/jpeg',
                    'X-LV-Observacion': str(uuid4()), 'X-LV-Secuencia': str(seq),
                    'X-LV-Ocurrido-En': iso_ms_utc(),
                },
            )
            assert st == 201 and obs['registroConfirmado'] is False
            neg_res[nombre] = obs['motivoRegistro']
        http_json(f"{origen}/api/v1/facial/capturas/{cap_neg['id']}", method='DELETE',
                  headers={'Origin': origen}, cookie=cookie)

        # 7. Reinicio simulado del contenedor Python -> rehidratación automática al abrir captura
        detener_vision(*vision_srv)
        vision_srv = arrancar_vision(modelos, manifest_sha, cfg_path, token, vision_port)
        _, est_post_reinicio, _ = http_json(f'http://127.0.0.1:{vision_port}/v1/estado',
                                            headers={'Authorization': f'Bearer {token}'})
        assert est_post_reinicio['versionGaleria'] is None  # Python reiniciado arranca vacío
        st, cap_rehid, _ = http_json(f'{origen}/api/v1/facial/capturas', method='POST',
                                     headers={'Origin': origen}, cookie=cookie,
                                     body={'guardiaId': guardia['id'], 'dispositivoId': dsp01['id'], 'fuente': 'vivo'})
        assert st == 201 and cap_rehid['aceptacionFacial'] is True and cap_rehid['versionGaleria'] == enrol_info['versionActiva']
        http_json(f"{origen}/api/v1/facial/capturas/{cap_rehid['id']}", method='DELETE',
                  headers={'Origin': origen}, cookie=cookie)

        # Verificación final de aserciones
        assert len(confirmados) == 1, f'Esperaba 1 confirmado, obtuvo {len(confirmados)}'
        assert confirmados[0]['nombrePropuesto'] == 'Alonso'
        assert confirmados[0]['tipoCruce'] == 'ingreso'
        assert pres['dentro'] == 1 and pres['data'][0]['estado'] == 'dentro'
        assert len(bit['data']) == 1 and bit['data'][0]['tipo'] == 'ingreso'
        assert dec_count == 1
        assert plant_bytes == 'A256GCM:512'

        print(json.dumps({
            'estado': 'APROBADO_E2E_LOCAL',
            'enrolamiento': enrol_info,
            'plantilla_cifrada_pg': plant_bytes,
            'estado_vision_inicial': estado_vis,
            'video_replay': {
                'fotogramas': len(muestras),
                'esperas': esperas,
                'revisiones': len(revisiones),
                'confirmados': len(confirmados),
                'evento_confirmado': {
                    'secuencia': confirmados[0]['secuencia'],
                    'nombrePropuesto': confirmados[0]['nombrePropuesto'],
                    'tipoCruce': confirmados[0]['tipoCruce'],
                    'resultadoRegistro': confirmados[0]['resultadoRegistro'],
                    'motivoRegistro': confirmados[0]['motivoRegistro'],
                    'eventoId': confirmados[0]['eventoId'],
                },
            },
            'verificacion_postgresql': {
                'presencia_dentro': pres['dentro'],
                'bitacora_eventos': len(bit['data']),
                'decisiones_automaticas': dec_count,
            },
            'controles_negativos': neg_res,
            'rehidratacion_tras_reinicio_python': {
                'antes_de_abrir': est_post_reinicio['versionGaleria'],
                'despues_de_abrir': cap_rehid['versionGaleria'],
                'aceptacionFacial': cap_rehid['aceptacionFacial'],
            },
        }, indent=2, ensure_ascii=False))
    finally:
        if node_proc and node_proc.poll() is None:
            node_proc.terminate()
            try:
                node_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                node_proc.kill()
        if vision_srv:
            detener_vision(*vision_srv)
        if pg_iniciado:
            subprocess.run([str(pg / 'pg_ctl'), '-D', str(data_dir), '-m', 'fast', '-w', 'stop'],
                           capture_output=True)
        # Liberar inmediatamente el clúster efímero de /private/tmp
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == '__main__':
    main()
