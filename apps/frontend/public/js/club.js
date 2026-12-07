/* Club de lealtad: registro rápido, tarjeta de socio con QR, premios, canjes y avisos. */
import { h, api, ApiError, club, toast } from './lib.js';
import { icon } from './icons.js';
import { embers, ripples, closeDialog, confetti, countUp, prefersReducedMotion } from './fx.js';
import qrcode from './vendor/qrcode.js';

const $ = (id) => document.getElementById(id);
const root = $('root');
const actions = $('actions');
const sheet = $('sheet');
let data = null;        // respuesta de /api/club/me
let lastPts = 0;

const TIPO = { producto: 'Producto', descuento: 'Descuento', experiencia: 'Experiencia' };
const MOV = { registro: '🎉', compra: '🛍️', ajuste: '🎁', canje: '🎟️', devolucion: '↩️', cumple: '🎂' };
const NOTIF = { promo: '🔥', premio: '🎁', recordatorio: '⏰', cumple: '🎂', sistema: '💬' };
const fecha = (iso) => new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
const hace = (iso) => {
  const m = Math.floor((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return 'ahora';
  if (m < 60) return `hace ${m} min`;
  if (m < 1440) return `hace ${Math.floor(m / 60)} h`;
  return fecha(iso);
};
const pts = (n) => `${Number(n).toLocaleString('es-MX')} pts`;

async function clubApi(path, opts = {}) {
  try {
    return await api(path, { ...opts, token: club.token });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401 && club.token) {
      club.clear(); data = null;
      toast(e.message, 'error');
      showGuest();
    }
    throw e;
  }
}

/* ---------- Hoja inferior ---------- */
function openSheet(title, body) {
  sheet.replaceChildren(h('div', { class: 'sh' },
    h('div', { class: 'sh-head' }, h('h2', {}, title),
      h('button', { class: 'x rp', type: 'button', onclick: () => closeDialog(sheet), 'aria-label': 'Cerrar' }, icon('close'))),
    h('div', { class: 'sh-body' }, body)));
  sheet.setAttribute('aria-label', title);
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeDialog(sheet); });

/* ---------- Tarjeta de socio ---------- */
function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text); qr.make();
  const box = h('div', { class: 'vip-qr', role: 'img', 'aria-label': `Código QR de socio ${text}` });
  box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0, scalable: true }); // SVG generado por la biblioteca a partir de nuestro código
  return box;
}

function vipCard(c, { demo = false } = {}) {
  const nivel = c.nivel?.clave || 'bronce';
  const ptsEl = h('b', {}, demo ? '250' : '0');
  const card = h('div', { class: `vip ${nivel}`, role: demo ? 'img' : 'button', tabindex: demo ? null : '0',
    'aria-label': demo ? 'Ejemplo de tarjeta del club' : 'Tu tarjeta de socio. Toca para ver tu código QR.' },
  h('div', { class: 'vip-in' },
    h('div', { class: 'vip-face vip-front' },
      h('div', { class: 'vip-row' },
        h('span', { class: 'vip-tier' }, `${c.nivel?.emoji || '🥉'} ${c.nivel?.nombre || 'Bronce'}`),
        h('img', { class: 'vip-logo', src: '../assets/logo.webp', alt: '', width: 50, height: 50 })),
      h('div', { class: 'vip-pts' }, h('small', {}, 'Mis puntos'), ptsEl),
      h('div', { class: 'vip-name' }, h('b', {}, c.nombre), h('code', {}, c.codigo))),
    demo ? null : h('div', { class: 'vip-face vip-back' },
      qrSvg(c.codigo), h('code', {}, c.codigo), h('p', {}, 'Muéstralo en caja para sumar puntos'))));
  if (!demo) {
    const flip = () => card.classList.toggle('flip');
    card.addEventListener('click', flip);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
    // Brillo holográfico que sigue el dedo o el mouse
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--hx', `${((e.clientX - r.left) / r.width) * 100}%`);
      card.style.setProperty('--hy', `${((e.clientY - r.top) / r.height) * 100}%`);
      if (!prefersReducedMotion && e.pointerType === 'mouse' && !card.classList.contains('flip')) {
        const px = (e.clientX - r.left) / r.width - 0.5; const py = (e.clientY - r.top) / r.height - 0.5;
        card.querySelector('.vip-in').style.transform = `rotateX(${(-py * 10).toFixed(1)}deg) rotateY(${(px * 12).toFixed(1)}deg)`;
      }
    });
    card.addEventListener('pointerleave', () => { card.querySelector('.vip-in').style.transform = ''; });
    requestAnimationFrame(() => countUp(ptsEl, c.puntos, lastPts));
    lastPts = c.puntos;
  }
  return card;
}

