/* Seguimiento del pedido en vivo: el cliente ve en qué paso va y le avisamos cuando está listo. */
import { h, api, ApiError, money, telHref, waHref, trackedOrders } from './lib.js';
import { icon } from './icons.js';
import { embers, ripples, confetti, prefersReducedMotion } from './fx.js';

const root = document.getElementById('root');
const codigo = new URLSearchParams(location.search).get('c') || '';
let ultimo = null;
let timer;

const PASOS = [
  ['nuevo', 'Recibido', '📝', 'Ya tenemos tu pedido'],
  ['preparando', 'En preparación', '🔥', 'Lo estamos cocinando'],
  ['listo', 'Listo para recoger', '🍔', '¡Pasa por él!'],
  ['entregado', 'Entregado', '✅', '¡Buen provecho!'],
];
const HERO = {
  nuevo: ['📝', '¡Recibimos tu pedido!', 'En un momento empezamos a prepararlo.'],
  preparando: ['🔥', 'Tu pedido está en la plancha', 'Lo estamos preparando con todo el sabor.'],
  listo: ['🍔', '¡Tu pedido está listo!', 'Pasa a recogerlo, te estamos esperando.'],
  entregado: ['✅', '¡Pedido entregado!', 'Gracias por tu preferencia. ¡Buen provecho!'],
  cancelado: ['🚫', 'Pedido cancelado', 'Si tienes dudas, comunícate con nosotros.'],
};
const hora = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' });

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [784, 988, 1319].forEach((f, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain(); const t = ctx.currentTime + i * 0.16;
      o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35); o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.4);
    });
  } catch { /* sin audio */ }
}

function render(p) {
  const [emoji, titulo, sub] = HERO[p.estado];
  const idx = PASOS.findIndex(([k]) => k === p.estado);
  const activo = p.estado === 'nuevo' || p.estado === 'preparando';
  const eta = new Date(new Date(p.tiempos.recibido).getTime() + p.minutos_estimados * 60000);
  const tel = p.negocio.telefono ? telHref(p.negocio) : null;
  const wa = waHref(p.negocio, `Hola, pregunto por mi pedido #${p.folio}`);

  root.replaceChildren(...[
    h('div', { class: `t-hero ${p.estado}` },
      h('div', { class: 't-emoji', 'aria-hidden': 'true' }, emoji),
      h('span', { class: 't-folio' }, `Pedido #${p.folio}${p.nombre ? ` · ${p.nombre}` : ''}`),
      h('h1', {}, titulo),
      h('p', {}, sub),
      activo ? h('div', { class: 't-eta' }, h('small', {}, 'Hora estimada'), h('b', {}, hora(eta))) : null,
      p.estado === 'listo' ? h('div', { class: 't-eta ready' }, h('small', {}, 'Listo desde'), h('b', {}, hora(p.tiempos.listo))) : null),
    p.estado === 'cancelado' ? null : h('ol', { class: 't-steps', 'aria-label': 'Avance del pedido' },
      ...PASOS.map(([k, label, ic, desc], i) => h('li', {
        class: `${i < idx ? 'done' : ''}${i === idx ? ' now' : ''}`, 'aria-current': i === idx ? 'step' : null },
      h('span', { class: 'dot', 'aria-hidden': 'true' }, i < idx ? '✓' : ic),
      h('div', {}, h('b', {}, label), h('small', {}, p.tiempos[k === 'nuevo' ? 'recibido' : k] ? hora(p.tiempos[k === 'nuevo' ? 'recibido' : k]) : desc))))),
    h('section', { class: 't-card' },
      h('h2', {}, p.tipo === 'llevar' ? '🥡 Para llevar' : '🍽️ Para comer aquí'),
      h('ul', { class: 't-items' }, ...p.items.map((i) => h('li', {},
        h('span', {}, h('b', {}, `${i.cantidad}×`), ` ${i.nombre}`, i.nota ? h('small', {}, i.nota) : null),
        h('span', {}, money(i.cantidad * i.precio_unitario))))),
      p.notas ? h('p', { class: 't-note' }, p.notas) : null,
      h('div', { class: 't-total' }, h('span', {}, 'Total'), h('b', {}, money(p.total))),
      p.socio ? h('p', { class: 't-club' }, p.puntos > 0 ? `👑 +${p.puntos} puntos sumados a tu tarjeta del club` : '👑 Tus puntos del club se suman al entregarte el pedido') : null),
    h('section', { class: 't-card t-place' },
      h('h2', {}, `📍 ${p.negocio.nombre}`),
      p.negocio.direccion ? h('p', {}, p.negocio.direccion) : null,
      h('div', { class: 't-acts' },
        p.negocio.maps ? h('a', { class: 't-btn rp', href: p.negocio.maps, target: '_blank', rel: 'noopener noreferrer' }, icon('map'), 'Cómo llegar') : null,
        tel ? h('a', { class: 't-btn rp', href: tel }, icon('phone'), 'Llamar') : null,
        wa ? h('a', { class: 't-btn green rp', href: wa, target: '_blank', rel: 'noopener noreferrer' }, icon('waline'), 'WhatsApp') : null)),
    activo || p.estado === 'listo' ? h('p', { class: 't-live' }, h('i', { 'aria-hidden': 'true' }), 'Se actualiza solo · no cierres esta página') : null,
    p.estado === 'entregado' ? h('a', { class: 't-btn big rp', href: `../resenas/?pedido=${p.folio}` }, '⭐ Califica tu pedido') : null,
    h('a', { class: 't-btn ghost rp', href: '../menu/' }, 'Volver al menú')].filter(Boolean));
  document.title = `${p.estado === 'listo' ? '✅ ¡Listo! ' : ''}Pedido #${p.folio} · ${titulo}`;
}

async function cargar() {
  clearTimeout(timer);
  try {
    const p = await api(`/api/orders/${encodeURIComponent(codigo)}`);
    if (ultimo && ultimo !== p.estado && p.estado === 'listo') {
      chime(); navigator.vibrate?.([200, 100, 200, 100, 400]);
      if (!prefersReducedMotion) confetti();
    }
    if (ultimo !== p.estado) render(p);
    ultimo = p.estado;
    trackedOrders.update(codigo, p.estado);
    if (p.estado !== 'entregado' && p.estado !== 'cancelado') timer = setTimeout(cargar, document.hidden ? 30000 : 10000);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      trackedOrders.remove(codigo);
      root.replaceChildren(h('div', { class: 't-hero cancelado' }, h('div', { class: 't-emoji' }, '🔎'), h('h1', {}, 'No encontramos ese pedido'),
        h('p', {}, 'Revisa que el enlace esté completo.'), h('a', { class: 't-btn rp', href: '../menu/' }, 'Ir al menú')));
      return;
    }
    if (!ultimo) root.replaceChildren(h('p', { class: 't-loading' }, 'Sin conexión. Reintentando…'));
    timer = setTimeout(cargar, 8000);
  }
}

embers(); ripples();
document.addEventListener('visibilitychange', () => { if (!document.hidden && ultimo && ultimo !== 'entregado' && ultimo !== 'cancelado') cargar(); });
if (codigo) cargar();
else root.replaceChildren(h('div', { class: 't-hero cancelado' }, h('div', { class: 't-emoji' }, '🔎'), h('h1', {}, 'Falta el código del pedido'),
  h('a', { class: 't-btn rp', href: '../menu/' }, 'Ir al menú')));
