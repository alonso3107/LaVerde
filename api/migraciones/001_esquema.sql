-- Esquema del prototipo local. Lo ejecuta lv_migrador, propietario del esquema laverde.
-- Sin índices secundarios de rendimiento: solo los que crean PK y UNIQUE.

CREATE TABLE laverde.usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario text NOT NULL UNIQUE CHECK (usuario ~ '^[a-z][a-z0-9_]{2,31}$'),
  rol text NOT NULL CHECK (rol IN ('operador_registro', 'lector_tablero')),
  hash_credencial text NOT NULL,
  activo boolean NOT NULL DEFAULT true,
  intentos_fallidos integer NOT NULL DEFAULT 0 CHECK (intentos_fallidos >= 0),
  bloqueado_hasta timestamptz,
  creado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE laverde.sesiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hash_token bytea NOT NULL UNIQUE CHECK (octet_length(hash_token) = 32),
  usuario_id uuid NOT NULL REFERENCES laverde.usuarios (id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  expira_en timestamptz NOT NULL,
  revocada_en timestamptz,
  CHECK (expira_en > creada_en)
);

CREATE TABLE laverde.catalogo_trabajadores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^TRB-[0-9]{2}$'),
  nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
  rol_laboral text NOT NULL
    CHECK (rol_laboral IN ('capataz', 'perforista', 'ayudante', 'winchero', 'carrero')),
  activo boolean NOT NULL DEFAULT true,
  ficticio boolean NOT NULL DEFAULT true CHECK (ficticio)
);

CREATE TABLE laverde.catalogo_dispositivos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^DSP-[0-9]{2}$'),
  descripcion text NOT NULL CHECK (char_length(descripcion) BETWEEN 1 AND 120),
  activo boolean NOT NULL DEFAULT true,
  ficticio boolean NOT NULL DEFAULT true CHECK (ficticio)
);

CREATE TABLE laverde.catalogo_parametros (
  clave text NOT NULL CHECK (clave ~ '^[a-z][a-z0-9_.]{2,63}$'),
  version integer NOT NULL CHECK (version >= 1),
  valor jsonb NOT NULL,
  vigente_desde timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clave, version)
);

CREATE TABLE laverde.guardias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 80),
  estado text NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'cerrada')),
  abierta_en timestamptz NOT NULL DEFAULT now(),
  cerrada_en timestamptz,
  abierta_por uuid NOT NULL REFERENCES laverde.usuarios (id),
  CHECK ((estado = 'cerrada') = (cerrada_en IS NOT NULL))
);

CREATE TABLE laverde.guardia_trabajadores (
  guardia_id uuid NOT NULL REFERENCES laverde.guardias (id),
  trabajador_id uuid NOT NULL REFERENCES laverde.catalogo_trabajadores (id),
  agregado_en timestamptz NOT NULL DEFAULT now(),
  agregado_por uuid NOT NULL REFERENCES laverde.usuarios (id),
  PRIMARY KEY (guardia_id, trabajador_id)
);

CREATE TABLE laverde.bitacora (
  id uuid PRIMARY KEY,
  guardia_id uuid NOT NULL,
  trabajador_id uuid NOT NULL,
  dispositivo_id uuid NOT NULL REFERENCES laverde.catalogo_dispositivos (id),
  tipo text NOT NULL CHECK (tipo IN ('ingreso', 'salida')),
  ocurrido_en timestamptz NOT NULL,
  recibido_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  corrige_a uuid REFERENCES laverde.bitacora (id),
  registrado_por uuid NOT NULL REFERENCES laverde.usuarios (id),
  huella bytea NOT NULL CHECK (octet_length(huella) = 32),
  FOREIGN KEY (guardia_id, trabajador_id)
    REFERENCES laverde.guardia_trabajadores (guardia_id, trabajador_id)
);

CREATE TABLE laverde.presencia (
  guardia_id uuid NOT NULL,
  trabajador_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'fuera' CHECK (estado IN ('fuera', 'dentro')),
  ultimo_evento_id uuid REFERENCES laverde.bitacora (id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guardia_id, trabajador_id),
  FOREIGN KEY (guardia_id, trabajador_id)
    REFERENCES laverde.guardia_trabajadores (guardia_id, trabajador_id)
);

-- Rol de ejecución: sin DDL, sin UPDATE ni DELETE de bitácora.
GRANT SELECT ON laverde.catalogo_trabajadores, laverde.catalogo_dispositivos,
  laverde.catalogo_parametros TO lv_app;
GRANT SELECT, UPDATE (intentos_fallidos, bloqueado_hasta) ON laverde.usuarios TO lv_app;
GRANT SELECT, INSERT ON laverde.sesiones TO lv_app;
GRANT UPDATE (revocada_en) ON laverde.sesiones TO lv_app;
GRANT SELECT, INSERT ON laverde.guardias TO lv_app;
-- FOR SHARE exige UPDATE sobre alguna columna; también habilita el cierre de guardia.
GRANT UPDATE (estado, cerrada_en) ON laverde.guardias TO lv_app;
GRANT SELECT, INSERT ON laverde.guardia_trabajadores TO lv_app;
GRANT SELECT, INSERT ON laverde.bitacora TO lv_app;
GRANT SELECT, INSERT ON laverde.presencia TO lv_app;
GRANT UPDATE (estado, ultimo_evento_id, actualizado_en) ON laverde.presencia TO lv_app;