/* ---------- Socio con sesión ---------- */
function drawActions() {
  const n = data?.no_leidas || 0;
  actions.replaceChildren(...(data ? [
    h('button', { class: `c-icon rp${n ? ' ringing' : ''}`, type: 'button', onclick: showNotifs, 'aria-label': n ? `Avisos: ${n} sin leer` : 'Avisos' },
      icon('bell'), n ? h('span', { class: 'c-dot', 'aria-hidden': 'true' }, String(n)) : null),
    h('button', { class: 'c-icon rp', type: 'button', onclick: showProfile, 'aria-label': 'Mis datos' }, icon('user')),
  ] : []));
}

function progreso(c, recompensas) {
  const ordenadas = [...recompensas].sort((a, b) => a.costo - b.costo);
  const alcanzables = ordenadas.filter((r) => r.costo <= c.puntos);
  const sig = ordenadas.find((r) => r.costo > c.puntos);
  const out = [];
  if (alcanzables.length) {
    const mejor = alcanzables[alcanzables.length - 1];
    out.push(h('div', { class: 'prog ready' },
      h('div', { class: 'ring', style: '--p:100' }, h('span', {}, mejor.emoji)),
      h('div', {}, h('b', {}, `¡Ya puedes canjear ${alcanzables.length === 1 ? 'un premio' : `${alcanzables.length} premios`}! 🎉`),
        h('small', {}, `Por ejemplo: ${mejor.nombre}. Elige abajo.`))));
  }
  if (sig) {
    const ring = h('div', { class: 'ring', style: '--p:0' }, h('span', {}, sig.emoji));
    const p = Math.max(4, Math.round((c.puntos / sig.costo) * 100));
    requestAnimationFrame(() => requestAnimationFrame(() => ring.style.setProperty('--p', String(p))));
    out.push(h('div', { class: 'prog' }, ring,
      h('div', {}, h('b', {}, `Próximo premio: ${sig.nombre}`), h('small', {}, `Te faltan ${pts(sig.costo - c.puntos)} · llevas ${p}%`))));
  }
  const nv = c.nivel;
  if (nv.siguiente) {
    const base = data.club.niveles.find((x) => x.clave === nv.clave).desde;
    const fill = h('i');
    const pct = Math.round(((c.puntos_historicos - base) / (nv.siguiente.desde - base)) * 100);
    requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${Math.max(3, Math.min(100, pct))}%`; }));
    out.push(h('div', { class: 'prog', style: 'grid-template-columns:1fr' },
      h('div', {}, h('b', {}, `${nv.emoji} Nivel ${nv.nombre}`),
        h('small', {}, `Junta ${pts(nv.siguiente.faltan)} más para subir a ${nv.siguiente.nombre}. Los canjes no te bajan de nivel.`),
        h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': `Progreso a ${nv.siguiente.nombre}` }, fill))));
  } else {
    out.push(h('div', { class: 'prog ready', style: 'grid-template-columns:1fr' },
      h('div', {}, h('b', {}, `${nv.emoji} ¡Eres ${nv.nombre}!`), h('small', {}, 'Llegaste al nivel más alto del club. ¡Gracias por tu lealtad!'))));
  }
  return out;
}

function ticket(k, fresh) {
  return h('div', { class: `ticket${fresh ? ' new' : ''}` },
    h('span', { class: 'em', 'aria-hidden': 'true' }, k.emoji),
    h('b', {}, k.nombre),
    h('small', {}, `Muestra este código en caja · ${hace(k.created_at)}`),
    h('code', { 'aria-label': `Código ${k.codigo.split('').join(' ')}` }, k.codigo));
}

function rewardCard(r, c) {
  const can = c.puntos >= r.costo;
  const pct = Math.min(100, Math.round((c.puntos / r.costo) * 100));
  const fill = h('i');
  if (!can) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${pct}%`; }));
  return h('article', { class: `rw${can ? ' can' : ''}` },
    h('span', { class: `tp ${r.tipo}` }, TIPO[r.tipo]),
    h('span', { class: 'em', 'aria-hidden': 'true' }, r.emoji),
    h('b', {}, r.nombre),
    r.descripcion ? h('p', {}, r.descripcion) : h('p', {}),
    h('span', { class: 'cost' }, icon('star'), pts(r.costo)),
    can ? h('button', { class: 'go rp', type: 'button', onclick: () => confirmRedeem(r) }, 'Canjear')
      : [h('div', { class: 'bar', 'aria-hidden': 'true' }, fill), h('span', { class: 'lock' }, `Te faltan ${pts(r.costo - c.puntos)}`)]);
}

