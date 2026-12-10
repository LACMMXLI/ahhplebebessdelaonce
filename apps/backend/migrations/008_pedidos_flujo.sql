-- Flujo completo del pedido: seguimiento para el cliente, impresión de tickets y tiempos por estado.

-- Código secreto para que el cliente siga su pedido sin iniciar sesión (no se puede adivinar con el folio).
ALTER TABLE pedidos ADD COLUMN codigo TEXT;
UPDATE pedidos SET codigo = substr(md5(random()::text || id::text || clock_timestamp()::text), 1, 16) WHERE codigo IS NULL;
ALTER TABLE pedidos ALTER COLUMN codigo SET NOT NULL;
CREATE UNIQUE INDEX pedidos_codigo_idx ON pedidos(codigo);

-- Cuándo se imprimió (evita que dos equipos impriman el mismo pedido) y cuándo cambió de estado.
ALTER TABLE pedidos ADD COLUMN impreso_at    TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN preparando_at TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN listo_at      TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN entregado_at  TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN cancelado_at  TIMESTAMPTZ;

-- Los pedidos que ya existían se dan por impresos para que no salgan todos de golpe en la impresora.
UPDATE pedidos SET impreso_at = created_at;

INSERT INTO ajustes (clave, valor) VALUES
  ('pedido_minutos', '20')   -- tiempo estimado de preparación; pasado este tiempo el pedido se marca atrasado
ON CONFLICT (clave) DO NOTHING;
