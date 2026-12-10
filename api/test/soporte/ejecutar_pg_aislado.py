"""Crea PostgreSQL nativo privado y detiene solo ese proceso al terminar.

Sin TCP, material biométrico o conexión a Ubuntu. Datos completamente ficticios.
No reutiliza un clúster previo ni borra archivos: conserva logs/dump en .runtime.
"""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
from uuid import uuid4


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--pg-bin',type=Path,required=True)
    ap.add_argument('--node',type=Path,required=True)
    ap.add_argument('--evidencia',type=Path,required=True)
    ap.add_argument('--vision-real',action='store_true',help='Probar cadena HTTP con modelos reales e imagen negra sintética')
    a=ap.parse_args()
    proto=Path(__file__).resolve().parents[3]
    sello=str(uuid4())
    raiz=proto/'.runtime/pruebas-pg'/sello
    raiz.mkdir(mode=0o700,parents=True)
    raiz.parent.chmod(0o700)
    sock=Path(tempfile.mkdtemp(prefix='lvpg-',dir='/private/tmp'))
    data=raiz/'data'
    a.evidencia.mkdir(parents=True,exist_ok=True)
    pg=a.pg_bin.resolve()
    node=a.node.resolve()
    estado={'sello':sello,'fecha_utc':datetime.now(timezone.utc).isoformat(),
        'socket':str(sock),'runtime':str(raiz),'servidorTCP':False,
        'datos':'ficticios; sin biometría','pruebas_aprobadas':False,'servidor_detenido':False}

    def ejecutar(cmd,**kw):
        return subprocess.run([str(x) for x in cmd],check=True,text=True,capture_output=True,**kw)
    def psql(db,sql):
        return ejecutar([pg/'psql','-X','-v','ON_ERROR_STOP=1','-h',sock,'-p','25432',
            '-U','lv_test_super','-d',db,'-tA','-f','-'],input=sql).stdout.strip()
    def snapshot(db):
        sql="""SELECT jsonb_object_agg(tablename, filas) FROM (
          SELECT 'catalogo_trabajadores' AS tablename, (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.catalogo_trabajadores x) AS filas
          UNION ALL SELECT 'bitacora', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.bitacora x)
          UNION ALL SELECT 'presencia', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.guardia_id,x.trabajador_id) FROM laverde.presencia x)
          UNION ALL SELECT 'perfiles', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.facial_perfiles x)
          UNION ALL SELECT 'plantillas', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.perfil_id,x.version_galeria) FROM laverde.facial_plantillas x)
          UNION ALL SELECT 'cambios', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.facial_perfil_cambios x)
          UNION ALL SELECT 'capturas', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.facial_capturas x)
          UNION ALL SELECT 'observaciones', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.facial_observaciones x)
          UNION ALL SELECT 'decisiones', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM laverde.facial_decisiones x)
        ) t;"""
        return sha256(psql(db,sql).encode()).hexdigest()

    iniciado=False
    servidor_vision=None
    hilo_vision=None
    socket_vision=None
    try:
        estado['version']=ejecutar([pg/'postgres','--version']).stdout.strip()
        salida=ejecutar([pg/'initdb','-D',data,'--username=lv_test_super','--auth-local=trust',
            '--auth-host=reject','--no-locale','--encoding=UTF8'])
        (raiz/'initdb.log').write_text(salida.stdout+salida.stderr)
        opciones=f"-k {sock} -p 25432 -c listen_addresses='' -c laverde.test_aislado={sello} -c max_connections=30 -c shared_buffers=32MB"
        ejecutar([pg/'pg_ctl','-D',data,'-l',raiz/'postgres.log','-o',opciones,'-w','start'])
        iniciado=True
        psql('postgres',"""CREATE ROLE lv_migrador LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
          CREATE ROLE lv_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
          ALTER ROLE lv_migrador SET search_path=laverde,pg_catalog;
          ALTER ROLE lv_app SET search_path=laverde,pg_catalog;
          CREATE DATABASE laverde OWNER lv_migrador TEMPLATE template0;
          CREATE DATABASE laverde_facial_prueba OWNER lv_migrador TEMPLATE template0;
          CREATE DATABASE laverde_flujo_prueba OWNER lv_migrador TEMPLATE template0;
          CREATE DATABASE laverde_facial_restaurada OWNER lv_migrador TEMPLATE template0;
        """)
        for db in ['laverde','laverde_facial_prueba','laverde_flujo_prueba','laverde_facial_restaurada']:
            psql('postgres',f"ALTER DATABASE {db} SET timezone='America/Lima'; REVOKE ALL ON DATABASE {db} FROM PUBLIC; GRANT CONNECT ON DATABASE {db} TO lv_app;")
            psql(db,"REVOKE CREATE ON SCHEMA public FROM PUBLIC;")
            if db != 'laverde_facial_restaurada':
                psql(db,"CREATE SCHEMA laverde AUTHORIZATION lv_migrador; GRANT USAGE ON SCHEMA laverde TO lv_app;")
        # Solo un fixture para satisfacer la interfaz de los tests anteriores.
        clave=raiz/'clave-ficticia'
        fd=os.open(clave,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as f:f.write('SOLO-FIXTURE-SOCKET-PRIVADO')
        env={**os.environ,'LV_TEST_DB':'1','PGHOST':str(sock),'PGPORT':'25432',
            'LV_TEST_CLAVE_MIGRADOR_FILE':str(clave),'LV_TEST_CLAVE_APP_FILE':str(clave),
            'LV_TEST_FACIAL_DB':'1','LV_TEST_FACIAL_SOCKET':str(sock),'LV_TEST_SELLO':sello}
        if a.vision_real:
            import sys, socket, secrets
            from threading import Thread
            from time import monotonic, sleep
            sys.path.insert(0,str(proto/'vision/src'))
            import uvicorn, cv2, numpy as np
            from laverde_vision.modelos import ModelosOpenCV
            from laverde_vision.pipeline import Pipeline
            from laverde_vision.motor import Motor
            from laverde_vision.servidor import crear_app
            manifest=proto/'vision/recursos.lock.json'
            motor=Motor(Pipeline(ModelosOpenCV(proto/'.runtime/facial/modelos',manifest)),
                        version_modelos=sha256(manifest.read_bytes()).hexdigest())
            token=secrets.token_urlsafe(32)
            token_file=raiz/'vision-token-ficticio'
            jpeg_file=raiz/'imagen-negra.jpg'
            for file,data_bytes in [(token_file,token.encode()),(jpeg_file,cv2.imencode('.jpg',np.zeros((360,640,3),np.uint8))[1].tobytes())]:
                fd=os.open(file,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                with os.fdopen(fd,'wb') as out:out.write(data_bytes)
            socket_vision=socket.socket()
            socket_vision.bind(('127.0.0.1',0));socket_vision.listen(16)
            servidor_vision=uvicorn.Server(uvicorn.Config(crear_app(motor,token),access_log=False,log_level='warning',proxy_headers=False))
            hilo_vision=Thread(target=lambda:servidor_vision.run(sockets=[socket_vision]),daemon=True)
            hilo_vision.start();plazo=monotonic()+10
            while not servidor_vision.started and hilo_vision.is_alive() and monotonic()<plazo:sleep(.02)
            if not servidor_vision.started:raise RuntimeError('Visión de prueba no inició')
            env.update({'LV_TEST_VISION_REAL':'1','LV_TEST_VISION_URL':f'http://127.0.0.1:{socket_vision.getsockname()[1]}',
                        'LV_TEST_VISION_TOKEN_FILE':str(token_file),'LV_TEST_JPEG_FILE':str(jpeg_file)})
            estado['cadena_real']='Node HTTP, Python/OpenCV y PostgreSQL, solo JPEG negro sintético'
        for nombre,tests in [('regresion_api_pg',['test/integracion.test.mjs']),
                ('persistencia_facial',['test/persistencia_facial.test.mjs']),
                ('flujo_facial',['test/flujo_facial.test.mjs'])]:
            salida=subprocess.run([str(node),'--test',*tests],cwd=proto/'api',env=env,text=True,capture_output=True,timeout=90)
            (a.evidencia/(nombre+'.txt')).write_text(salida.stdout+salida.stderr)
            print(salida.stdout[-5000:],flush=True)
            if salida.returncode:raise RuntimeError(nombre+' falló; revisar evidencia')
        antes=snapshot('laverde_facial_prueba')
        dump=raiz/'ficticia.dump'
        ejecutar([pg/'pg_dump','-h',sock,'-p','25432','-U','lv_test_super','-d','laverde_facial_prueba',
            '--format=custom','--compress=0','--file',dump])
        # El esquema vacío lo preparó el bootstrap. Su dueño es el mismo rol del dump.
        ejecutar([pg/'pg_restore','-h',sock,'-p','25432','-U','lv_test_super','-d','laverde_facial_restaurada',
            '--no-owner','--role=lv_migrador','--exit-on-error',dump])
        despues=snapshot('laverde_facial_restaurada')
        if antes!=despues:raise RuntimeError('La restauración no conserva la huella de filas')
        estado.update({'pruebas_aprobadas':True,'backup_restaurado':True,'huella_filas_original':antes,
            'huella_filas_restaurada':despues,'dump_sha256':sha256(dump.read_bytes()).hexdigest(),
            'dump_bytes':dump.stat().st_size})
    except Exception as exc:
        estado['fallo']=str(exc)
        if isinstance(exc,subprocess.CalledProcessError):
            (raiz/'fallo_comando.log').write_text((exc.stdout or '')+(exc.stderr or ''))
            print((exc.stderr or '')[-2000:],flush=True)
        raise
    finally:
        if servidor_vision:
            servidor_vision.should_exit=True
            hilo_vision.join(timeout=10)
            socket_vision.close()
            estado['servidor_vision_detenido']=not hilo_vision.is_alive()
        if iniciado:
            stop=subprocess.run([str(pg/'pg_ctl'),'-D',str(data),'-m','fast','-w','stop'],text=True,capture_output=True)
            estado['servidor_detenido']=stop.returncode==0
        (a.evidencia/'resultado_pg.json').write_text(json.dumps(estado,indent=2))
        print(json.dumps(estado),flush=True)


if __name__=='__main__':main()
