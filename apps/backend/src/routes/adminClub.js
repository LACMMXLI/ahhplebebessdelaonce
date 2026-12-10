/* Panel: gestión del club de lealtad (socios, puntos, recompensas, canjes y avisos). */
import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { HttpError, idParam, parse, precio, wrap } from '../http.js';
import { loadSettings } from './public.js';
import { NIVELES, ajustesClub, avisar, moverPuntos, nivelDe, nivelSql, puntosPorMonto, telefono10 } from '../club.js';

const router = Router();
router.use(requireAuth);

const conNivel = (c) => ({ ...c, nivel: nivelDe(c.puntos_historicos) });

/* ---------- Resumen ---------- */
router.get('/resumen', wrap(async (_req, res) => {
  const tz = config.timezone;
  const { rows } = await query(
    `SELECT (SELECT count(*)::int FROM clientes) AS socios,
            (SELECT count(*)::int FROM clientes WHERE created_at > now() - interval '30 days') AS nuevos30,
            (SELECT COALESCE(sum(puntos),0)::int FROM clientes WHERE activo) AS puntos_circulando,
            (SELECT count(*)::int FROM canjes WHERE estado='pendiente') AS canjes_pendientes,
            (SELECT count(*)::int FROM canjes WHERE estado='entregado' AND updated_at > now() - interval '30 days') AS canjes30,
            (SELECT count(*)::int FROM clientes WHERE activo
               AND to_char(fecha_nacimiento,'MM') = to_char(now() AT TIME ZONE $1,'MM')) AS cumpleaneros_mes,
            (SELECT count(*)::int FROM clientes WHERE ultima_actividad > now() - interval '30 days') AS activos30`, [tz]);
  const porNivel = (await query(`SELECT ${nivelSql()} AS nivel, count(*)::int AS n FROM clientes WHERE activo GROUP BY 1`)).rows;
  res.json({ ...rows[0], por_nivel: Object.fromEntries(NIVELES.map((n) => [n.clave, porNivel.find((r) => r.nivel === n.clave)?.n || 0])) });
}));

/* ---------- Socios ---------- */
const ORDENES = {
  recientes: 'c.created_at DESC',
  puntos: 'c.puntos DESC, c.id',
  actividad: 'c.ultima_actividad DESC',
  nombre: 'lower(c.nombre), c.id',
};

router.get('/clientes', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const orden = ORDENES[req.query.orden] || ORDENES.recientes;
  const filtro = String(req.query.filtro || '');
  const where = []; const params = [];
  if (q) {
    params.push(`%${q.toLowerCase()}%`, `%${q.replace(/\D/g, '') || '¬'}%`, q.toUpperCase());
    where.push(`(lower(c.nombre) LIKE $1 OR lower(c.email) LIKE $1 OR c.telefono LIKE $2 OR c.codigo = $3)`);
  }
  if (filtro === 'cumple') {
    params.push(config.timezone);
    where.push(`to_char(c.fecha_nacimiento,'MM') = to_char(now() AT TIME ZONE $${params.length},'MM')`);
  } else if (NIVELES.some((n) => n.clave === filtro)) {
    where.push(`${nivelSql('c.puntos_historicos')} = '${filtro}'`);
  } else if (filtro === 'inactivos') where.push('NOT c.activo');
  const { rows } = await query(
    `SELECT c.id, c.nombre, c.telefono, c.email, c.fecha_nacimiento, c.codigo, c.puntos, c.puntos_historicos,
            c.activo, c.acepta_promos, c.created_at, c.ultima_actividad,
            (SELECT count(*)::int FROM pedidos p WHERE p.cliente_id = c.id AND p.estado='entregado') AS pedidos
     FROM clientes c ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY ${orden} LIMIT 300`, params);
  res.json(rows.map(conNivel));
}));

router.get('/clientes/:id', wrap(async (req, res) => {
  const id = idParam(req);
  const c = (await query('SELECT * FROM clientes WHERE id=$1', [id])).rows[0];
  if (!c) throw new HttpError(404, 'Socio no encontrado');
  const [movs, canjes, pedidos] = await Promise.all([
    query('SELECT id, puntos, tipo, descripcion, pedido_id, created_at FROM movimientos_puntos WHERE cliente_id=$1 ORDER BY created_at DESC, id DESC LIMIT 100', [id]),
    query('SELECT id, nombre, emoji, costo, codigo, estado, created_at FROM canjes WHERE cliente_id=$1 ORDER BY created_at DESC LIMIT 50', [id]),
    query('SELECT id, total, estado, created_at, puntos_otorgados FROM pedidos WHERE cliente_id=$1 ORDER BY created_at DESC LIMIT 30', [id]),
  ]);
  res.json({ cliente: conNivel(c), movimientos: movs.rows, canjes: canjes.rows, pedidos: pedidos.rows });
}));

