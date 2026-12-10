import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { imageUrl, thumbUrl } from '../storage.js';
import { HttpError, parse, wrap } from '../http.js';
import { config } from '../config.js';
import { optionalCliente } from '../auth.js';
import { ajustesClub, codigo, puntosPorMonto } from '../club.js';

const router = Router();

export async function loadSettings() {
  const { rows } = await query('SELECT clave, valor FROM ajustes');
  return Object.fromEntries(rows.map((r) => [r.clave, r.valor]));
}

/** Convierte los ajustes guardados como texto a los tipos que usa la API. */
export const presentSettings = (s) => ({
  ...s,
  pedidos_activos: s.pedidos_activos !== 'false',
  club_activo: s.club_activo !== 'false',
  club_pesos_por_punto: Number(s.club_pesos_por_punto) || 10,
  club_bono_registro: Number(s.club_bono_registro) || 0,
  club_bono_cumple: Number(s.club_bono_cumple) || 0,
  pedido_minutos: Number(s.pedido_minutos) || 20,
});

export const googleReviewUrl = (placeId) => `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;

router.get('/settings', wrap(async (_req, res) => {
  const { google_place_id: _oculto, ...publicos } = await loadSettings();
  res.set('Cache-Control', 'no-cache'); // ETag: el navegador revalida y los cambios del dueño se ven al instante
  res.json(presentSettings(publicos));
}));

router.get('/menu', wrap(async (_req, res) => {
  const [cats, dishes] = await Promise.all([
    query('SELECT id, nombre FROM categorias WHERE activa ORDER BY orden, id'),
    query(`SELECT id, categoria_id, nombre, descripcion, precio, imagen_key, agotado
           FROM platillos WHERE activo ORDER BY orden, id`),
  ]);
  const categorias = cats.rows
    .map((c) => ({
      ...c,
      platillos: dishes.rows
        .filter((d) => d.categoria_id === c.id)
        .map(({ imagen_key, categoria_id, ...d }) => ({ ...d, imagen_url: imageUrl(imagen_key), imagen_thumb_url: thumbUrl(imagen_key) })),
    }))
    .filter((c) => c.platillos.length > 0);
  res.set('Cache-Control', 'no-cache');
  res.json({ categorias });
}));

const orderSchema = z.object({
  nombre: z.string().trim().min(1, 'Escribe tu nombre').max(60),
  telefono: z.string().trim().max(25).optional().default(''),
  tipo: z.enum(['llevar', 'aqui']),
  notas: z.string().trim().max(300).optional().default(''),
  items: z.array(z.object({
    id: z.number().int().positive(),
    cantidad: z.number().int().min(1).max(20),
    nota: z.string().trim().max(120).optional().default(''),
  })).min(1, 'El carrito está vacío').max(30),
});

const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: config.ordersLimit, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiados pedidos seguidos. Intenta en unos minutos o llámanos.' },
});

const money = (n) => `$${Number(n).toFixed(2).replace(/\.00$/, '')}`;

export function whatsappMessage(pedido, items) {
  const lines = [
    `¡Hola! Quiero hacer un pedido (#${pedido.id})`,
    `Nombre: ${pedido.cliente_nombre}`,
    `Tipo: ${pedido.tipo === 'llevar' ? 'Para llevar' : 'Para comer aquí'}`,
    '',
    ...items.map((i) => `• ${i.cantidad} x ${i.nombre} — ${money(i.precio_unitario * i.cantidad)}${i.nota ? ` (${i.nota})` : ''}`),
    '',
    `Total: ${money(pedido.total)}`,
  ];
  if (pedido.notas) lines.push(`Notas: ${pedido.notas}`);
  return lines.join('\n');
}

