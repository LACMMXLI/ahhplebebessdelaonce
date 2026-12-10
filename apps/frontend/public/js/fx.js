/* Efectos visuales: brasas, aparición al hacer scroll y onda al tocar. Todo es opcional:
   si algo falla o el usuario pide menos movimiento, la página funciona igual. */

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- Brasas ascendentes ---------- */
export function embers() {
  const canvas = document.getElementById('embers');
  if (!canvas || reduced || navigator.connection?.saveData) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let w = 0; let h = 0; let dpr = 1; let raf = 0; let last = 0;
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 32;
  const sctx = sprite.getContext('2d');
  const g = sctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,230,160,1)');
  g.addColorStop(0.25, 'rgba(255,150,50,.85)');
  g.addColorStop(1, 'rgba(255,60,10,0)');
  sctx.fillStyle = g; sctx.fillRect(0, 0, 32, 32);

  const parts = [];
  const spawn = (initial) => ({
    x: Math.random() * w,
    y: initial ? Math.random() * h : h + 10,
    vy: 14 + Math.random() * 36,          // px por segundo
    sway: 8 + Math.random() * 22,
    phase: Math.random() * Math.PI * 2,
    size: 5 + Math.random() * 11,
    life: Math.random() * Math.PI * 2,
    tw: 1.2 + Math.random() * 2.2,
  });
  const resize = () => {
    dpr = Math.min(devicePixelRatio || 1, 1.5);
    w = innerWidth; h = innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = w < 600 ? 26 : 48;
    while (parts.length < n) parts.push(spawn(true));
    parts.length = n;
  };
  const frame = (t) => {
    const dt = Math.min((t - last) / 1000 || 0.016, 0.05); last = t;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      p.y -= p.vy * dt; p.life += p.tw * dt; p.phase += dt;
      const x = p.x + Math.sin(p.phase) * p.sway;
      const fade = Math.min(1, p.y / (h * 0.35));       // se apagan al subir
      const a = Math.max(0, (0.35 + 0.35 * Math.sin(p.life)) * fade);
      if (p.y < -20 || a <= 0.01) { parts[i] = spawn(false); continue; }
      ctx.globalAlpha = a;
      ctx.drawImage(sprite, x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    raf = requestAnimationFrame(frame);
  };
  const start = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
  addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  resize(); start();
}

/* ---------- Aparición escalonada ---------- */
export function reveal(root = document) {
  const els = [...root.querySelectorAll('.rv:not(.in)')];
  els.forEach((el, i) => el.style.setProperty('--i', String(Math.min(i, 8))));
  if (reduced || !('IntersectionObserver' in window)) { els.forEach((el) => el.classList.add('in', 'shown')); return; }
  // Al terminar la entrada se suelta la animación para que el elemento pueda inclinarse o elevarse.
  els.forEach((el) => el.addEventListener('animationend', (e) => {
    if (e.target === el && e.animationName === 'rise') el.classList.add('shown');
  }));
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  els.forEach((el) => io.observe(el));
}

/* ---------- Onda al tocar ---------- */
export function ripples() {
  if (reduced) return;
  document.addEventListener('pointerdown', (e) => {
    const host = e.target.closest?.('.rp');
    if (!host || host.disabled) return;
    const r = host.getBoundingClientRect();
    const size = Math.max(r.width, r.height) * 2;
    const dot = document.createElement('span');
    dot.className = 'ripple';
    dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
    host.append(dot);
    dot.addEventListener('animationend', () => dot.remove(), { once: true });
  }, { passive: true });
}