const clienteSchema = z.object({
  nombre: z.string().trim().min(2).max(60),
  telefono: z.string().transform(telefono10).refine((v) => /^\d{10}$/.test(v), 'El teléfono debe tener 10 dígitos'),
  email: z.string().trim().toLowerCase().max(120).refine((v) => v === '' || z.string().email().safeParse(v).success, 'Correo inválido').default(''),
  fecha_nacimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida'),
  notas: z.string().trim().max(500).default(''),
  activo: z.boolean().default(true),
  acepta_promos: z.boolean().default(true),
});

router.put('/clientes/:id', wrap(async (req, res) => {
  const b = parse(clienteSchema, req.body);
  try {
    const { rows } = await query(
      `UPDATE clientes SET nombre=$2, telefono=$3, email=$4, fecha_nacimiento=$5, notas=$6, activo=$7, acepta_promos=$8
       WHERE id=$1 RETURNING *`, [idParam(req), b.nombre, b.telefono, b.email, b.fecha_nacimiento, b.notas, b.activo, b.acepta_promos]);
    if (!rows[0]) throw new HttpError(404, 'Socio no encontrado');
    res.json(conNivel(rows[0]));
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'Ese teléfono ya pertenece a otro socio');
    if (e.code === '22008' || e.code === '22007') throw new HttpError(400, 'Fecha inválida');
    throw e;
  }
}));

router.delete('/clientes/:id', wrap(async (req, res) => {
  const r = await query('DELETE FROM clientes WHERE id=$1', [idParam(req)]);
  if (!r.rowCount) throw new HttpError(404, 'Socio no encontrado');
  res.status(204).end();
}));

