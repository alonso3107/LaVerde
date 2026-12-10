import { setTimeout as esperar } from 'node:timers/promises';

export async function sincronizarGaleriaEnVision({ repo, vision, log = () => {} }) {
  const estado = await vision.estado();
  const galeria = await repo.cargarGaleriaActiva(estado.versionModelos);
  if (!galeria) {
    log(JSON.stringify({ event: 'galeria_sin_perfiles_activos', versionModelos: estado.versionModelos }));
    return { cargada: false, perfiles: 0, version: null, yaVigente: false };
  }
  const perfiles = Object.keys(galeria.referencias).length;
  try {
    if (estado.versionGaleria === galeria.version) {
      return { cargada: true, perfiles, version: galeria.version, yaVigente: true };
    }
    await vision.cargarGaleria(galeria);
    log(JSON.stringify({ event: 'galeria_hidratada', version: galeria.version, perfiles }));
    return { cargada: true, perfiles, version: galeria.version, yaVigente: false };
  } finally {
    for (const vector of Object.values(galeria.referencias)) vector.fill(0);
  }
}

export async function iniciarSincronizacionGaleria({ repo, vision, log = () => {}, intentos = 5, esperaMs = 1000 }) {
  for (let i = 1; i <= intentos; i++) {
    try {
      return await sincronizarGaleriaEnVision({ repo, vision, log });
    } catch (error) {
      log(JSON.stringify({ event: 'galeria_sync_reintento', intento: i, codigo: error.codigo ?? error.message }));
      if (i < intentos) await esperar(esperaMs);
    }
  }
  return { cargada: false, perfiles: 0, version: null, yaVigente: false };
}