function showMember(opts = {}) {
  const { cliente: c, recompensas, canjes, movimientos } = data;
  club.save(null, c);
  drawActions();
  const pendientes = canjes.filter((k) => k.estado === 'pendiente');
  const bannerTxt = opts.bienvenida
    ? ['🎉', `¡Bienvenido al club, ${c.nombre.split(' ')[0]}!`, opts.bono ? `Te regalamos ${pts(opts.bono)} para empezar.` : 'Ya puedes juntar puntos con cada compra.']
    : data.bono_cumple ? ['🎂', '¡Feliz cumpleaños!', `Te regalamos ${pts(data.bono_cumple)}. ¡Ven a celebrar!`] : null;

  root.replaceChildren(
    bannerTxt ? h('div', { class: 'banner', role: 'status' }, h('span', { class: 'big', 'aria-hidden': 'true' }, bannerTxt[0]), h('b', {}, bannerTxt[1]), h('span', {}, bannerTxt[2])) : h('div'),
    h('div', {}, vipCard(c), h('p', { class: 'vip-hint' }, icon('qr'), 'Toca tu tarjeta para ver tu código QR')),
    h('div', {}, ...progreso(c, recompensas),
      h('div', { class: 'cta-row' },
        h('a', { class: 'c-btn hot rp', href: '../menu/' }, icon('burger'), 'Pedir y ganar'),
        h('button', { class: 'c-btn rp', type: 'button', onclick: showHowTo }, icon('star'), '¿Cómo funciona?'))),
    pendientes.length ? h('section', { class: 'c-sec' }, h('h2', {}, 'Mis premios por recoger'),
      h('div', { class: 'tickets' }, pendientes.map((k) => ticket(k, k.id === opts.nuevoCanje)))) : h('div'),
    h('section', { class: 'c-sec' }, h('h2', {}, 'Premios', h('em', {}, `${recompensas.length}`)),
      recompensas.length ? h('div', { class: 'rewards' }, recompensas.map((r) => rewardCard(r, c)))
        : h('p', { class: 'c-empty' }, 'Muy pronto habrá premios para canjear.')),
    h('section', { class: 'c-sec' }, h('h2', {}, 'Mis movimientos'),
      movimientos.length ? h('div', { class: 'hist' }, movimientos.map((m) => h('div', { class: 'mv' },
        h('span', { class: 'em', 'aria-hidden': 'true' }, MOV[m.tipo] || '⭐'),
        h('div', {}, h('b', {}, m.descripcion || m.tipo), h('small', {}, hace(m.created_at))),
        h('span', { class: `n${m.puntos < 0 ? ' neg' : ''}` }, `${m.puntos > 0 ? '+' : ''}${m.puntos.toLocaleString('es-MX')}`))))
        : h('p', { class: 'c-empty' }, 'Aquí verás tus puntos ganados y canjeados.')));
  if (opts.bienvenida || data.bono_cumple || opts.nuevoCanje) setTimeout(() => confetti(), 350);
}

async function loadMember(opts) {
  data = await clubApi('/api/club/me');
  showMember(opts);
}

