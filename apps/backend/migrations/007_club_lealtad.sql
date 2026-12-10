-- Club de lealtad: clientes registrados, puntos, recompensas, canjes y avisos.

CREATE TABLE clientes (
  id                 SERIAL PRIMARY KEY,
  nombre             TEXT NOT NULL,
  telefono           TEXT NOT NULL UNIQUE,              -- 10 dígitos, sin lada de país
  email              TEXT NOT NULL DEFAULT '',
  fecha_nacimiento   DATE NOT NULL,
  codigo             TEXT NOT NULL UNIQUE,              -- código de socio (va en el QR de su tarjeta)
  puntos             INTEGER NOT NULL DEFAULT 0 CHECK (puntos >= 0),
  puntos_historicos  INTEGER NOT NULL DEFAULT 0,        -- total ganado: define el nivel
  notas              TEXT NOT NULL DEFAULT '',          -- notas internas del negocio
  activo             BOOLEAN NOT NULL DEFAULT true,
  acepta_promos      BOOLEAN NOT NULL DEFAULT true,
  ultimo_bono_cumple INTEGER,                           -- año del último regalo de cumpleaños
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  ultima_actividad   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX clientes_nombre_idx ON clientes (lower(nombre));

CREATE TABLE recompensas (
  id          SERIAL PRIMARY KEY,
  nombre      TEXT NOT NULL,
  descripcion TEXT NOT NULL DEFAULT '',
  tipo        TEXT NOT NULL DEFAULT 'producto' CHECK (tipo IN ('producto','descuento','experiencia')),
  costo       INTEGER NOT NULL CHECK (costo > 0),
  platillo_id INTEGER REFERENCES platillos(id) ON DELETE SET NULL,
  emoji       TEXT NOT NULL DEFAULT '🎁',
  activa      BOOLEAN NOT NULL DEFAULT true,
  orden       INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE canjes (
  id            SERIAL PRIMARY KEY,
  cliente_id    INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  recompensa_id INTEGER REFERENCES recompensas(id) ON DELETE SET NULL,
  nombre        TEXT NOT NULL,                          -- copia: se conserva aunque cambie la recompensa
  emoji         TEXT NOT NULL DEFAULT '🎁',
  costo         INTEGER NOT NULL,
  codigo        TEXT NOT NULL UNIQUE,
  estado        TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','entregado','cancelado')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX canjes_estado_idx ON canjes (estado, created_at DESC);
CREATE INDEX canjes_cliente_idx ON canjes (cliente_id, created_at DESC);

CREATE TABLE movimientos_puntos (
  id          SERIAL PRIMARY KEY,
  cliente_id  INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  puntos      INTEGER NOT NULL,
  tipo        TEXT NOT NULL CHECK (tipo IN ('registro','compra','ajuste','canje','devolucion','cumple')),
  descripcion TEXT NOT NULL DEFAULT '',
  pedido_id   INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
  canje_id    INTEGER REFERENCES canjes(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX movimientos_cliente_idx ON movimientos_puntos (cliente_id, created_at DESC);

-- Avisos: una campaña (o aviso automático) y a quién le llegó.
CREATE TABLE notificaciones (
  id         SERIAL PRIMARY KEY,
  titulo     TEXT NOT NULL,
  mensaje    TEXT NOT NULL DEFAULT '',
  tipo       TEXT NOT NULL DEFAULT 'promo' CHECK (tipo IN ('promo','premio','recordatorio','cumple','sistema')),
  segmento   TEXT NOT NULL DEFAULT 'todos',
  automatica BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE notificacion_destinos (
  notificacion_id INTEGER NOT NULL REFERENCES notificaciones(id) ON DELETE CASCADE,
  cliente_id      INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  leida_at        TIMESTAMPTZ,
  PRIMARY KEY (notificacion_id, cliente_id)
);
CREATE INDEX notif_dest_cliente_idx ON notificacion_destinos (cliente_id, leida_at);

-- Pedidos del menú hechos por un socio: suman puntos cuando se marcan como entregados.
ALTER TABLE pedidos ADD COLUMN cliente_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL;
ALTER TABLE pedidos ADD COLUMN puntos_otorgados INTEGER NOT NULL DEFAULT 0;

INSERT INTO ajustes (clave, valor) VALUES
  ('club_activo', 'true'),
  ('club_pesos_por_punto', '10'),   -- 1 punto por cada $10
  ('club_bono_registro', '50'),
  ('club_bono_cumple', '100')
ON CONFLICT (clave) DO NOTHING;

-- Recompensas iniciales (el dueño las edita o borra desde el panel)
INSERT INTO recompensas (nombre, descripcion, tipo, costo, emoji, orden) VALUES
  ('Refresco gratis', 'Un refresco de la casa con tu pedido.', 'producto', 80, '🥤', 1),
  ('Papas fritas gratis', 'Una orden de papas fritas.', 'producto', 150, '🍟', 2),
  ('$50 de descuento', 'Descuento de $50 en tu cuenta.', 'descuento', 300, '💸', 3),
  ('Hamburguesa sencilla gratis', 'La clásica que nunca falla, por cuenta de la casa.', 'producto', 450, '🍔', 4),
  ('Pasa primero en la fila', 'Tu siguiente pedido se prepara con prioridad.', 'experiencia', 200, '⚡', 5);
