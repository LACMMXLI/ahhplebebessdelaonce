/* Impresión de tickets en impresora térmica de 80 mm.
   El ticket se arma en un <iframe> oculto (con textContent, nunca innerHTML) y se manda a imprimir.
   Si Chrome se abre con --kiosk-printing, imprime directo en la impresora predeterminada sin preguntar. */
import qrcode from './vendor/qrcode.js';

const CFG_KEY = 'plebes_impresion_v1';
export const MODOS = { ambos: 'Comanda de cocina + ticket del cliente', comanda: 'Solo comanda de cocina', ticket: 'Solo ticket del cliente' };

export function printCfg() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { /* sin almacenamiento */ }
  return { auto: !!c.auto, modo: MODOS[c.modo] ? c.modo : 'ambos' };
}
export function savePrintCfg(c) {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch { /* sin almacenamiento */ }
}

const CSS = `
@page{size:80mm auto;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#000}
body{width:72mm;padding:2mm 3mm 6mm;font:600 12.5px/1.3 "Courier New",ui-monospace,monospace;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.c{text-align:center}.r{text-align:right}
h1{margin:0;font-size:17px;font-weight:900;text-transform:uppercase;letter-spacing:.02em}
h2{margin:0;font-size:15px;font-weight:900}
.big{font-size:30px;font-weight:900;line-height:1.05}
.tag{display:inline-block;margin:3px 0;padding:2px 8px;border:2px solid #000;font-weight:900;font-size:15px;text-transform:uppercase}
.inv{background:#000;color:#fff;border-color:#000}
.hr{border:0;border-top:1.5px dashed #000;margin:6px 0}
.hr2{border:0;border-top:3px solid #000;margin:6px 0}
.small{font-size:11px;font-weight:600}
table{width:100%;border-collapse:collapse}
td{vertical-align:top;padding:2px 0}
td.q{width:9mm;font-weight:900}
td.p{width:19mm;text-align:right;white-space:nowrap}
.nota{display:block;font-size:12px;font-weight:700;padding-left:2mm}
.k td{font-size:16px;font-weight:900;padding:3px 0}
.k .nota{font-size:14px;font-weight:900}
.box{border:2px solid #000;padding:4px 6px;margin:6px 0;font-weight:800}
.tot{display:flex;justify-content:space-between;font-size:18px;font-weight:900}
.qr{display:block;width:34mm;height:34mm;margin:4px auto}
.pb{break-after:page;page-break-after:always}
`;

const money = (n) => `$${Number(n).toFixed(2)}`;
const fecha = (iso) => new Date(iso).toLocaleString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const tipoTxt = (t) => (t === 'llevar' ? 'Para llevar' : 'Comer aquí');

function qrDataUrl(url) {
  const qr = qrcode(0, 'M');
  qr.addData(url); qr.make();
  const svg = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
}

