import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { configBd } from '../config.mjs';

// Datos ficticios para la demostración. Los roles laborales son los documentados en la entrevista
// (capataz, perforista, ayudante, winchero, carrero); el reparto entre ellos es inventado para la demo
// y no describe la plantilla real de la mina.
export const TRABAJADORES = [
  ['TRB-01', 'Trabajador Ficticio 01', 'capataz'],
  ['TRB-02', 'Trabajador Ficticio 02', 'perforista'],
  ['TRB-03', 'Trabajador Ficticio 03', 'perforista'],
  ['TRB-04', 'Trabajador Ficticio 04', 'perforista'],
  ['TRB-05', 'Trabajador Ficticio 05', 'ayudante'],
  ['TRB-06', 'Trabajador Ficticio 06', 'ayudante'],
  ['TRB-07', 'Trabajador Ficticio 07', 'ayudante'],
  ['TRB-08', 'Trabajador Ficticio 08', 'winchero'],
  ['TRB-09', 'Trabajador Ficticio 09', 'winchero'],
  ['TRB-10', 'Trabajador Ficticio 10', 'carrero'],
  ['TRB-11', 'Trabajador Ficticio 11', 'carrero'],
  ['TRB-12', 'Trabajador Ficticio 12', 'carrero'],
  ['TRB-13', 'Trabajador Ficticio 13', 'carrero'],
];

export const DISPOSITIVOS = [['DSP-01', 'Tablet de prueba del laboratorio (no es un equipo de la mina)']];

// ON CONFLICT DO NOTHING: repetir la semilla no duplica ni sobrescribe datos existentes.
export async function sembrar(cliente) {
  const trabajadores = await cliente.query(
    `INSERT INTO laverde.catalogo_trabajadores (codigo, nombre, rol_laboral)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) ON CONFLICT (codigo) DO NOTHING`,
    [TRABAJADORES.map(t => t[0]), TRABAJADORES.map(t => t[1]), TRABAJADORES.map(t => t[2])]);
  const dispositivos = await cliente.query(
    `INSERT INTO laverde.catalogo_dispositivos (codigo, descripcion)
     SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (codigo) DO NOTHING`,
    [DISPOSITIVOS.map(d => d[0]), DISPOSITIVOS.map(d => d[1])]);
  return { trabajadoresNuevos: trabajadores.rowCount, dispositivosNuevos: dispositivos.rowCount };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cliente = new pg.Client(configBd('LV_DB_PASSWORD_FILE'));
  await cliente.connect();
  try {
    console.log(JSON.stringify(await sembrar(cliente)));
  } finally {
    await cliente.end();
  }
}