function confirmRedeem(r) {
  const btn = h('button', { class: 'c-btn hot wide rp', type: 'button', onclick: async () => {
    btn.disabled = true; btn.textContent = 'Canjeando…';
    try {
      const k = await clubApi('/api/club/canjes', { method: 'POST', body: { recompensa_id: r.id } });
      closeDialog(sheet);
      await loadMember({ nuevoCanje: k.id });
      document.querySelector('.ticket.new')?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' });
      toast(`¡Listo! Tu código es ${k.codigo}`);
    } catch (e) { btn.disabled = false; btn.textContent = 'Sí, canjear'; toast(e.message, 'error'); }
  } }, 'Sí, canjear');
  openSheet('Canjear premio', h('div', { class: 'confirm' },
    h('span', { class: 'em', 'aria-hidden': 'true' }, r.emoji),
    h('h3', {}, r.nombre),
    h('p', {}, `Se descontarán ${pts(r.costo)} de tu tarjeta. Te daremos un código para mostrar en caja.`),
    btn,
    h('button', { class: 'c-btn wide rp', type: 'button', onclick: () => closeDialog(sheet) }, 'Ahora no')));
}

async function showNotifs() {
  openSheet('Avisos', h('p', { class: 'c-loading', style: 'padding:30px 0' }, 'Cargando…'));
  try {
    const list = await clubApi('/api/club/notificaciones');
    const body = sheet.querySelector('.sh-body');
    body.replaceChildren(...(list.length ? list.map((n, i) => h('article', { class: `nt${n.leida_at ? '' : ' unread'}`, style: `animation-delay:${Math.min(i, 8) * 50}ms` },
      h('span', { class: 'em', 'aria-hidden': 'true' }, NOTIF[n.tipo] || '💬'),
      h('div', {}, h('b', {}, n.titulo), n.mensaje ? h('p', {}, n.mensaje) : null, h('small', {}, hace(n.created_at)))))
      : [h('p', { class: 'c-empty' }, 'Aquí te avisaremos de promociones, premios y regalos.')]));
    if (list.some((n) => !n.leida_at)) {
      await clubApi('/api/club/notificaciones/leer', { method: 'POST' });
      if (data) { data.no_leidas = 0; drawActions(); }
    }
  } catch (e) { toast(e.message, 'error'); }
}

function showHowTo() {
  const s = data.club;
  const paso = (em, t, d) => h('div', { class: 'perk' }, h('span', { class: 'em', 'aria-hidden': 'true' }, em), h('div', {}, h('b', {}, t), h('small', {}, d)));
  openSheet('¿Cómo funciona?', h('div', { style: 'display:grid;gap:10px' },
    paso('🛍️', 'Compra y gana', `1 punto por cada $${s.pesos_por_punto}. Pide desde el menú con tu sesión abierta o muestra tu QR en caja.`),
    paso('🎁', 'Canjea premios', 'Cuando juntes los puntos, toca "Canjear" y muestra el código en caja.'),
    paso('🎂', 'Regalo de cumpleaños', s.bono_cumple ? `En tu mes te regalamos ${pts(s.bono_cumple)}.` : 'Te esperan sorpresas en tu mes.'),
    paso('👑', 'Sube de nivel', s.niveles.map((n) => `${n.emoji} ${n.nombre}${n.desde ? ` (${n.desde.toLocaleString('es-MX')})` : ''}`).join(' · ')),
    paso('🔔', 'Avisos', 'Revisa la campanita: ahí llegan promociones y regalos solo para socios.')));
}