// Ajuste manual (regalar o quitar puntos) con motivo.
router.post('/clientes/:id/puntos', wrap(async (req, res) => {
  const b = parse(z.object({
    puntos: z.coerce.number().int().min(-100000).max(100000).refine((n) => n !== 0, 'Escribe cuántos puntos'),
    motivo: z.string().trim().min(2, 'Escribe el motivo').max(120),
    avisar: z.boolean().default(true),
  }), req.body);
  const id = idParam(req);
  const saldo = await tx(async (db) => {
    const c = (await db.query('SELECT id FROM clientes WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!c) throw new HttpError(404, 'Socio no encontrado');
    const s = await moverPuntos(db, id, b.puntos, 'ajuste', b.motivo);
    if (b.avisar && b.puntos > 0) await avisar(db, id, `🎁 ¡Te regalamos ${b.puntos} puntos!`, b.motivo, 'premio');
    return s;
  });
  res.json({ puntos: saldo });
}));

// Compra en mostrador: el cajero captura el monto del ticket y se calculan los puntos.
router.post('/clientes/:id/compra', wrap(async (req, res) => {
  const { monto, nota } = parse(z.object({ monto: precio.refine((n) => n > 0, 'Escribe el monto'), nota: z.string().trim().max(80).default('') }), req.body);
  const s = ajustesClub(await loadSettings());
  const pts = puntosPorMonto(monto, s.pesos_por_punto);
  if (pts <= 0) throw new HttpError(400, `La compra mínima para ganar puntos es de $${s.pesos_por_punto}`);
  const id = idParam(req);
  const saldo = await tx(async (db) => {
    const c = (await db.query('SELECT id FROM clientes WHERE id=$1 AND activo FOR UPDATE', [id])).rows[0];
    if (!c) throw new HttpError(404, 'Socio no encontrado o inactivo');
    const r = await moverPuntos(db, id, pts, 'compra', `Compra en local $${monto}${nota ? ` · ${nota}` : ''}`);
    await avisar(db, id, `+${pts} puntos ⭐`, `Gracias por tu compra de $${monto}. ¡Ya suman en tu tarjeta!`, 'premio');
    return r;
  });
  res.json({ puntos: saldo, ganados: pts });
}));

/* ---------- Recompensas ---------- */
const recompensaSchema = z.object({
  nombre: z.string().trim().min(2).max(60),
  descripcion: z.string().trim().max(200).default(''),
  tipo: z.enum(['producto', 'descuento', 'experiencia']),
  costo: z.coerce.number().int().min(1, 'El costo debe ser mayor a 0').max(100000),
  platillo_id: z.coerce.number().int().positive().nullable().optional().default(null),
  emoji: z.string().trim().min(1).max(8).default('🎁'),
  activa: z.boolean().default(true),
  orden: z.coerce.number().int().min(0).max(9999).default(0),
});

router.get('/recompensas', wrap(async (_req, res) => {
  const { rows } = await query(
    `SELECT r.*, p.nombre AS platillo_nombre,
            (SELECT count(*)::int FROM canjes k WHERE k.recompensa_id = r.id AND k.estado <> 'cancelado') AS canjes
     FROM recompensas r LEFT JOIN platillos p ON p.id = r.platillo_id ORDER BY r.orden, r.costo, r.id`);
  res.json(rows);
}));

const guardarRecompensa = async (b, id) => {
  if (b.platillo_id && !(await query('SELECT 1 FROM platillos WHERE id=$1', [b.platillo_id])).rowCount) throw new HttpError(400, 'Ese platillo no existe');
  const vals = [b.nombre, b.descripcion, b.tipo, b.costo, b.tipo === 'producto' ? b.platillo_id : null, b.emoji, b.activa, b.orden];
  const { rows } = id
    ? await query(`UPDATE recompensas SET nombre=$1, descripcion=$2, tipo=$3, costo=$4, platillo_id=$5, emoji=$6, activa=$7, orden=$8 WHERE id=$9 RETURNING *`, [...vals, id])
    : await query(`INSERT INTO recompensas (nombre, descripcion, tipo, costo, platillo_id, emoji, activa, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, vals);
  if (!rows[0]) throw new HttpError(404, 'Recompensa no encontrada');
  return rows[0];
};
router.post('/recompensas', wrap(async (req, res) => res.status(201).json(await guardarRecompensa(parse(recompensaSchema, req.body)))));
router.put('/recompensas/:id', wrap(async (req, res) => res.json(await guardarRecompensa(parse(recompensaSchema, req.body), idParam(req)))));
router.delete('/recompensas/:id', wrap(async (req, res) => {
  const r = await query('DELETE FROM recompensas WHERE id=$1', [idParam(req)]);
  if (!r.rowCount) throw new HttpError(404, 'Recompensa no encontrada');
  res.status(204).end();
}));

/* ---------- Canjes ---------- */
router.get('/canjes', wrap(async (req, res) => {
  const estado = ['pendiente', 'entregado', 'cancelado'].includes(req.query.estado) ? req.query.estado : null;
  const cod = String(req.query.codigo || '').trim().toUpperCase().slice(0, 12);
  const where = []; const params = [];
  if (estado) { params.push(estado); where.push(`k.estado = $${params.length}`); }
  if (cod) { params.push(cod); where.push(`k.codigo = $${params.length}`); }
  const { rows } = await query(
    `SELECT k.*, c.nombre AS cliente_nombre, c.telefono AS cliente_telefono, c.codigo AS cliente_codigo
     FROM canjes k JOIN clientes c ON c.id = k.cliente_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY k.created_at DESC LIMIT 200`, params);
  res.json(rows);
}));

router.patch('/canjes/:id', wrap(async (req, res) => {
  const { estado } = parse(z.object({ estado: z.enum(['entregado', 'cancelado']) }), req.body);
  const id = idParam(req);
  const k = await tx(async (db) => {
    const cur = (await db.query('SELECT * FROM canjes WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!cur) throw new HttpError(404, 'Canje no encontrado');
    if (cur.estado !== 'pendiente') throw new HttpError(409, `Este canje ya está ${cur.estado}`);
    const upd = (await db.query('UPDATE canjes SET estado=$2, updated_at=now() WHERE id=$1 RETURNING *', [id, estado])).rows[0];
    if (estado === 'cancelado') {
      // Se devuelven los puntos (sin contarlos como ganados otra vez).
      await db.query('UPDATE clientes SET puntos_historicos = GREATEST(0, puntos_historicos - $2) WHERE id=$1', [cur.cliente_id, cur.costo]);
      await moverPuntos(db, cur.cliente_id, cur.costo, 'ajuste', `Canje cancelado: ${cur.nombre} (puntos devueltos)`, { canjeId: id });
      await avisar(db, cur.cliente_id, 'Canje cancelado', `Te devolvimos ${cur.costo} puntos de "${cur.nombre}".`, 'sistema');
    } else {
      await avisar(db, cur.cliente_id, `${cur.emoji} ¡Disfruta tu premio!`, `Entregamos "${cur.nombre}". ¡Gracias por ser parte del club!`, 'premio');
    }
    return upd;
  });
  res.json(k);
}));

/* ---------- Avisos a clientes ---------- */
const SEGMENTOS = ['todos', 'cumple_mes', 'inactivos', 'cliente', ...NIVELES.map((n) => n.clave)];
const avisoSchema = z.object({
  titulo: z.string().trim().min(2, 'Escribe un título').max(80),
  mensaje: z.string().trim().max(500).default(''),
  tipo: z.enum(['promo', 'premio', 'recordatorio', 'cumple']),
  segmento: z.enum(SEGMENTOS),
  cliente_id: z.coerce.number().int().positive().optional(),
  puntos: z.coerce.number().int().min(0).max(100000).default(0), // regalo opcional junto con el aviso
});

router.get('/notificaciones', wrap(async (_req, res) => {
  const { rows } = await query(
    `SELECT n.*, count(d.*)::int AS destinatarios, count(d.leida_at)::int AS leidas,
            CASE WHEN n.segmento='cliente' THEN (SELECT c.nombre FROM notificacion_destinos d2 JOIN clientes c ON c.id=d2.cliente_id
                                                WHERE d2.notificacion_id=n.id LIMIT 1) END AS cliente_nombre
     FROM notificaciones n LEFT JOIN notificacion_destinos d ON d.notificacion_id = n.id
     WHERE NOT n.automatica GROUP BY n.id ORDER BY n.created_at DESC LIMIT 100`);
  res.json(rows);
}));

function filtroSegmento(segmento, params) {
  if (segmento === 'todos') return 'activo';
  if (segmento === 'cumple_mes') { params.push(config.timezone); return `activo AND to_char(fecha_nacimiento,'MM') = to_char(now() AT TIME ZONE $${params.length},'MM')`; }
  if (segmento === 'inactivos') return `activo AND ultima_actividad < now() - interval '30 days'`;
  return `activo AND ${nivelSql()} = '${segmento}'`;
}

router.post('/notificaciones/alcance', wrap(async (req, res) => {
  const { segmento } = parse(z.object({ segmento: z.enum(SEGMENTOS) }), req.body);
  if (segmento === 'cliente') return res.json({ n: 1 });
  const params = [];
  const { rows } = await query(`SELECT count(*)::int AS n FROM clientes WHERE ${filtroSegmento(segmento, params)} AND acepta_promos`, params);
  res.json(rows[0]);
}));

router.post('/notificaciones', wrap(async (req, res) => {
  const b = parse(avisoSchema, req.body);
  if (b.segmento === 'cliente' && !b.cliente_id) throw new HttpError(400, 'Elige el socio');
  const out = await tx(async (db) => {
    const params = [];
    // A un socio en particular siempre le llega; las campañas respetan a quien no quiere promociones.
    const ids = b.segmento === 'cliente'
      ? (await db.query('SELECT id FROM clientes WHERE id=$1 AND activo', [b.cliente_id])).rows.map((r) => r.id)
      : (await db.query(`SELECT id FROM clientes WHERE ${filtroSegmento(b.segmento, params)} AND acepta_promos`, params)).rows.map((r) => r.id);
    if (!ids.length) throw new HttpError(409, 'No hay socios que reciban este aviso.');
    const n = (await db.query('INSERT INTO notificaciones (titulo, mensaje, tipo, segmento) VALUES ($1,$2,$3,$4) RETURNING *',
      [b.titulo, b.mensaje, b.tipo, b.segmento])).rows[0];
    await db.query('INSERT INTO notificacion_destinos (notificacion_id, cliente_id) SELECT $1, unnest($2::int[])', [n.id, ids]);
    if (b.puntos > 0) for (const id of ids) await moverPuntos(db, id, b.puntos, 'ajuste', `Regalo: ${b.titulo}`);
    return { ...n, destinatarios: ids.length };
  });
  res.status(201).json(out);
}));

router.delete('/notificaciones/:id', wrap(async (req, res) => {
  const r = await query('DELETE FROM notificaciones WHERE id=$1 AND NOT automatica', [idParam(req)]);
  if (!r.rowCount) throw new HttpError(404, 'Aviso no encontrado');
  res.status(204).end();
}));

export default router;