/* ---------- Chispas al tocar ---------- */
export function sparks() {
  if (reduced || !Element.prototype.animate) return;
  document.addEventListener('pointerdown', (e) => {
    const host = e.target.closest?.('.rp');
    if (!host || host.disabled) return;
    const color = getComputedStyle(host).getPropertyValue('--c').trim() || '#ffd24a';
    const n = 9;
    for (let i = 0; i < n; i++) {
      const dot = document.createElement('span');
      const size = 3 + Math.random() * 4;
      dot.style.cssText = `position:fixed;z-index:120;left:${e.clientX - size / 2}px;top:${e.clientY - size / 2}px;width:${size}px;height:${size}px;border-radius:50%;pointer-events:none;background:${color};box-shadow:0 0 10px ${color}`;
      document.body.append(dot);
      const ang = (i / n) * Math.PI * 2 + Math.random() * 0.6;
      const dist = 34 + Math.random() * 46;
      const dx = Math.cos(ang) * dist; const dy = Math.sin(ang) * dist;
      const anim = dot.animate([
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: `translate(${dx}px,${dy + 18}px) scale(0)`, opacity: 0 },
      ], { duration: 520 + Math.random() * 280, easing: 'cubic-bezier(.15,.7,.3,1)' });
      anim.onfinish = () => dot.remove();
      anim.oncancel = () => dot.remove();
    }
  }, { passive: true });
}

/* ---------- Brillo que sigue al puntero e inclinación 3D (solo con mouse) ---------- */
export function pointerFx() {
  if (reduced) return;
  const fine = matchMedia('(hover:hover) and (pointer:fine)').matches;
  let tilted = null; let raf = 0; let ev = null;
  const reset = () => { if (tilted) { tilted.style.transform = ''; tilted = null; } };
  const apply = () => {
    raf = 0;
    const e = ev; if (!e) return;
    const t = e.target instanceof Element ? e.target : null;
    const host = t?.closest('.rp');
    if (host) {
      const r = host.getBoundingClientRect();
      host.style.setProperty('--gx', `${e.clientX - r.left}px`);
      host.style.setProperty('--gy', `${e.clientY - r.top}px`);
    }
    const panel = t?.closest('.panel');
    if (panel) {
      const r = panel.getBoundingClientRect();
      panel.style.setProperty('--mx', `${e.clientX - r.left}px`);
      panel.style.setProperty('--my', `${e.clientY - r.top}px`);
    }
    if (!fine) return;
    const el = t?.closest('.tilt');
    if (el !== tilted) reset();
    if (el) {
      const r = el.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5; const py = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = `perspective(900px) rotateX(${(-py * 7).toFixed(2)}deg) rotateY(${(px * 5).toFixed(2)}deg) translateY(-2px)`;
      tilted = el;
    }
  };
  const on = (e) => { ev = e; if (!raf) raf = requestAnimationFrame(apply); };
  document.addEventListener('pointermove', on, { passive: true });
  document.addEventListener('pointerdown', on, { passive: true });
  document.addEventListener('pointerleave', reset);
  addEventListener('blur', reset);
}

/* ---------- Profundidad en la portada: se mueve con el scroll y con el puntero ---------- */
export function parallax(hero) {
  if (!hero || reduced) return;
  let raf = 0; let px = 0; let py = 0;
  const apply = () => {
    raf = 0;
    hero.style.setProperty('--sy', String(Math.max(0, Math.min(scrollY, 420))));
    hero.style.setProperty('--px', px.toFixed(3));
    hero.style.setProperty('--py', py.toFixed(3));
  };
  const queue = () => { if (!raf) raf = requestAnimationFrame(apply); };
  addEventListener('scroll', queue, { passive: true });
  if (matchMedia('(hover:hover) and (pointer:fine)').matches) {
    addEventListener('pointermove', (e) => { px = e.clientX / innerWidth - 0.5; py = e.clientY / innerHeight - 0.5; queue(); }, { passive: true });
  }
}

/** Cierra un <dialog> con animación de salida. */
export function closeDialog(dlg) {
  if (!dlg.open) return;
  if (reduced) { dlg.close(); return; }
  dlg.classList.add('closing');
  let finished = false;
  const done = () => { if (finished) return; finished = true; dlg.classList.remove('closing'); dlg.close(); };
  // animationend burbuja desde los hijos: solo cuenta la del propio diálogo.
  dlg.addEventListener('animationend', (e) => { if (e.target === dlg && !e.pseudoElement) done(); });
  setTimeout(done, 400);
}