function showProfile() {
  const c = data.cliente;
  const err = h('p', { class: 'cerr', role: 'alert', hidden: true });
  const form = h('form', { class: 'cform', onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    const fd = new FormData(form);
    try {
      const r = await clubApi('/api/club/me', { method: 'PUT', body: { nombre: String(fd.get('nombre')).trim(), email: String(fd.get('email')).trim(), acepta_promos: form.elements.acepta.checked } });
      data.cliente = { ...data.cliente, ...r.cliente };
      closeDialog(sheet); showMember(); toast('Datos guardados ✓');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  } },
  h('div', { class: 'fld' }, h('label', { for: 'p-nombre' }, 'Nombre'), h('input', { id: 'p-nombre', name: 'nombre', required: true, maxLength: 60, value: c.nombre, autocomplete: 'name' })),
  h('div', { class: 'fld' }, h('label', { for: 'p-email' }, 'Correo ', h('span', { class: 'opt' }, '(opcional)')), h('input', { id: 'p-email', name: 'email', type: 'email', maxLength: 120, value: c.email, autocomplete: 'email' })),
  h('p', { class: 'fine', style: 'text-align:left' }, `Teléfono: ${c.telefono} · Cumpleaños: ${new Date(`${c.fecha_nacimiento}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' })} · Socio desde ${fecha(c.miembro_desde)}. Para cambiar teléfono o fecha, pídelo en caja.`),
  h('label', { class: 'chk' }, h('input', { type: 'checkbox', name: 'acepta', checked: c.acepta_promos }), 'Quiero recibir promociones y avisos del club'),
  err,
  h('button', { class: 'c-btn hot wide rp', type: 'submit' }, 'Guardar'),
  h('button', { class: 'c-btn wide rp', type: 'button', onclick: () => { club.clear(); data = null; closeDialog(sheet); showGuest(); toast('Cerraste sesión. ¡Vuelve pronto!'); } }, icon('logout'), 'Cerrar sesión'));
  openSheet('Mis datos', form);
}

/* ---------- Invitado: unirse o entrar ---------- */
let info = null;

function authForm(mode) {
  const err = h('p', { class: 'cerr', role: 'alert', hidden: true });
  const btn = h('button', { class: 'c-btn hot wide rp', type: 'submit' }, mode === 'registro' ? '🎁 Crear mi tarjeta gratis' : 'Entrar a mi tarjeta');
  const hoy = new Date().toISOString().slice(0, 10);
  const fld = (id, label, input, opt) => h('div', { class: 'fld' }, h('label', { for: id }, label, opt ? h('span', { class: 'opt' }, ' (opcional)') : null), input);
  const form = h('form', { class: 'cform', novalidate: false, onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    const fd = new FormData(form);
    const body = mode === 'registro'
      ? { nombre: String(fd.get('nombre')).trim(), telefono: String(fd.get('telefono')), email: String(fd.get('email') || '').trim(), fecha_nacimiento: fd.get('fecha'), acepta_promos: form.elements.acepta.checked }
      : { telefono: String(fd.get('telefono')), fecha_nacimiento: fd.get('fecha') };
    btn.disabled = true;
    try {
      const r = await api(`/api/club/${mode}`, { method: 'POST', body });
      club.save(r.token, r.cliente);
      lastPts = 0;
      await loadMember(mode === 'registro' ? { bienvenida: true, bono: r.bono } : {});
      scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false; btn.disabled = false;
      if (ex instanceof ApiError && ex.status === 409 && mode === 'registro' && /registrado/.test(ex.message)) {
        err.append(' ', h('button', { type: 'button', style: 'text-decoration:underline;font-weight:800', onclick: () => swapAuth('login') }, 'Entrar'));
      }
    }
  } },
  mode === 'registro' ? fld('f-nombre', 'Nombre', h('input', { id: 'f-nombre', name: 'nombre', required: true, minLength: 2, maxLength: 60, autocomplete: 'name', placeholder: 'Ej. Ana López' })) : null,
  fld('f-tel', 'Teléfono (10 dígitos)', h('input', { id: 'f-tel', name: 'telefono', type: 'tel', required: true, inputMode: 'tel', autocomplete: 'tel', maxLength: 18, placeholder: '686 123 4567', value: club.get()?.telefono || '' })),
  fld('f-fecha', 'Fecha de nacimiento', h('input', { id: 'f-fecha', name: 'fecha', type: 'date', required: true, min: '1915-01-01', max: hoy, autocomplete: 'bday' })),
  mode === 'registro' ? fld('f-email', 'Correo', h('input', { id: 'f-email', name: 'email', type: 'email', maxLength: 120, autocomplete: 'email', placeholder: 'tucorreo@ejemplo.com' }), true) : null,
  mode === 'registro' ? h('label', { class: 'chk' }, h('input', { type: 'checkbox', name: 'acepta', checked: true }), 'Quiero recibir promociones, premios y avisos del club') : null,
  err, btn,
  h('p', { class: 'fine' }, mode === 'registro'
    ? 'Usamos tus datos solo para tu tarjeta de puntos y tus premios. Tu fecha de nacimiento es tu clave para entrar y para tu regalo de cumpleaños.'
    : 'Entra con el teléfono y la fecha de nacimiento con que te registraste.'));
  return form;
}

