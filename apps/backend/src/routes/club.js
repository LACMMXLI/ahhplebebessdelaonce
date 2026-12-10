/* API pública del club de lealtad (registro, tarjeta, recompensas, canjes y avisos del socio). */
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { config } from '../config.js';
import { requireCliente, signClienteToken } from '../auth.js';
import { HttpError, parse, wrap } from '../http.js';
import { loadSettings } from './public.js';
import { NIVELES, ajustesClub, avisar, codigo, moverPuntos, nivelDe, telefono10 } from '../club.js';

const router = Router();

const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de nacimiento inválida').refine((v) => {
  const d = new Date(`${v}T12:00:00Z`);
  const edad = (Date.now() - d) / (365.25 * 864e5);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && edad >= 5 && edad <= 110;
}, 'Revisa tu fecha de nacimiento');
const tel = z.string().transform(telefono10).refine((v) => /^\d{10}$/.test(v), 'El teléfono debe tener 10 dígitos');

const registroSchema = z.object({
  nombre: z.string().trim().min(2, 'Escribe tu nombre').max(60),
  telefono: tel,
  email: z.string().trim().toLowerCase().max(120).refine((v) => v === '' || z.string().email().safeParse(v).success, 'El correo no parece válido').optional().default(''),
  fecha_nacimiento: fecha,
  acepta_promos: z.boolean().optional().default(true),
});

// Altas: pocas por IP para evitar cuentas falsas en masa.
const registroLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: config.clubLimit, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiados registros desde este dispositivo. Intenta más tarde.' },
});
// Entrar: solo cuentan los intentos fallidos, por IP y por teléfono.
const loginIp = rateLimit({
  windowMs: 15 * 60 * 1000, limit: config.clubLimit, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  message: { error: 'Demasiados intentos. Espera unos minutos.' },
});
const loginTel = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 6, standardHeaders: false, legacyHeaders: false, skipSuccessfulRequests: true,
  keyGenerator: (req) => `tel:${telefono10(req.body?.telefono)}`,
  message: { error: 'Demasiados intentos con ese teléfono. Espera unos minutos.' },
});

const zonaHoy = async () => (await query(`SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') AS hoy`, [config.timezone])).rows[0].hoy;

const publico = (c) => ({
  id: c.id, nombre: c.nombre, telefono: c.telefono, email: c.email,
  fecha_nacimiento: c.fecha_nacimiento,
  codigo: c.codigo, puntos: c.puntos, puntos_historicos: c.puntos_historicos, acepta_promos: c.acepta_promos,
  nivel: nivelDe(c.puntos_historicos), miembro_desde: c.created_at,
});

async function clubActivo() {
  const s = ajustesClub(await loadSettings());
  if (!s.activo) throw new HttpError(409, 'El club de lealtad no está disponible por ahora.');
  return s;
}

/* Información para quien todavía no es socio */
router.get('/info', wrap(async (_req, res) => {
  const s = ajustesClub(await loadSettings());
  const { rows } = await query('SELECT id, nombre, descripcion, tipo, costo, emoji FROM recompensas WHERE activa ORDER BY orden, costo, id');
  res.set('Cache-Control', 'no-cache');
  res.json({ ...s, niveles: NIVELES, recompensas: rows });
}));

router.post('/registro', registroLimiter, wrap(async (req, res) => {
  const s = await clubActivo();
  const b = parse(registroSchema, req.body);
  const cliente = await tx(async (db) => {
    const existe = (await db.query('SELECT 1 FROM clientes WHERE telefono=$1', [b.telefono])).rowCount;
    if (existe) throw new HttpError(409, 'Ese teléfono ya está registrado. Entra con tu teléfono y fecha de nacimiento.');
    let c;
    for (let i = 0; i < 5 && !c; i++) {
      c = (await db.query(
        `INSERT INTO clientes (nombre, telefono, email, fecha_nacimiento, codigo, acepta_promos)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (codigo) DO NOTHING RETURNING *`,
        [b.nombre, b.telefono, b.email, b.fecha_nacimiento, `PL${codigo(6)}`, b.acepta_promos])).rows[0];
    }
    if (s.bono_registro) await moverPuntos(db, c.id, s.bono_registro, 'registro', '¡Bienvenido al club!');
    await avisar(db, c.id, `¡Bienvenido, ${b.nombre.split(' ')[0]}! 🎉`,
      s.bono_registro ? `Te regalamos ${s.bono_registro} puntos para empezar. Junta más con cada compra y cámbialos por premios.`
        : 'Junta puntos con cada compra y cámbialos por premios.', 'premio');
    return (await db.query('SELECT * FROM clientes WHERE id=$1', [c.id])).rows[0];
  }).catch((e) => {
    if (e.code === '23505') throw new HttpError(409, 'Ese teléfono ya está registrado. Entra con tu teléfono y fecha de nacimiento.');
    throw e;
  });
  res.status(201).json({ token: signClienteToken(cliente), cliente: publico(cliente), bono: s.bono_registro });
}));

router.post('/login', loginIp, loginTel, wrap(async (req, res) => {
  await clubActivo();
  const b = parse(z.object({ telefono: tel, fecha_nacimiento: fecha }), req.body);
  const c = (await query('SELECT * FROM clientes WHERE telefono=$1 AND activo', [b.telefono])).rows[0];
  const ok = c && c.fecha_nacimiento === b.fecha_nacimiento;
  if (!ok) throw new HttpError(401, 'No encontramos un socio con ese teléfono y fecha de nacimiento.');
  res.json({ token: signClienteToken(c), cliente: publico(c) });
}));

/* ---------- Con sesión de socio ---------- */
router.use(requireCliente);