/** Vuela un punto de color desde un elemento hasta otro (al agregar al carrito). */
export function fly(from, to, color = '#ff8a1f') {
  if (reduced || !from || !to || !to.getBoundingClientRect) return;
  // `from` puede ser un elemento o un DOMRect ya medido (el botón se reemplaza al re-pintar).
  const a = from.getBoundingClientRect ? from.getBoundingClientRect() : from; const b = to.getBoundingClientRect();
  if (!b.width) return;
  const dot = document.createElement('span');
  dot.style.cssText = `position:fixed;z-index:150;left:0;top:0;width:18px;height:18px;border-radius:50%;pointer-events:none;background:${color};box-shadow:0 0 14px ${color}`;
  document.body.append(dot);
  const sx = a.left + a.width / 2 - 9; const sy = a.top + a.height / 2 - 9;
  const ex = b.left + b.width / 2 - 9; const ey = b.top + b.height / 2 - 9;
  const anim = dot.animate([
    { transform: `translate(${sx}px,${sy}px) scale(1)`, opacity: 1 },
    { transform: `translate(${(sx + ex) / 2}px,${Math.min(sy, ey) - 80}px) scale(1.2)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${ex}px,${ey}px) scale(.3)`, opacity: 0.2 },
  ], { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)' });
  anim.onfinish = () => dot.remove();
}

/** Lluvia de confeti para celebrar (bienvenida, canjes, cumpleaños). */
export function confetti({ count = 140, duration = 2600 } = {}) {
  if (reduced) return;
  const c = document.createElement('canvas');
  c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:300';
  c.setAttribute('aria-hidden', 'true');
  document.body.append(c);
  const ctx = c.getContext('2d');
  if (!ctx) { c.remove(); return; }
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = innerWidth; const hgt = innerHeight;
  c.width = w * dpr; c.height = hgt * dpr; ctx.scale(dpr, dpr);
  const colors = ['#ffd24a', '#ff8a1f', '#ff2bd6', '#2b7bff', '#1ee05a', '#ffffff', '#ff4a4a'];
  const ps = Array.from({ length: count }, (_, i) => {
    const fromLeft = i % 2 === 0;
    return {
      x: fromLeft ? -10 : w + 10, y: hgt * (0.55 + Math.random() * 0.3),
      vx: (fromLeft ? 1 : -1) * (4 + Math.random() * 9), vy: -(9 + Math.random() * 11),
      r: 4 + Math.random() * 5, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4,
      c: colors[i % colors.length], shape: i % 3,
    };
  });
  const t0 = performance.now();
  const frame = (t) => {
    const k = (t - t0) / duration;
    ctx.clearRect(0, 0, w, hgt);
    for (const p of ps) {
      p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - k * k); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillStyle = p.c;
      if (p.shape === 0) ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
      else if (p.shape === 1) { ctx.beginPath(); ctx.arc(0, 0, p.r / 1.6, 0, 6.28); ctx.fill(); }
      else { ctx.beginPath(); ctx.moveTo(0, -p.r); ctx.lineTo(p.r, p.r); ctx.lineTo(-p.r, p.r); ctx.fill(); }
      ctx.restore();
    }
    if (k < 1) requestAnimationFrame(frame); else c.remove();
  };
  requestAnimationFrame(frame);
}

/** Cuenta animada de un número (puntos). */
export function countUp(el, to, from = 0, ms = 1100) {
  if (reduced || to === from) { el.textContent = to.toLocaleString('es-MX'); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms); const e = 1 - (1 - k) ** 3;
    el.textContent = Math.round(from + (to - from) * e).toLocaleString('es-MX');
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export const prefersReducedMotion = reduced;
