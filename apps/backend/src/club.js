/* Lógica compartida del club de lealtad (puntos, niveles y avisos). */
import crypto from 'node:crypto';

// Niveles según los puntos ganados en total (no se pierden al canjear).
export const NIVELES = [
  { clave: 'bronce', nombre: 'Bronce', desde: 0, emoji: '🥉' },
  { clave: 'plata', nombre: 'Plata', desde: 500, emoji: '🥈' },
  { clave: 'oro', nombre: 'Oro', desde: 1500, emoji: '🥇' },
  { clave: 'leyenda', nombre: 'Leyenda', desde: 4000, emoji: '👑' },
];

export function nivelDe(historicos) {
  let i = 0;
  NIVELES.forEach((n, k) => { if (historicos >= n.desde) i = k; });
  const sig = NIVELES[i + 1] || null;
  return { ...NIVELES[i], siguiente: sig ? { nombre: sig.nombre, desde: sig.desde, faltan: sig.desde - historicos } : null };
}

/** SQL que da el nivel a partir de puntos_historicos (para filtrar segmentos). */
export const nivelSql = (col = 'puntos_historicos') =>
  `CASE ${[...NIVELES].reverse().map((n) => `WHEN ${col} >= ${n.desde} THEN '${n.clave}'`).join(' ')} END`;

// Sin 0/O/1/I para que se dicten sin confusiones en caja.
const ALFA = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const codigo = (n) => Array.from(crypto.randomBytes(n), (b) => ALFA[b % ALFA.length]).join('');

export const ajustesClub = (s) => ({
  activo: s.club_activo !== 'false',
  pesos_por_punto: Math.max(1, Number(s.club_pesos_por_punto) || 10),
  bono_registro: Math.max(0, Number(s.club_bono_registro) || 0),
  bono_cumple: Math.max(0, Number(s.club_bono_cumple) || 0),
});

/** Suma (o resta) puntos con su movimiento. Restar nunca deja el saldo negativo. */
export async function moverPuntos(db, clienteId, puntos, tipo, descripcion, extra = {}) {
  if (!puntos) return 0;
  const gana = puntos > 0 && tipo !== 'devolucion';
  const { rows } = await db.query(
    `UPDATE clientes SET puntos = GREATEST(0, puntos + $2),
            puntos_historicos = puntos_historicos + $3, ultima_actividad = now()
     WHERE id = $1 RETURNING puntos`, [clienteId, puntos, gana ? puntos : 0]);
  if (!rows[0]) return 0;
  await db.query(
    `INSERT INTO movimientos_puntos (cliente_id, puntos, tipo, descripcion, pedido_id, canje_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [clienteId, puntos, tipo, descripcion, extra.pedidoId ?? null, extra.canjeId ?? null]);
  return rows[0].puntos;
}

/** Aviso automático a un solo cliente. */
export async function avisar(db, clienteId, titulo, mensaje, tipo = 'sistema') {
  const n = (await db.query(
    `INSERT INTO notificaciones (titulo, mensaje, tipo, segmento, automatica) VALUES ($1,$2,$3,'cliente',true) RETURNING id`,
    [titulo, mensaje, tipo])).rows[0];
  await db.query('INSERT INTO notificacion_destinos (notificacion_id, cliente_id) VALUES ($1,$2)', [n.id, clienteId]);
}

/** Puntos por una compra según el ajuste "pesos por punto". */
export const puntosPorMonto = (monto, pesosPorPunto) => Math.floor(Number(monto) / pesosPorPunto);

/** Normaliza un teléfono mexicano a 10 dígitos (acepta +52, 52, 044…). */
export function telefono10(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d;
}

/**
 * Puntos de un pedido del menú hecho por un socio: se dan al marcarlo "entregado"
 * y se retiran si después se cancela. Idempotente: usa pedidos.puntos_otorgados.
 */
export async function puntosDePedido(db, pedidoId, pesosPorPunto) {
  const p = (await db.query('SELECT id, cliente_id, total, estado, puntos_otorgados FROM pedidos WHERE id=$1 FOR UPDATE', [pedidoId])).rows[0];
  if (!p?.cliente_id) return 0;
  if (p.estado === 'entregado' && p.puntos_otorgados === 0) {
    const pts = puntosPorMonto(p.total, pesosPorPunto);
    if (pts <= 0) return 0;
    await db.query('UPDATE pedidos SET puntos_otorgados=$2 WHERE id=$1', [p.id, pts]);
    await moverPuntos(db, p.cliente_id, pts, 'compra', `Pedido #${p.id}`, { pedidoId: p.id });
    await avisar(db, p.cliente_id, `+${pts} puntos ⭐`, `Gracias por tu pedido #${p.id}. ¡Tus puntos ya están en tu tarjeta!`, 'premio');
    return pts;
  }
  if (p.estado === 'cancelado' && p.puntos_otorgados > 0) {
    await db.query('UPDATE pedidos SET puntos_otorgados=0 WHERE id=$1', [p.id]);
    await db.query('UPDATE clientes SET puntos_historicos = GREATEST(0, puntos_historicos - $2) WHERE id=$1', [p.cliente_id, p.puntos_otorgados]);
    await moverPuntos(db, p.cliente_id, -p.puntos_otorgados, 'devolucion', `Pedido #${p.id} cancelado`, { pedidoId: p.id });
    return -p.puntos_otorgados;
  }
  return 0;
}