/** Construye el contenido de un ticket dentro del documento `doc`. */
function build(doc, p, tipo, negocio, opts) {
  const el = (tag, cls, ...kids) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    for (const k of kids) if (k != null && k !== false) n.append(typeof k === 'string' ? doc.createTextNode(k) : k);
    return n;
  };
  const root = el('div', opts.pb ? 'pb' : '');
  const add = (...kids) => root.append(...kids.filter((k) => k != null && k !== false));
  const items = p.items || [];

  if (tipo === 'comanda') {
    add(
      el('div', 'c', el('span', 'tag inv', 'Cocina'), opts.re ? el('span', 'tag', 'Reimpresión') : null),
      el('div', 'c big', `#${p.id}`),
      el('div', 'c', el('span', 'tag', tipoTxt(p.tipo))),
      el('div', 'c', el('h2', '', p.cliente_nombre)),
      el('div', 'c small', fecha(p.created_at)),
      el('hr', 'hr2'));
    const t = el('table', 'k');
    for (const i of items) {
      t.append(el('tr', '', el('td', 'q', `${i.cantidad}x`), el('td', '', i.nombre, i.nota ? el('span', 'nota', `» ${i.nota}`) : null)));
    }
    add(t, el('hr', 'hr2'),
      p.notas ? el('div', 'box', `NOTA: ${p.notas}`) : null,
      el('div', 'c small', `${items.reduce((s, i) => s + i.cantidad, 0)} artículo(s)`));
    return root;
  }

  add(
    el('div', 'c', el('h1', '', negocio.nombre || 'Los Plebes de la Once')),
    negocio.direccion ? el('div', 'c small', negocio.direccion) : null,
    negocio.telefono ? el('div', 'c small', `Tel. ${negocio.telefono}`) : null,
    el('hr', 'hr'),
    el('div', 'c', el('span', 'big', `#${p.id}`)),
    el('div', 'c', el('span', 'tag', tipoTxt(p.tipo)), opts.re ? el('span', 'tag', 'Copia') : null),
    el('div', '', `Cliente: ${p.cliente_nombre}`),
    p.cliente_telefono ? el('div', '', `Tel: ${p.cliente_telefono}`) : null,
    el('div', 'small', fecha(p.created_at)),
    el('hr', 'hr'));
  const t = el('table');
  for (const i of items) {
    t.append(el('tr', '', el('td', 'q', `${i.cantidad}x`),
      el('td', '', i.nombre, i.nota ? el('span', 'nota', `» ${i.nota}`) : null),
      el('td', 'p', money(i.cantidad * i.precio_unitario))));
  }
  add(t, el('hr', 'hr'),
    el('div', 'tot', el('span', '', 'TOTAL'), el('span', '', money(p.total))),
    p.notas ? el('div', 'box', `Notas: ${p.notas}`) : null,
    p.socio_codigo ? el('div', 'c small', `Socio del club: ${p.socio_codigo} · tus puntos se suman al entregar`) : null,
    el('hr', 'hr'));
  if (p.codigo && opts.origin) {
    const img = el('img', 'qr'); img.alt = ''; img.src = qrDataUrl(`${opts.origin}/pedido/?c=${p.codigo}`);
    add(el('div', 'c small', 'Escanea y sigue tu pedido en vivo'), img);
  }
  add(el('div', 'c', el('h2', '', '¡Gracias por tu pedido!')), el('div', 'c small', 'Pasa a recogerlo cuando esté listo'));
  return root;
}

/* Cola: un trabajo a la vez para que la impresora no reciba dos diálogos encimados. */
let cola = Promise.resolve();

function printJob(fill) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:80mm;height:10px;border:0;opacity:0;pointer-events:none';
    frame.srcdoc = `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><title>Ticket</title><style>${CSS}</style></head><body></body></html>`;
    let done = false;
    const finish = () => { if (done) return; done = true; setTimeout(() => frame.remove(), 500); resolve(); };
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument;
      fill(doc);
      const imgs = [...doc.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })));
      Promise.all(imgs).then(() => {
        const w = frame.contentWindow;
        w.addEventListener('afterprint', finish);
        try { w.focus(); w.print(); } catch { /* sin impresión */ }
        setTimeout(finish, 4000); // por si el navegador no avisa "afterprint"
      });
    }, { once: true });
    document.body.append(frame);
  });
}

/**
 * Imprime un pedido. tipo: 'ambos' | 'comanda' | 'ticket'.
 * Cada parte sale como un trabajo de impresión separado para que la impresora corte entre ellas.
 */
export function imprimirPedido(p, tipo, negocio = {}, { re = false } = {}) {
  const partes = tipo === 'ambos' ? ['comanda', 'ticket'] : [tipo];
  const origin = location.origin;
  for (const parte of partes) {
    cola = cola.then(() => printJob((doc) => doc.body.append(build(doc, p, parte, negocio, { re, origin }))));
  }
  return cola;
}

export function imprimirPrueba(negocio = {}) {
  const demo = {
    id: 0, cliente_nombre: 'Prueba de impresora', cliente_telefono: '', tipo: 'llevar', created_at: new Date().toISOString(),
    notas: 'Si lees esto bien, la impresora está lista ✓', total: 99,
    items: [{ cantidad: 1, nombre: 'Hamburguesa de prueba', nota: 'sin cebolla', precio_unitario: 99 }],
  };
  return imprimirPedido(demo, 'ambos', negocio);
}
