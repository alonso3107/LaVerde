-- Ampliación aditiva: no modifica 001 ni los registros manuales anteriores.
-- Laboratorio de tres voluntarios. Sin fotos, embeddings en claro o índices de optimización.

CREATE TABLE laverde.facial_perfiles (
  id uuid PRIMARY KEY,
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^V0[1-3]$'),
  nombre_demostracion text NOT NULL CHECK (char_length(nombre_demostracion) BETWEEN 1 AND 60),
  trabajador_id uuid UNIQUE REFERENCES laverde.catalogo_trabajadores (id),
  conservacion_hasta date NOT NULL,
  activo boolean NOT NULL DEFAULT false,
  version_activa text CHECK (version_activa ~ '^[A-Za-z0-9._-]{1,64}$'),
  creado_por uuid NOT NULL REFERENCES laverde.usuarios (id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  activado_en timestamptz,
  desactivado_en timestamptz,
  CHECK (NOT activo OR (version_activa IS NOT NULL AND trabajador_id IS NOT NULL)),
  CHECK (activo = (activado_en IS NOT NULL AND desactivado_en IS NULL))
);

CREATE TABLE laverde.facial_plantillas (
  perfil_id uuid NOT NULL REFERENCES laverde.facial_perfiles (id),
  version_galeria text NOT NULL CHECK (version_galeria ~ '^[A-Za-z0-9._-]{1,64}$'),
  modelo_sha256 text NOT NULL CHECK (modelo_sha256 ~ '^[0-9a-f]{64}$'),
  algoritmo text NOT NULL CHECK (algoritmo = 'A256GCM'),
  key_id text NOT NULL CHECK (key_id ~ '^[A-Za-z0-9._-]{1,64}$'),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  etiqueta bytea NOT NULL CHECK (octet_length(etiqueta) = 16),
  cifrado bytea NOT NULL CHECK (octet_length(cifrado) = 512),
  dimension smallint NOT NULL CHECK (dimension = 128),
  creado_por uuid NOT NULL REFERENCES laverde.usuarios (id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (perfil_id, version_galeria)
);

-- Una versión activa solo puede pertenecer al mismo perfil.
ALTER TABLE laverde.facial_perfiles ADD CONSTRAINT facial_version_del_perfil
  FOREIGN KEY (id, version_activa)
  REFERENCES laverde.facial_plantillas (perfil_id, version_galeria);

CREATE TABLE laverde.facial_perfil_cambios (
  id uuid PRIMARY KEY,
  perfil_id uuid NOT NULL REFERENCES laverde.facial_perfiles (id),
  accion text NOT NULL CHECK (accion IN ('crear', 'guardar_plantilla', 'vincular', 'activar', 'desactivar', 'retirar_plantillas')),
  version_galeria text CHECK (version_galeria ~ '^[A-Za-z0-9._-]{1,64}$'),
  autor_id uuid NOT NULL REFERENCES laverde.usuarios (id),
  motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 1 AND 240),
  creado_en timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE laverde.facial_capturas (
  id uuid PRIMARY KEY,
  propietario_id uuid NOT NULL REFERENCES laverde.usuarios (id),
  guardia_id uuid NOT NULL REFERENCES laverde.guardias (id),
  dispositivo_id uuid NOT NULL REFERENCES laverde.catalogo_dispositivos (id),
  fuente text NOT NULL CHECK (fuente IN ('vivo', 'video_prueba')),
  estado text NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'detenida')),
  modelo_sha256 text NOT NULL CHECK (modelo_sha256 ~ '^[0-9a-f]{64}$'),
  version_galeria text CHECK (version_galeria ~ '^[A-Za-z0-9._-]{1,64}$'),
  version_calibracion text CHECK (version_calibracion ~ '^[A-Za-z0-9._-]{1,64}$'),
  ultima_secuencia integer NOT NULL DEFAULT 0 CHECK (ultima_secuencia BETWEEN 0 AND 1000000000),
  creada_en timestamptz NOT NULL DEFAULT now(),
  detenida_en timestamptz,
  CHECK ((estado = 'detenida') = (detenida_en IS NOT NULL))
);

