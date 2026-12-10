-- Separar la observación de visión del resultado de las reglas de negocio.
-- Conserva la migración 002 y todas sus filas. Sin índices de optimización.
ALTER TABLE laverde.facial_observaciones
  ADD COLUMN resultado_registro text NOT NULL DEFAULT 'sin_movimiento'
    CHECK (resultado_registro IN ('sin_movimiento', 'revision', 'confirmado')),
  ADD COLUMN motivo_registro text NOT NULL DEFAULT 'sin_cruce'
    CHECK (motivo_registro ~ '^[a-z_]{1,80}$');
