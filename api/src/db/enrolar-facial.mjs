// Enrolamiento controlado de laboratorio: cifra plantilla AES-256-GCM en PostgreSQL y activa perfil.
// Nunca imprime claves ni vectores biométricos. Requiere archivo privado 0600 generado por calibrar_laboratorio.py.
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { configBd } from '../config.mjs';
import { leerArchivoPrivado, leerTokenVision } from '../vision/secretos.mjs';
import { leerClavePlantillas } from '../vision/plantillas.mjs';
import { crearRepositorioFacial } from '../vision/repositorio.mjs';
import { crearClienteVision } from '../vision/cliente.mjs';
import { sincronizarGaleriaEnVision } from '../vision/galeria.mjs';

function leerArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!k?.startsWith('--') || !v) throw new Error('Uso: --plantilla <json> --nombre <nombre> --trabajador <TRB-XX> --conservacion-hasta <YYYY-MM-DD> [--usuario operador]');
    out[k.slice(2)] = v;
  }
  return out;
}

export async function enrolarDesdeArchivo({ db, clave, keyId, rutaPlantilla, nombre, codigoTrabajador, conservacionHasta, usuarioAutor = 'operador', vision = null }) {
  const bruto = leerArchivoPrivado(rutaPlantilla, 64 * 1024);
  let datos;
  try { datos = JSON.parse(bruto.toString('utf8')); }
  finally { bruto.fill(0); }
  if (!datos || !/^V0[1-3]$/.test(datos.codigo) || !Array.isArray(datos.vector) || datos.vector.length !== 128)
    throw new Error('ARCHIVO_PLANTILLA_INVALIDO');

  const repo = crearRepositorioFacial(db, { clave, keyId });
  try {
    const { rows: [autor] } = await db.query('SELECT id FROM laverde.usuarios WHERE usuario=$1 AND activo', [usuarioAutor]);
    if (!autor) throw new Error('AUTOR_NO_ENCONTRADO');
    const { rows: [trabajador] } = await db.query(
      'SELECT id, codigo, nombre FROM laverde.catalogo_trabajadores WHERE codigo=$1 AND activo', [codigoTrabajador]);
    if (!trabajador) throw new Error('TRABAJADOR_NO_ENCONTRADO');

    const { rows: existentes } = await db.query('SELECT id FROM laverde.facial_perfiles WHERE codigo=$1', [datos.codigo]);
    const perfilId = existentes.length
      ? existentes[0].id
      : (await repo.crearPerfil({ codigo: datos.codigo, nombreDemostracion: nombre, conservacionHasta, autorId: autor.id })).id;

    const plantilla = await repo.guardarPlantillaCandidata({
      perfilId, versionGaleria: datos.versionGaleria, modeloSha256: datos.modeloSha256,
      vector: datos.vector, autorId: autor.id,
    });
    const activo = await repo.activarPerfil({
      perfilId, trabajadorId: trabajador.id, versionGaleria: datos.versionGaleria,
      autorId: autor.id, motivo: `Enrolamiento laboratorio vigente hasta ${conservacionHasta}`,
    });
    const sync = vision ? await sincronizarGaleriaEnVision({ repo, vision }) : null;
    return { perfilId: activo.id, codigo: activo.codigo, nombreDemostracion: activo.nombreDemostracion,
      trabajadorCodigo: trabajador.codigo, versionActiva: activo.versionActiva,
      conservacionHasta, plantillaEstado: plantilla.estado, galeriaSincronizada: Boolean(sync?.cargada) };
  } finally {
    datos.vector.fill(0);
    repo.cerrar();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = leerArgs(process.argv.slice(2));
  const clave = leerClavePlantillas(process.env.LV_FACIAL_CLAVE_FILE);
  const db = new pg.Pool(configBd('LV_DB_PASSWORD_FILE'));
  const vision = process.env.LV_VISION_TOKEN_FILE ? crearClienteVision({
    url: process.env.LV_VISION_URL ?? 'http://127.0.0.1:8000',
    token: leerTokenVision(process.env.LV_VISION_TOKEN_FILE),
  }) : null;
  try {
    const res = await enrolarDesdeArchivo({
      db, clave, keyId: process.env.LV_FACIAL_KEY_ID ?? 'v1',
      rutaPlantilla: args.plantilla, nombre: args.nombre, codigoTrabajador: args.trabajador,
      conservacionHasta: args['conservacion-hasta'], usuarioAutor: args.usuario ?? 'operador', vision,
    });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    clave.fill(0);
    await db.end();
  }
}