CREATE TABLE laverde.facial_observaciones (
  id uuid PRIMARY KEY,
  captura_id uuid NOT NULL REFERENCES laverde.facial_capturas (id),
  secuencia integer NOT NULL CHECK (secuencia BETWEEN 1 AND 1000000000),
  huella_jpeg bytea NOT NULL CHECK (octet_length(huella_jpeg) = 32),
  estado text NOT NULL CHECK (estado IN ('espera', 'revision', 'propuesta')),
  motivo text NOT NULL CHECK (motivo ~ '^[a-z_]{1,80}$'),
  perfil_id uuid REFERENCES laverde.facial_perfiles (id),
  similitud double precision CHECK (similitud BETWEEN -1.000001 AND 1.000001),
  centro_x double precision CHECK (centro_x BETWEEN 0 AND 1),
  tipo_cruce text CHECK (tipo_cruce IN ('ingreso', 'salida')),
  id_cruce uuid UNIQUE,
  tiempo_fuente_ms integer CHECK (tiempo_fuente_ms BETWEEN 0 AND 86400000),
  duracion_vision_ms double precision CHECK (duracion_vision_ms BETWEEN 0 AND 60000),
  ocurrido_en timestamptz NOT NULL,
  recibida_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (captura_id, secuencia),
  CHECK ((tipo_cruce IS NULL) = (id_cruce IS NULL)),
  CHECK (tipo_cruce IS NULL OR (perfil_id IS NOT NULL AND estado = 'propuesta'))
);

CREATE TABLE laverde.facial_decisiones (
  id uuid PRIMARY KEY,
  observacion_id uuid NOT NULL REFERENCES laverde.facial_observaciones (id),
  accion text NOT NULL CHECK (accion IN ('confirmar', 'rechazar')),
  metodo text NOT NULL CHECK (metodo IN ('automatico', 'operador')),
  perfil_id uuid REFERENCES laverde.facial_perfiles (id),
  evento_id uuid UNIQUE REFERENCES laverde.bitacora (id),
  autor_id uuid NOT NULL REFERENCES laverde.usuarios (id),
  motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 1 AND 240),
  sustituye_a uuid,
  creada_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (observacion_id, id),
  -- Una decisión inicial y una sola sucesora por cada decisión anterior.
  UNIQUE NULLS NOT DISTINCT (observacion_id, sustituye_a),
  FOREIGN KEY (observacion_id, sustituye_a)
    REFERENCES laverde.facial_decisiones (observacion_id, id),
  CHECK (sustituye_a IS NULL OR sustituye_a <> id),
  CHECK ((accion = 'confirmar') = (evento_id IS NOT NULL)),
  CHECK (accion <> 'confirmar' OR perfil_id IS NOT NULL),
  CHECK (metodo <> 'automatico' OR (accion = 'confirmar' AND sustituye_a IS NULL))
);

-- lv_app no es propietario, no tiene DDL ni permisos para borrar/reescribir auditoría.
GRANT SELECT, INSERT ON laverde.facial_perfiles, laverde.facial_plantillas,
  laverde.facial_perfil_cambios, laverde.facial_capturas,
  laverde.facial_observaciones, laverde.facial_decisiones TO lv_app;
GRANT UPDATE (trabajador_id, activo, version_activa, activado_en, desactivado_en)
  ON laverde.facial_perfiles TO lv_app;
GRANT UPDATE (estado, detenida_en, ultima_secuencia) ON laverde.facial_capturas TO lv_app;
-- La retirada física acordada y restauración quedan bajo un procedimiento del migrador.
-- No se almacena la clave de cifrado ni se concede DELETE a la cuenta de ejecución.