router.post('/orders', orderLimiter, optionalCliente, wrap(async (req, res) => {
  const body = parse(orderSchema, req.body);
  const settings = await loadSettings();
  if (settings.pedidos_activos === 'false') {
    throw new HttpError(409, 'Por el momento no estamos recibiendo pedidos en línea.');
  }

  // Los precios se leen SIEMPRE de la base de datos; el cliente solo manda ids y cantidades.
  const ids = [...new Set(body.items.map((i) => i.id))];
  const { rows } = await query(
    'SELECT id, nombre, precio FROM platillos WHERE id = ANY($1) AND activo AND NOT agotado', [ids]
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const faltantes = ids.filter((id) => !byId.has(id));
  if (faltantes.length) {
    throw new HttpError(409, 'Algunos platillos ya no están disponibles. Actualiza el menú e inténtalo de nuevo.');
  }

  const items = body.items.map((i) => ({
    platillo_id: i.id,
    nombre: byId.get(i.id).nombre,
    precio_unitario: byId.get(i.id).precio,
    cantidad: i.cantidad,
    nota: i.nota,
  }));
  const total = Math.round(items.reduce((s, i) => s + i.precio_unitario * i.cantidad, 0) * 100) / 100;

  // Socio del club con sesión: el pedido queda ligado a su tarjeta para sumar puntos al entregarse.
  const club = ajustesClub(settings);
  const socio = req.clienteId && club.activo
    ? (await query('SELECT id, codigo FROM clientes WHERE id=$1 AND activo', [req.clienteId])).rows[0] : null;

  const pedido = await tx(async (db) => {
    const p = (await db.query(
      `INSERT INTO pedidos (cliente_nombre, cliente_telefono, tipo, notas, total, cliente_id, codigo)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, cliente_nombre, tipo, notas, total, codigo`,
      [body.nombre, body.telefono, body.tipo, body.notas, total, socio?.id ?? null, codigo(12)]
    )).rows[0];
    if (socio) await db.query('UPDATE clientes SET ultima_actividad=now() WHERE id=$1', [socio.id]);
    for (const i of items) {
      await db.query(
        `INSERT INTO pedido_items (pedido_id, platillo_id, nombre, precio_unitario, cantidad, nota)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [p.id, i.platillo_id, i.nombre, i.precio_unitario, i.cantidad, i.nota]
      );
    }
    return p;
  });

  const digits = String(settings.whatsapp || '').replace(/\D/g, '');
  const text = whatsappMessage(pedido, items) + (socio ? `\nSocio del club: ${socio.codigo}` : '');
  res.status(201).json({
    folio: pedido.id,
    codigo: pedido.codigo, // para la página de seguimiento /pedido/?c=…
    total,
    puntos: socio ? puntosPorMonto(total, club.pesos_por_punto) : 0,
    whatsapp_url: digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null,
  });
}));

/* ---------- Seguimiento del pedido para el cliente (solo con el código secreto) ---------- */
const trackLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiadas consultas. Espera un momento.' },
});

router.get('/orders/:codigo', trackLimiter, wrap(async (req, res) => {
  const c = String(req.params.codigo);
  if (!/^[A-Za-z0-9]{8,32}$/.test(c)) throw new HttpError(404, 'No encontramos ese pedido');
  const { rows } = await query(
    `SELECT p.id, p.cliente_nombre, p.tipo, p.notas, p.total, p.estado, p.created_at, p.preparando_at, p.listo_at,
            p.entregado_at, p.cancelado_at, p.puntos_otorgados, (p.cliente_id IS NOT NULL) AS socio,
            COALESCE(json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad, 'nota', i.nota,
              'precio_unitario', i.precio_unitario) ORDER BY i.id) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
     FROM pedidos p LEFT JOIN pedido_items i ON i.pedido_id = p.id
     WHERE p.codigo = $1 GROUP BY p.id`, [c]);
  const p = rows[0];
  if (!p) throw new HttpError(404, 'No encontramos ese pedido');
  const s = presentSettings(await loadSettings());
  res.set('Cache-Control', 'no-store');
  res.json({
    folio: p.id,
    nombre: p.cliente_nombre.split(/\s+/)[0], // solo el primer nombre: el enlace se puede compartir
    tipo: p.tipo, notas: p.notas, total: Number(p.total), estado: p.estado, socio: p.socio,
    puntos: p.puntos_otorgados,
    items: p.items.map((i) => ({ ...i, precio_unitario: Number(i.precio_unitario) })),
    tiempos: { recibido: p.created_at, preparando: p.preparando_at, listo: p.listo_at, entregado: p.entregado_at, cancelado: p.cancelado_at },
    minutos_estimados: s.pedido_minutos,
    negocio: { nombre: s.nombre, telefono: s.telefono, whatsapp: s.whatsapp, direccion: s.direccion, maps: s.maps },
  });
}));

/* ---------- Reseñas: 4-5 ★ van a Google, 1-3 ★ quedan como retroalimentación interna ---------- */
const reviewSchema = z.object({
  calificacion: z.number().int().min(1, 'Elige de 1 a 5 estrellas').max(5, 'Elige de 1 a 5 estrellas'),
  comentario: z.string().trim().max(1000, 'El mensaje es muy largo').optional().default(''),
  nombre: z.string().trim().max(60).optional().default(''),
  contacto: z.string().trim().max(60).optional().default(''),
  pedido: z.number().int().positive().optional(),
});

const reviewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: config.reviewsLimit, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Ya recibimos tu opinión. ¡Gracias!' },
});

router.post('/reviews', reviewLimiter, wrap(async (req, res) => {
  const b = parse(reviewSchema, req.body);
  const settings = await loadSettings();
  const alta = b.calificacion >= 4;
  let pedidoId = null;
  if (b.pedido) pedidoId = (await query('SELECT id FROM pedidos WHERE id = $1', [b.pedido])).rows[0]?.id ?? null;
  // Las calificaciones altas solo cuentan para las métricas: no se guarda texto ni datos personales.
  const { rows } = await query(
    `INSERT INTO resenas (calificacion, destino, comentario, nombre, contacto, pedido_id, estado)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [b.calificacion, alta ? 'google' : 'interno', alta ? '' : b.comentario, alta ? '' : b.nombre, alta ? '' : b.contacto, pedidoId, alta ? 'atendida' : 'nuevo']);
  const placeId = settings.google_place_id;
  res.status(201).json({
    id: rows[0].id,
    destino: alta ? 'google' : 'interno',
    // Solo 4-5 estrellas reciben el enlace de Google; 1-3 quedan como retroalimentación interna.
    url: alta && placeId ? googleReviewUrl(placeId) : null,
  });
}));

export default router;