let authBox;
function swapAuth(mode) {
  const tabs = h('div', { class: 'tabs2', role: 'tablist', 'aria-label': 'Acceso al club' },
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'registro'), onclick: () => swapAuth('registro') }, 'Unirme'),
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'login'), onclick: () => swapAuth('login') }, 'Ya soy socio'));
  authBox.replaceChildren(tabs, authForm(mode));
}

async function showGuest() {
  drawActions();
  if (!info) info = await api('/api/club/info');
  if (!info.activo) {
    root.replaceChildren(h('div', { class: 'off-card' }, h('div', { style: 'font-size:48px' }, '🛠️'), h('h1', { style: 'margin:10px 0 6px;font-size:24px' }, 'El club vuelve muy pronto'),
      h('p', { class: 'muted', style: 'margin:0;color:var(--muted)' }, 'Estamos preparando novedades. Mientras tanto, ¡ve el menú!'),
      h('a', { class: 'c-btn hot rp', href: '../menu/', style: 'margin-top:16px' }, 'Ver menú')));
    return;
  }
  const perk = (em, t, d) => h('div', { class: 'perk' }, h('span', { class: 'em', 'aria-hidden': 'true' }, em), h('div', {}, h('b', {}, t), h('small', {}, d)));
  authBox = h('section', { class: 'auth', id: 'unirme' });
  const ya = Boolean(club.get()?.telefono);
  swapAuth(ya ? 'login' : 'registro');
  root.replaceChildren(
    h('section', { class: 'hero-c' },
      h('div', { class: 'demo' }, vipCard({ nombre: 'Tu nombre aquí', codigo: 'PL······', puntos: 250, nivel: { clave: 'oro', nombre: 'Oro', emoji: '🥇' } }, { demo: true })),
      h('h1', {}, 'Come rico y ', h('span', {}, 'gana premios')),
      h('p', {}, 'Únete gratis al Club Los Plebes en 20 segundos: junta puntos con cada compra y cámbialos por comida y sorpresas.')),
    h('div', { class: 'perks' },
      perk('🎁', info.bono_registro ? `${info.bono_registro} pts de regalo` : 'Regalo de bienvenida', 'Al crear tu tarjeta'),
      perk('⭐', `1 punto por cada $${info.pesos_por_punto}`, 'En el menú o en caja'),
      perk('🎂', 'Regalo de cumpleaños', info.bono_cumple ? `${info.bono_cumple} pts en tu mes` : 'Sorpresa en tu mes'),
      perk('👑', '4 niveles', info.niveles.map((n) => n.emoji).join(' ') + ' Bronce a Leyenda')),
    info.recompensas.length ? h('section', { class: 'c-sec' }, h('h2', {}, 'Premios que puedes ganar'),
      h('div', { class: 'strip', tabindex: '0', role: 'region', 'aria-label': 'Premios del club (desliza para ver más)' }, info.recompensas.map((r) => h('article', { class: 'rw' },
        h('span', { class: `tp ${r.tipo}` }, TIPO[r.tipo]), h('span', { class: 'em', 'aria-hidden': 'true' }, r.emoji),
        h('b', {}, r.nombre), h('p', {}), h('span', { class: 'cost' }, icon('star'), pts(r.costo)))))) : h('div'),
    authBox);
  if (location.hash === '#unirme') requestAnimationFrame(() => authBox.scrollIntoView({ block: 'start' }));
}

/* ---------- Inicio ---------- */
async function init() {
  embers(); ripples();
  try {
    if (club.token) await loadMember();
    else await showGuest();
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) {
      root.replaceChildren(h('div', { class: 'off-card' }, h('p', {}, e.message),
        h('button', { class: 'c-btn hot rp', type: 'button', onclick: () => location.reload() }, 'Reintentar')));
    }
  }
  // Al volver a la pestaña se actualizan puntos y avisos (p. ej. después de pagar en caja).
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && data && !sheet.open) clubApi('/api/club/me').then((d) => { const prev = data.cliente.puntos; data = d; if (d.cliente.puntos !== prev || d.no_leidas) showMember(); }).catch(() => {});
  });
}
init();