async function socio(id) {
  const c = (await query('SELECT * FROM clientes WHERE id=$1 AND activo', [id])).rows[0];
  if (!c) throw new HttpError(401, 'Tu cuenta ya no está activa. Pregunta en caja.');
  return c;
}

/** Regalo de cumpleaños: se entrega la primera vez que el socio abre su tarjeta en su mes. */
async function bonoCumple(c, s) {
  if (!s.bono_cumple) return null;
  const hoy = await zonaHoy();
  const anio = Number(hoy.slice(0, 4));
  if (c.fecha_nacimiento.slice(5, 7) !== hoy.slice(5, 7) || c.ultimo_bono_cumple === anio) return null;
  const dado = await tx(async (db) => {
    const r = await db.query('UPDATE clientes SET ultimo_bono_cumple=$2 WHERE id=$1 AND ultimo_bono_cumple IS DISTINCT FROM $2', [c.id, anio]);
    if (!r.rowCount) return false; // otra pestaña ya lo entregó
    await moverPuntos(db, c.id, s.bono_cumple, 'cumple', `Regalo de cumpleaños ${anio}`);
    await avisar(db, c.id, '¡Feliz cumpleaños! 🎂', `Este mes es tuyo: te regalamos ${s.bono_cumple} puntos. ¡Ven a celebrar con nosotros!`, 'cumple');
    return true;
  });
  return dado ? s.bono_cumple : null;
}

router.get('/me', wrap(async (req, res) => {
  const s = ajustesClub(await loadSettings());
  let c = await socio(req.clienteId);
  const cumple = s.activo ? await bonoCumple(c, s) : null;
  if (cumple) c = await socio(req.clienteId);
  const [recompensas, canjes, movimientos, noLeidas] = await Promise.all([
    query('SELECT id, nombre, descripcion, tipo, costo, emoji FROM recompensas WHERE activa ORDER BY orden, costo, id'),
    query(`SELECT id, nombre, emoji, costo, codigo, estado, created_at FROM canjes WHERE cliente_id=$1
           ORDER BY (estado='pendiente') DESC, created_at DESC LIMIT 20`, [c.id]),
    query('SELECT puntos, tipo, descripcion, created_at FROM movimientos_puntos WHERE cliente_id=$1 ORDER BY created_at DESC, id DESC LIMIT 30', [c.id]),
    query('SELECT count(*)::int AS n FROM notificacion_destinos WHERE cliente_id=$1 AND leida_at IS NULL', [c.id]),
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({
    cliente: publico(c), club: { ...s, niveles: NIVELES }, bono_cumple: cumple,
    recompensas: recompensas.rows, canjes: canjes.rows, movimientos: movimientos.rows, no_leidas: noLeidas.rows[0].n,
  });
}));

router.put('/me', wrap(async (req, res) => {
  const b = parse(z.object({
    nombre: registroSchema.shape.nombre,
    email: registroSchema.shape.email,
    acepta_promos: z.boolean(),
  }), req.body);
  const { rows } = await query('UPDATE clientes SET nombre=$2, email=$3, acepta_promos=$4 WHERE id=$1 AND activo RETURNING *',
    [req.clienteId, b.nombre, b.email, b.acepta_promos]);
  if (!rows[0]) throw new HttpError(401, 'Tu cuenta ya no está activa.');
  res.json({ cliente: publico(rows[0]) });
}));

router.get('/notificaciones', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT n.id, n.titulo, n.mensaje, n.tipo, n.created_at, d.leida_at
     FROM notificacion_destinos d JOIN notificaciones n ON n.id = d.notificacion_id
     WHERE d.cliente_id=$1 ORDER BY n.created_at DESC LIMIT 50`, [req.clienteId]);
  res.set('Cache-Control', 'no-store');
  res.json(rows);
}));

router.post('/notificaciones/leer', wrap(async (req, res) => {
  await query('UPDATE notificacion_destinos SET leida_at=now() WHERE cliente_id=$1 AND leida_at IS NULL', [req.clienteId]);
  res.json({ ok: true });
}));

const canjeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiados canjes seguidos. Espera unos minutos.' },
});

router.post('/canjes', canjeLimiter, wrap(async (req, res) => {
  await clubActivo();
  const { recompensa_id: rid } = parse(z.object({ recompensa_id: z.number().int().positive() }), req.body);
  const canje = await tx(async (db) => {
    const r = (await db.query('SELECT * FROM recompensas WHERE id=$1 AND activa', [rid])).rows[0];
    if (!r) throw new HttpError(404, 'Esa recompensa ya no está disponible.');
    const c = (await db.query('SELECT id, puntos FROM clientes WHERE id=$1 AND activo FOR UPDATE', [req.clienteId])).rows[0];
    if (!c) throw new HttpError(401, 'Tu cuenta ya no está activa.');
    if (c.puntos < r.costo) throw new HttpError(409, `Te faltan ${r.costo - c.puntos} puntos para esta recompensa.`);
    let k;
    for (let i = 0; i < 5 && !k; i++) {
      k = (await db.query(
        `INSERT INTO canjes (cliente_id, recompensa_id, nombre, emoji, costo, codigo) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (codigo) DO NOTHING RETURNING id, nombre, emoji, costo, codigo, estado, created_at`,
        [c.id, r.id, r.nombre, r.emoji, r.costo, codigo(6)])).rows[0];
    }
    const saldo = await moverPuntos(db, c.id, -r.costo, 'canje', `Canje: ${r.nombre}`, { canjeId: k.id });
    await avisar(db, c.id, `${r.emoji} ¡Canjeaste ${r.nombre}!`, `Muestra el código ${k.codigo} en caja para recibir tu premio.`, 'premio');
    return { ...k, saldo };
  });
  res.status(201).json(canje);
}));

export default router;
