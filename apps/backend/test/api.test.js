import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';

// S3 falso: guarda lo que recibe para verificar subidas y borrados.
const s3 = { puts: [], dels: [] };
const s3Server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.method === 'PUT' && req.url.includes('/platillos/')) s3.puts.push({ url: req.url, size: Buffer.concat(chunks).length });
    if (req.method === 'DELETE') s3.dels.push(req.url);
    res.writeHead(200).end();
  });
});
await new Promise((r) => s3Server.listen(0, r));

Object.assign(process.env, {
  DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://postgres@/plebes_test?host=/tmp&port=54329',
  JWT_SECRET: 'x'.repeat(40),
  CORS_ORIGINS: 'https://menu.example.com',
  ADMIN_EMAIL: 'dueno@example.com',
  ADMIN_PASSWORD: 'contraseña-larga-123',
  S3_ENDPOINT: `http://127.0.0.1:${s3Server.address().port}`,
  S3_ACCESS_KEY: 'k', S3_SECRET_KEY: 's', S3_BUCKET: 'platillos',
  S3_PUBLIC_URL: 'https://files.example.com',
  RATE_LIMIT_REVIEWS: '1000',
  RATE_LIMIT_CLUB: '1000',
  RATE_LIMIT_ORDERS: '1000',
});

const { pool, migrate, query } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { hashPassword } = await import('../src/auth.js');

let server, base, token;

const api = async (path, { method = 'GET', body, auth = false, headers = {}, raw } = {}) => {
  const h = { ...headers };
  if (auth) h.Authorization = `Bearer ${token}`;
  if (body && !raw) h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, json, headers: r.headers };
};

before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await query('INSERT INTO usuarios (email, nombre, password_hash) VALUES ($1,$2,$3)',
    [process.env.ADMIN_EMAIL, 'Dueño', hashPassword(process.env.ADMIN_PASSWORD)]);
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  s3Server.close();
  await pool.end();
});

test('health responde con db y storage', async () => {
  const r = await api('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, db: true, storage: true });
});

test('seed: el menú trae el catálogo completo (promociones ocultas, sin platillos de ejemplo)', async () => {
  const r = await api('/api/menu');
  assert.equal(r.status, 200);
  const cats = r.json.categorias;
  assert.deepEqual(cats.map((c) => c.nombre), ['Burgers', 'Hot Dogs', 'Snacks', 'Nachos', 'Papas', 'Burritos',
    'Comida Mexicana', 'Tortas', 'Sushi', 'Charolas, Teriyaki y más...', 'Mariscos'], 'reutiliza Burgers/Hot Dogs y oculta Promociones');
  const todos = cats.flatMap((c) => c.platillos);
  assert.equal(todos.length, 244);
  assert.equal(cats[0].platillos[0].nombre, 'Hamburguesa Sencilla');
  assert.equal(cats[0].platillos[0].precio, 135);
  assert.ok(todos.every((d) => d.precio > 0));
  assert.ok(!todos.some((d) => /de ejemplo/.test(d.nombre)));
  assert.equal(new Set(cats.find((c) => c.nombre === 'Sushi').platillos.map((d) => d.nombre)).size, 37, 'sin nombres repetidos');
  const ocultas = await query("SELECT count(*)::int AS n FROM platillos p JOIN categorias c ON c.id = p.categoria_id WHERE c.nombre = 'Promociones' AND NOT p.activo");
  assert.equal(ocultas.rows[0].n, 4);
  const adm = await api('/api/settings');
  assert.equal(adm.json.nombre, 'Fatboy', 'la migración 009 pone el nombre nuevo');
  assert.equal(adm.json.slogan, 'El Rey del Sabor');
  assert.equal(adm.json.telefono, '686 202 9161');
  assert.equal(adm.json.whatsapp, '526862029161');
  assert.equal(adm.json.facebook, '');
});

test('rutas admin exigen token', async () => {
  for (const p of ['/api/admin/platillos', '/api/admin/pedidos', '/api/admin/ajustes', '/api/auth/me']) {
    assert.equal((await api(p)).status, 401, p);
  }
  assert.equal((await api('/api/admin/platillos', { headers: { Authorization: 'Bearer basura' } })).status, 401);
});

test('login: credenciales incorrectas y correctas', async () => {
  const mal = await api('/api/auth/login', { method: 'POST', body: { email: 'dueno@example.com', password: 'nope' } });
  assert.equal(mal.status, 401);
  const noUser = await api('/api/auth/login', { method: 'POST', body: { email: 'otro@example.com', password: 'nope' } });
  assert.equal(noUser.status, 401);
  assert.equal(noUser.json.error, mal.json.error);
  const ok = await api('/api/auth/login', { method: 'POST', body: { email: 'DUENO@example.com', password: process.env.ADMIN_PASSWORD } });
  assert.equal(ok.status, 200);
  token = ok.json.token;
  assert.equal((await api('/api/auth/me', { auth: true })).json.user.email, 'dueno@example.com');
});

let burger, snacks;
test('platillos: no se puede publicar sin precio; con precio sí', async () => {
  const cats = (await api('/api/admin/categorias', { auth: true })).json;
  burger = cats.find((c) => c.nombre === 'Burgers');
  snacks = cats.find((c) => c.nombre === 'Snacks');
  const base = { categoria_id: burger.id, nombre: 'Clásica', descripcion: 'Con queso', orden: 1 };

  const sinPrecio = await api('/api/admin/platillos', { method: 'POST', auth: true, body: { ...base, precio: 0, activo: true } });
  assert.equal(sinPrecio.status, 400);
  assert.match(sinPrecio.json.error, /precio/i);

  const ok = await api('/api/admin/platillos', { method: 'POST', auth: true, body: { ...base, precio: '89.5', activo: true } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.precio, 89.5);
  burger.platillo = ok.json;

  const raro = await api('/api/admin/platillos', { method: 'POST', auth: true, body: { ...base, categoria_id: 99999, precio: 10 } });
  assert.equal(raro.status, 400);
  const neg = await api('/api/admin/platillos', { method: 'POST', auth: true, body: { ...base, precio: -5 } });
  assert.equal(neg.status, 400);

  const menu = (await api('/api/menu')).json.categorias;
  const clasica = menu.find((c) => c.nombre === 'Burgers').platillos.find((d) => d.id === ok.json.id);
  assert.equal(clasica.nombre, 'Clásica');
  assert.equal(clasica.imagen_url, null);
});

test('imagen: sube, se reencoda a webp, y se borra al reemplazar', async () => {
  const png = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#c33' } }).png().toBuffer();
  const form = new FormData();
  form.append('imagen', new Blob([png], { type: 'image/png' }), 'x.png');
  const r = await fetch(`${base}/api/admin/platillos/${burger.platillo.id}/imagen`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.match(j.imagen_url, /^https:\/\/files\.example\.com\/platillos\/platillos\/[0-9a-f-]+\.webp$/);
  assert.match(j.imagen_thumb_url, /-sm\.webp$/);
  assert.equal(s3.puts.length, 2, 'imagen grande + miniatura');
  assert.ok(s3.puts[0].size < png.length);
  assert.ok(s3.puts[1].size < s3.puts[0].size, 'la miniatura pesa menos');
  const menuImg = (await api('/api/menu')).json.categorias[0].platillos.find((d) => d.id === burger.platillo.id);
  assert.equal(menuImg.imagen_thumb_url, j.imagen_thumb_url);

  const form2 = new FormData();
  form2.append('imagen', new Blob([Buffer.from('esto no es una imagen')], { type: 'image/png' }), 'x.png');
  const bad = await fetch(`${base}/api/admin/platillos/${burger.platillo.id}/imagen`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form2 });
  assert.equal(bad.status, 400);

  const form3 = new FormData();
  form3.append('imagen', new Blob([png], { type: 'image/png' }), 'y.png');
  await fetch(`${base}/api/admin/platillos/${burger.platillo.id}/imagen`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form3 });
  assert.equal(s3.puts.length, 4);
  assert.equal(s3.dels.length, 2, 'la imagen anterior y su miniatura se borran');

  const del = await api(`/api/admin/platillos/${burger.platillo.id}/imagen`, { method: 'DELETE', auth: true });
  assert.equal(del.json.imagen_url, null);
  assert.equal(del.json.imagen_thumb_url, null);
  assert.equal(s3.dels.length, 4);
});

test('pedidos: el precio sale de la BD, no del cliente', async () => {
  const p2 = (await api('/api/admin/platillos', { method: 'POST', auth: true,
    body: { categoria_id: snacks.id, nombre: 'Papas', precio: 40, activo: true } })).json;
  const pedido = {
    nombre: 'Ana', telefono: '6861112222', tipo: 'llevar', notas: 'sin cebolla',
    items: [{ id: burger.platillo.id, cantidad: 2, nota: 'sin jitomate' }, { id: p2.id, cantidad: 1 }],
    total: 1, precio: 1, // campos que el servidor debe ignorar
  };
  const r = await api('/api/orders', { method: 'POST', body: pedido });
  assert.equal(r.status, 201);
  assert.equal(r.json.total, 2 * 89.5 + 40);
  const url = new URL(r.json.whatsapp_url);
  assert.equal(url.origin + url.pathname, 'https://wa.me/526862029161');
  const text = url.searchParams.get('text');
  assert.match(text, /Ana/);
  assert.match(text, /2 x Clásica/);
  assert.match(text, /Total: \$219/);
  assert.match(text, /sin jitomate/);

  const lista = (await api('/api/admin/pedidos?estado=activos', { auth: true })).json;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].items.length, 2);
  assert.equal(lista[0].estado, 'nuevo');
  const res1 = (await api('/api/admin/pedidos/resumen', { auth: true })).json;
  assert.equal(res1.nuevos, 1);
  assert.equal(res1.hoy, 1);
  assert.equal(res1.ventas_hoy, 219);

  const est = await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'preparando' } });
  assert.equal(est.json.estado, 'preparando');
  const res2 = (await api('/api/admin/pedidos/resumen', { auth: true })).json;
  assert.equal(res2.nuevos, 0);
  assert.equal(res2.preparando, 1);
  assert.equal(res2.activos, 1);
  assert.equal((await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'volando' } })).status, 400);

  // un pedido ya hecho conserva nombre y precio aunque el platillo cambie
  await api(`/api/admin/platillos/${p2.id}`, { method: 'PUT', auth: true,
    body: { categoria_id: snacks.id, nombre: 'Papas XL', precio: 99, activo: true } });
  const sigue = (await api('/api/admin/pedidos', { auth: true })).json[0];
  assert.equal(sigue.items.find((i) => i.nombre === 'Papas').precio_unitario, 40);
});

test('pedidos: seguimiento del cliente, impresión única y tiempos por estado', async () => {
  const r = await api('/api/orders', { method: 'POST', body: { nombre: 'Rosa María López', telefono: '6863334444', tipo: 'llevar',
    items: [{ id: burger.platillo.id, cantidad: 1, nota: 'bien dorada' }] } });
  assert.equal(r.status, 201);
  assert.match(r.json.codigo, /^[A-Za-z0-9]{12}$/);

  const t1 = await api(`/api/orders/${r.json.codigo}`);
  assert.equal(t1.status, 200);
  assert.equal(t1.json.folio, r.json.folio);
  assert.equal(t1.json.estado, 'nuevo');
  assert.equal(t1.json.nombre, 'Rosa'); // solo el primer nombre
  assert.equal(t1.json.telefono, undefined);
  assert.equal(t1.json.items[0].nota, 'bien dorada');
  assert.equal(t1.json.minutos_estimados, 20);
  assert.ok(t1.json.tiempos.recibido);
  assert.equal(t1.json.tiempos.listo, null);
  assert.equal((await api('/api/orders/NOEXISTE123456')).status, 404);
  assert.equal((await api(`/api/orders/${r.json.folio}`)).status, 404); // el folio no sirve para espiar pedidos

  // impresión automática: solo el primer equipo la aparta
  const a = await api(`/api/admin/pedidos/${r.json.folio}/impreso`, { method: 'POST', auth: true, body: { auto: true } });
  assert.equal(a.json.imprimir, true);
  const b = await api(`/api/admin/pedidos/${r.json.folio}/impreso`, { method: 'POST', auth: true, body: { auto: true } });
  assert.equal(b.json.imprimir, false);
  const re = await api(`/api/admin/pedidos/${r.json.folio}/impreso`, { method: 'POST', auth: true, body: {} });
  assert.equal(re.json.imprimir, true); // reimpresión manual siempre se permite
  assert.equal((await api('/api/admin/pedidos/999999/impreso', { method: 'POST', auth: true, body: { auto: true } })).status, 404);
  assert.equal((await api(`/api/admin/pedidos/${r.json.folio}/impreso`, { method: 'POST', body: {} })).status, 401);

  for (const e of ['preparando', 'listo']) await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: e } });
  const t2 = (await api(`/api/orders/${r.json.codigo}`)).json;
  assert.equal(t2.estado, 'listo');
  assert.ok(t2.tiempos.preparando && t2.tiempos.listo);
  const lista = (await api('/api/admin/pedidos?estado=listo', { auth: true })).json;
  const mio = lista.find((p) => p.id === r.json.folio);
  assert.ok(mio.impreso_at && mio.listo_at && mio.codigo);

  await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'entregado' } });
  assert.ok((await api(`/api/orders/${r.json.codigo}`)).json.tiempos.entregado);
  await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'nuevo' } }); // reabrir limpia tiempos
  const t3 = (await api(`/api/orders/${r.json.codigo}`)).json;
  assert.equal(t3.tiempos.listo, null);
  assert.equal(t3.tiempos.entregado, null);
  await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'cancelado' } });
  assert.ok((await api(`/api/orders/${r.json.codigo}`)).json.tiempos.cancelado);

  // tiempo estimado configurable
  assert.equal((await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { pedido_minutos: 0 } })).status, 400);
  await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { pedido_minutos: 25 } });
  assert.equal((await api('/api/settings')).json.pedido_minutos, 25);
  await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { pedido_minutos: 20 } });
  await query('DELETE FROM pedidos WHERE id=$1', [r.json.folio]); // no altera los conteos de las demás pruebas
});

test('pedidos: validaciones y platillos no disponibles', async () => {
  const ok = { nombre: 'Luis', tipo: 'aqui', items: [{ id: burger.platillo.id, cantidad: 1 }] };
  assert.equal((await api('/api/orders', { method: 'POST', body: { ...ok, items: [] } })).status, 400);
  assert.equal((await api('/api/orders', { method: 'POST', body: { ...ok, nombre: '' } })).status, 400);
  assert.equal((await api('/api/orders', { method: 'POST', body: { ...ok, tipo: 'volando' } })).status, 400);
  assert.equal((await api('/api/orders', { method: 'POST', body: { ...ok, items: [{ id: burger.platillo.id, cantidad: 0 }] } })).status, 400);
  assert.equal((await api('/api/orders', { method: 'POST', body: { ...ok, items: [{ id: 99999, cantidad: 1 }] } })).status, 409);

  await api(`/api/admin/platillos/${burger.platillo.id}`, { method: 'PUT', auth: true,
    body: { categoria_id: burger.id, nombre: 'Clásica', precio: 89.5, activo: true, agotado: true } });
  assert.equal((await api('/api/orders', { method: 'POST', body: ok })).status, 409);
  assert.equal((await api('/api/menu')).json.categorias.find((c) => c.nombre === 'Burgers').platillos.find((d) => d.id === burger.platillo.id).agotado, true);
});

test('cancelar un pedido lo saca de las ventas de hoy', async () => {
  const lista = (await api('/api/admin/pedidos?estado=activos', { auth: true })).json;
  await api(`/api/admin/pedidos/${lista[0].id}/estado`, { method: 'PATCH', auth: true, body: { estado: 'cancelado' } });
  const hist = (await api('/api/admin/pedidos?estado=historial', { auth: true })).json;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].estado, 'cancelado');
  assert.equal((await api('/api/admin/pedidos?estado=raro', { auth: true })).status, 400);
  const r = (await api('/api/admin/pedidos/resumen', { auth: true })).json;
  assert.equal(r.ventas_hoy, 0);
  assert.equal(r.hoy, 0);
  assert.equal(r.activos, 0);
});

test('ajustes: validación, persistencia y pausa de pedidos', async () => {
  assert.equal((await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { facebook: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { whatsapp: '686-202' } })).status, 400);
  const r = await api('/api/admin/ajustes', { method: 'PUT', auth: true,
    body: { facebook: 'https://facebook.com/ahhplebes', horario: 'L-D 6pm a 12am', pedidos_activos: false } });
  assert.equal(r.status, 200);
  const pub = (await api('/api/settings')).json;
  assert.equal(pub.facebook, 'https://facebook.com/ahhplebes');
  assert.equal(pub.pedidos_activos, false);
  const blocked = await api('/api/orders', { method: 'POST', body: { nombre: 'X', tipo: 'llevar', items: [{ id: burger.platillo.id, cantidad: 1 }] } });
  assert.equal(blocked.status, 409);
  await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { pedidos_activos: true } });
});

test('categorías: no se borra una con platillos', async () => {
  assert.equal((await api(`/api/admin/categorias/${burger.id}`, { method: 'DELETE', auth: true })).status, 409);
  const nueva = await api('/api/admin/categorias', { method: 'POST', auth: true, body: { nombre: 'Sushi', orden: 5 } });
  assert.equal(nueva.status, 201);
  assert.equal((await api(`/api/admin/categorias/${nueva.json.id}`, { method: 'DELETE', auth: true })).status, 204);
});

test('cambio de contraseña', async () => {
  const mal = await api('/api/auth/password', { method: 'POST', auth: true, body: { actual: 'incorrecta', nueva: 'otra-contraseña-larga' } });
  assert.equal(mal.status, 403);
  const corta = await api('/api/auth/password', { method: 'POST', auth: true, body: { actual: process.env.ADMIN_PASSWORD, nueva: 'corta' } });
  assert.equal(corta.status, 400);
  const ok = await api('/api/auth/password', { method: 'POST', auth: true, body: { actual: process.env.ADMIN_PASSWORD, nueva: 'otra-contraseña-larga' } });
  assert.equal(ok.status, 200);
  const login = await api('/api/auth/login', { method: 'POST', body: { email: 'dueno@example.com', password: 'otra-contraseña-larga' } });
  assert.equal(login.status, 200);
});

test('CORS: solo el origen del frontend; JSON inválido y rutas inexistentes', async () => {
  const bueno = await api('/api/menu', { headers: { Origin: 'https://menu.example.com' } });
  assert.equal(bueno.headers.get('access-control-allow-origin'), 'https://menu.example.com');
  const malo = await api('/api/menu', { headers: { Origin: 'https://evil.example.com' } });
  assert.equal(malo.headers.get('access-control-allow-origin'), null);
  assert.equal((await api('/api/orders', { method: 'POST', raw: '{no json', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await api('/api/nada')).status, 404);
});

test('reseñas: 4-5★ van a Google, 1-3★ quedan como retroalimentación interna', async () => {
  const post = (body) => api('/api/reviews', { method: 'POST', body });
  const put = (body) => api('/api/admin/ajustes', { method: 'PUT', auth: true, body });
  const ID = 'ChIJN1t_tDeuEmsRUsoyG83frY4';

  // La migración 005 deja el ID del negocio; lo vaciamos para probar que sin ID no se inventa ningún enlace
  assert.equal((await api('/api/admin/ajustes', { auth: true })).json.google_place_id, 'ChIJ13nmmzl614ARSHfNKBkOcpM');
  assert.equal((await put({ google_place_id: '' })).status, 200);
  const a = await post({ calificacion: 5 });
  assert.equal(a.status, 201);
  assert.equal(a.json.destino, 'google');
  assert.equal(a.json.url, null);

  assert.equal((await put({ google_place_id: 'corto' })).status, 400);
  assert.equal((await put({ google_place_id: 'https://google.com/maps' })).status, 400);
  assert.equal((await put({ google_place_id: ID })).status, 200);

  const b = await post({ calificacion: 4 });
  assert.equal(b.json.destino, 'google');
  assert.equal(b.json.url, `https://search.google.com/local/writereview?placeid=${ID}`);

  // Calificación baja: queda guardada con su mensaje y NO se envía a Google
  const c = await post({ calificacion: 2, comentario: 'Tardó mucho en llegar', nombre: 'Luis', contacto: '686 111 2222' });
  assert.equal(c.status, 201);
  assert.equal(c.json.destino, 'interno');
  assert.equal(c.json.url, null, 'las calificaciones bajas nunca reciben el enlace de Google');
  const d = await post({ calificacion: 3, comentario: 'Regular' });
  assert.equal(d.json.url, null);

  // Las altas no guardan texto ni datos personales
  const e = await post({ calificacion: 5, comentario: 'Excelente', nombre: 'Ana', contacto: '123' });
  assert.equal(e.json.destino, 'google');
  const hist = (await api('/api/admin/resenas?tipo=google', { auth: true })).json;
  assert.equal(hist.length, 3);
  assert.ok(hist.every((r) => r.comentario === '' && r.nombre === '' && r.contacto === ''));

  // Validaciones
  for (const bad of [{ calificacion: 0 }, { calificacion: 6 }, { calificacion: 3.5 }, { calificacion: '5' }, {}, { calificacion: 2, comentario: 'x'.repeat(1001) }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }

  // El ID de Google no se expone en la API pública
  const pub = (await api('/api/settings')).json;
  assert.equal('google_place_id' in pub, false);
  const adm = (await api('/api/admin/ajustes', { auth: true })).json;
  assert.equal(adm.google_place_id, ID);

  // Vincular con un pedido existente; uno inexistente se ignora sin fallar
  const pedido = (await api('/api/admin/pedidos?limit=1', { auth: true })).json[0];
  const f = await post({ calificacion: 1, comentario: 'Mal servicio', pedido: pedido.id });
  const g = await post({ calificacion: 1, comentario: 'Pedido inexistente', pedido: 999999 });
  assert.equal(g.status, 201);

  // Métricas: 5,4,2,3,5,1,1 -> 7 reseñas
  const m = (await api('/api/admin/resenas/resumen', { auth: true })).json;
  assert.equal(m.total, 7);
  assert.equal(m.promedio, 3);
  assert.equal(m.google, 3);
  assert.equal(m.internas, 4);
  assert.equal(m.pendientes, 4);
  assert.deepEqual(m.distribucion, { 1: 2, 2: 1, 3: 1, 4: 1, 5: 2 });
  assert.equal(m.tendencia.length, 14);
  assert.match(m.tendencia.at(-1).dia, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(m.tendencia.at(-1).total, 7);
  assert.equal(m.tendencia.at(-1).internas, 4);
  assert.equal(m.google_configurado, true);
  assert.equal(m.enlace_google, `https://search.google.com/local/writereview?placeid=${ID}`);

  // Listas y gestión
  const pend = (await api('/api/admin/resenas?tipo=pendientes', { auth: true })).json;
  assert.equal(pend.length, 4);
  assert.ok(pend.every((r) => r.destino === 'interno' && r.estado === 'nuevo'));
  assert.equal(pend[0].comentario, 'Pedido inexistente', 'más recientes primero');
  const conPedido = pend.find((r) => r.id === f.json.id);
  assert.equal(conPedido.pedido_id, pedido.id);
  assert.equal(conPedido.pedido_cliente, pedido.cliente_nombre);
  const luis = pend.find((r) => r.nombre === 'Luis');
  assert.equal(luis.comentario, 'Tardó mucho en llegar');
  assert.equal(luis.contacto, '686 111 2222');

  const ok = await api(`/api/admin/resenas/${luis.id}/estado`, { method: 'PATCH', auth: true, body: { estado: 'atendida' } });
  assert.equal(ok.json.estado, 'atendida');
  assert.equal((await api('/api/admin/resenas?tipo=pendientes', { auth: true })).json.length, 3);
  assert.equal((await api('/api/admin/resenas?tipo=internas', { auth: true })).json.length, 4);
  assert.equal((await api('/api/admin/resenas?tipo=todas', { auth: true })).json.length, 7);
  assert.equal((await api('/api/admin/resenas?tipo=raro', { auth: true })).status, 400);
  assert.equal((await api(`/api/admin/resenas/${luis.id}/estado`, { method: 'PATCH', auth: true, body: { estado: 'volando' } })).status, 400);
  assert.equal((await api(`/api/admin/resenas/${hist[0].id}/estado`, { method: 'PATCH', auth: true, body: { estado: 'nuevo' } })).status, 404, 'las de Google no se gestionan');

  assert.equal((await api(`/api/admin/resenas/${g.json.id}`, { method: 'DELETE', auth: true })).status, 204);
  assert.equal((await api(`/api/admin/resenas/${g.json.id}`, { method: 'DELETE', auth: true })).status, 404);

  // Todo lo administrativo exige sesión
  for (const p of ['/api/admin/resenas', '/api/admin/resenas/resumen']) assert.equal((await api(p)).status, 401, p);
});

test('usuarios: el dueño crea, cambia la contraseña y borra usuarios del panel', async () => {
  const nuevo = { email: 'Cajero@Example.com', nombre: 'Cajero', password: 'clave-del-cajero-1' };
  const c = await api('/api/admin/usuarios', { method: 'POST', auth: true, body: nuevo });
  assert.equal(c.status, 201);
  assert.equal(c.json.email, 'cajero@example.com');
  assert.equal('password_hash' in c.json, false, 'nunca se devuelve la contraseña');
  assert.equal((await api('/api/admin/usuarios', { method: 'POST', auth: true, body: nuevo })).status, 409, 'correo repetido');
  assert.equal((await api('/api/admin/usuarios', { method: 'POST', auth: true, body: { ...nuevo, email: 'otro@example.com', password: 'corta' } })).status, 400);
  assert.equal((await api('/api/admin/usuarios', { method: 'POST', auth: true, body: { ...nuevo, email: 'no-es-correo' } })).status, 400);

  // el nuevo usuario puede entrar
  const login = await api('/api/auth/login', { method: 'POST', body: { email: 'cajero@example.com', password: nuevo.password } });
  assert.equal(login.status, 200);

  const lista = (await api('/api/admin/usuarios', { auth: true })).json;
  assert.equal(lista.length, 2);
  assert.equal(lista.filter((u) => u.yo).length, 1);
  assert.ok(lista.every((u) => !('password_hash' in u)));

  // restablecer contraseña
  assert.equal((await api(`/api/admin/usuarios/${c.json.id}/password`, { method: 'PUT', auth: true, body: { password: 'nueva-clave-cajero-2' } })).status, 200);
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { email: 'cajero@example.com', password: nuevo.password } })).status, 401);
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { email: 'cajero@example.com', password: 'nueva-clave-cajero-2' } })).status, 200);

  // no puede borrarse a sí mismo; sí al otro
  const yo = lista.find((u) => u.yo);
  assert.equal((await api(`/api/admin/usuarios/${yo.id}`, { method: 'DELETE', auth: true })).status, 400);
  assert.equal((await api(`/api/admin/usuarios/${c.json.id}`, { method: 'DELETE', auth: true })).status, 204);
  assert.equal((await api(`/api/admin/usuarios/${c.json.id}`, { method: 'DELETE', auth: true })).status, 404);
  assert.equal((await api('/api/admin/usuarios')).status, 401, 'exige sesión');
});

/* ---------- Club de lealtad ---------- */
const socioApi = (path, tok, opts = {}) => api(path, { ...opts, headers: { Authorization: `Bearer ${tok}` } });
let socio, socioToken;

test('club: registro con datos mínimos, bono de bienvenida y aviso', async () => {
  const info = (await api('/api/club/info')).json;
  assert.equal(info.activo, true);
  assert.equal(info.bono_registro, 50);
  assert.ok(info.recompensas.length >= 5);

  const mal = await api('/api/club/registro', { method: 'POST', body: { nombre: 'Ana', telefono: '123', fecha_nacimiento: '1995-02-30' } });
  assert.equal(mal.status, 400);
  const r = await api('/api/club/registro', { method: 'POST', body: { nombre: 'Ana López', telefono: '+52 (686) 111-2233', email: 'ANA@example.com', fecha_nacimiento: '1995-02-14' } });
  assert.equal(r.status, 201);
  socio = r.json.cliente; socioToken = r.json.token;
  assert.equal(socio.telefono, '6861112233', 'se normaliza a 10 dígitos');
  assert.equal(socio.email, 'ana@example.com');
  assert.equal(socio.puntos, 50);
  assert.match(socio.codigo, /^PL[2-9A-Z]{6}$/);
  assert.equal(socio.nivel.clave, 'bronce');

  const dup = await api('/api/club/registro', { method: 'POST', body: { nombre: 'Otra', telefono: '6861112233', fecha_nacimiento: '1990-01-01' } });
  assert.equal(dup.status, 409);

  const me = (await socioApi('/api/club/me', socioToken)).json;
  assert.equal(me.no_leidas, 1, 'aviso de bienvenida');
  assert.equal(me.movimientos[0].tipo, 'registro');
  const notifs = (await socioApi('/api/club/notificaciones', socioToken)).json;
  assert.match(notifs[0].titulo, /Bienvenid/);
  await socioApi('/api/club/notificaciones/leer', socioToken, { method: 'POST' });
  assert.equal((await socioApi('/api/club/me', socioToken)).json.no_leidas, 0);
});

test('club: entrar con teléfono + fecha de nacimiento; la sesión de socio no abre el panel', async () => {
  const no = await api('/api/club/login', { method: 'POST', body: { telefono: '6861112233', fecha_nacimiento: '1995-02-15' } });
  assert.equal(no.status, 401);
  const ok = await api('/api/club/login', { method: 'POST', body: { telefono: '686 111 2233', fecha_nacimiento: '1995-02-14' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.cliente.id, socio.id);
  assert.equal((await socioApi('/api/admin/club/clientes', ok.json.token)).status, 401);
  assert.equal((await socioApi('/api/admin/pedidos', ok.json.token)).status, 401);
  assert.equal((await api('/api/club/me')).status, 401);
  assert.equal((await api('/api/club/me', { auth: true })).status, 401, 'el token del panel no sirve como socio');
});

test('club: pedido de socio suma puntos al entregarse y los retira si se cancela', async () => {
  const disponible = (await api('/api/menu')).json.categorias.flatMap((c) => c.platillos).find((d) => !d.agotado);
  const r = await socioApi('/api/orders', socioToken, { method: 'POST', body: { nombre: 'Ana', tipo: 'llevar', items: [{ id: disponible.id, cantidad: 3 }] } });
  assert.equal(r.status, 201);
  const esperados = Math.floor(r.json.total / 10);
  assert.equal(r.json.puntos, esperados);
  assert.match(decodeURIComponent(r.json.whatsapp_url), new RegExp(`Socio del club: ${socio.codigo}`));
  const saldo = async () => (await socioApi('/api/club/me', socioToken)).json.cliente.puntos;
  assert.equal(await saldo(), 50, 'aún no se entrega');
  await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'entregado' } });
  assert.equal(await saldo(), 50 + esperados);
  await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'entregado' } });
  assert.equal(await saldo(), 50 + esperados, 'no se dan dos veces');
  await api(`/api/admin/pedidos/${r.json.folio}/estado`, { method: 'PATCH', auth: true, body: { estado: 'cancelado' } });
  assert.equal(await saldo(), 50, 'se retiran al cancelar');
  const invitado = await api('/api/orders', { method: 'POST', body: { nombre: 'X', tipo: 'llevar', items: [{ id: disponible.id, cantidad: 1 }] } });
  assert.equal(invitado.json.puntos, 0);
});

test('club: panel registra compras, ajusta puntos y gestiona socios', async () => {
  const lista = (await api('/api/admin/club/clientes?q=ana', { auth: true })).json;
  assert.equal(lista.length, 1);
  assert.equal((await api('/api/admin/club/clientes?q=1112233', { auth: true })).json.length, 1, 'busca por teléfono');
  assert.equal((await api(`/api/admin/club/clientes?q=${socio.codigo}`, { auth: true })).json.length, 1, 'busca por código de socio');

  const compra = await api(`/api/admin/club/clientes/${socio.id}/compra`, { method: 'POST', auth: true, body: { monto: 455 } });
  assert.equal(compra.status, 200);
  assert.equal(compra.json.ganados, 45);
  assert.equal((await api(`/api/admin/club/clientes/${socio.id}/compra`, { method: 'POST', auth: true, body: { monto: 5 } })).status, 400);
  const regalo = await api(`/api/admin/club/clientes/${socio.id}/puntos`, { method: 'POST', auth: true, body: { puntos: 600, motivo: 'Cliente frecuente' } });
  assert.equal(regalo.json.puntos, 695);
  const quita = await api(`/api/admin/club/clientes/${socio.id}/puntos`, { method: 'POST', auth: true, body: { puntos: -5000, motivo: 'Corrección' } });
  assert.equal(quita.json.puntos, 0, 'nunca queda negativo');
  await api(`/api/admin/club/clientes/${socio.id}/puntos`, { method: 'POST', auth: true, body: { puntos: 500, motivo: 'Reposición' } });

  const det = (await api(`/api/admin/club/clientes/${socio.id}`, { auth: true })).json;
  assert.equal(det.cliente.nivel.clave, 'plata', 'el nivel usa lo ganado en total');
  assert.ok(det.movimientos.length >= 5);
  const upd = await api(`/api/admin/club/clientes/${socio.id}`, { method: 'PUT', auth: true, body: { ...det.cliente, notas: 'Le gusta sin cebolla' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.notas, 'Le gusta sin cebolla');

  const res = (await api('/api/admin/club/resumen', { auth: true })).json;
  assert.equal(res.socios, 1);
  assert.equal(res.por_nivel.plata, 1);
});

test('club: recompensas (producto y no-producto), canje con código y entrega/cancelación', async () => {
  const nueva = await api('/api/admin/club/recompensas', { method: 'POST', auth: true,
    body: { nombre: 'Postre sorpresa', tipo: 'experiencia', costo: 120, emoji: '🍰', platillo_id: burger.platillo.id } });
  assert.equal(nueva.status, 201);
  assert.equal(nueva.json.platillo_id, null, 'solo las de tipo producto ligan platillo');
  const prod = await api('/api/admin/club/recompensas', { method: 'POST', auth: true,
    body: { nombre: 'Clásica gratis', tipo: 'producto', costo: 9999, platillo_id: burger.platillo.id } });
  assert.equal(prod.json.platillo_id, burger.platillo.id);

  const caro = await socioApi('/api/club/canjes', socioToken, { method: 'POST', body: { recompensa_id: prod.json.id } });
  assert.equal(caro.status, 409);
  assert.match(caro.json.error, /Te faltan/);

  const k = await socioApi('/api/club/canjes', socioToken, { method: 'POST', body: { recompensa_id: nueva.json.id } });
  assert.equal(k.status, 201);
  assert.match(k.json.codigo, /^[2-9A-Z]{6}$/);
  assert.equal(k.json.saldo, 380);
  const pend = (await api('/api/admin/club/canjes?estado=pendiente', { auth: true })).json;
  assert.equal(pend.length, 1);
  assert.equal((await api(`/api/admin/club/canjes?codigo=${k.json.codigo.toLowerCase()}`, { auth: true })).json[0].cliente_nombre, 'Ana López');
  assert.equal((await api('/api/admin/club/resumen', { auth: true })).json.canjes_pendientes, 1);

  const ent = await api(`/api/admin/club/canjes/${k.json.id}`, { method: 'PATCH', auth: true, body: { estado: 'entregado' } });
  assert.equal(ent.json.estado, 'entregado');
  assert.equal((await api(`/api/admin/club/canjes/${k.json.id}`, { method: 'PATCH', auth: true, body: { estado: 'cancelado' } })).status, 409);

  const k2 = (await socioApi('/api/club/canjes', socioToken, { method: 'POST', body: { recompensa_id: nueva.json.id } })).json;
  assert.equal(k2.saldo, 260);
  await api(`/api/admin/club/canjes/${k2.id}`, { method: 'PATCH', auth: true, body: { estado: 'cancelado' } });
  const me = (await socioApi('/api/club/me', socioToken)).json;
  assert.equal(me.cliente.puntos, 380, 'se devuelven los puntos');
  assert.equal(me.cliente.nivel.clave, 'plata', 'la devolución no infla el nivel');
  assert.ok((await api('/api/admin/club/recompensas', { auth: true })).json.find((r) => r.id === nueva.json.id).canjes === 1);
});

test('club: avisos por segmento, respeta a quien no quiere promociones y regalo de puntos', async () => {
  const b = (await api('/api/club/registro', { method: 'POST', body: { nombre: 'Beto', telefono: '6869990000', fecha_nacimiento: '2000-07-01', acepta_promos: false } })).json;
  assert.equal((await api('/api/admin/club/notificaciones/alcance', { method: 'POST', auth: true, body: { segmento: 'todos' } })).json.n, 1);
  const n = await api('/api/admin/club/notificaciones', { method: 'POST', auth: true,
    body: { titulo: '2x1 en hot dogs', mensaje: 'Solo este martes', tipo: 'promo', segmento: 'todos', puntos: 20 } });
  assert.equal(n.status, 201);
  assert.equal(n.json.destinatarios, 1);
  assert.equal((await socioApi('/api/club/me', b.token)).json.no_leidas, 1, 'Beto solo tiene su bienvenida');
  const ana = (await socioApi('/api/club/me', socioToken)).json;
  assert.equal(ana.cliente.puntos, 400, 'recibió el regalo');
  assert.ok(ana.no_leidas >= 1);
  const directo = await api('/api/admin/club/notificaciones', { method: 'POST', auth: true,
    body: { titulo: 'Tu pedido especial', tipo: 'recordatorio', segmento: 'cliente', cliente_id: b.cliente.id } });
  assert.equal(directo.json.destinatarios, 1, 'a un socio en particular sí le llega');
  assert.equal((await api('/api/admin/club/notificaciones/alcance', { method: 'POST', auth: true, body: { segmento: 'oro' } })).json.n, 0);
  assert.equal((await api('/api/admin/club/notificaciones', { method: 'POST', auth: true, body: { titulo: 'Oro', tipo: 'promo', segmento: 'oro' } })).status, 409);
  const camp = (await api('/api/admin/club/notificaciones', { auth: true })).json;
  assert.equal(camp.length, 2, 'los avisos automáticos no se listan como campañas');
  assert.equal(camp.find((c) => c.segmento === 'cliente').cliente_nombre, 'Beto');
  assert.equal((await api(`/api/admin/club/clientes/${b.cliente.id}`, { method: 'DELETE', auth: true })).status, 204);
  assert.equal((await socioApi('/api/club/me', b.token)).status, 401, 'cuenta borrada');
});

test('club: regalo de cumpleaños una sola vez al año y el club se puede apagar', async () => {
  const hoy = (await query(`SELECT to_char(now() AT TIME ZONE 'America/Tijuana', 'YYYY-MM-DD') AS d`)).rows[0].d;
  const c = (await api('/api/club/registro', { method: 'POST', body: { nombre: 'Cumple', telefono: '6865550000', fecha_nacimiento: `1990-${hoy.slice(5)}` } })).json;
  const m1 = (await socioApi('/api/club/me', c.token)).json;
  assert.equal(m1.bono_cumple, 100);
  assert.equal(m1.cliente.puntos, 150);
  const m2 = (await socioApi('/api/club/me', c.token)).json;
  assert.equal(m2.bono_cumple, null);
  assert.equal(m2.cliente.puntos, 150);
  assert.equal((await api('/api/admin/club/clientes?filtro=cumple', { auth: true })).json.length, 1);

  await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { club_activo: false } });
  assert.equal((await api('/api/settings')).json.club_activo, false);
  assert.equal((await api('/api/club/registro', { method: 'POST', body: { nombre: 'Tarde', telefono: '6864440000', fecha_nacimiento: '1990-01-01' } })).status, 409);
  await api('/api/admin/ajustes', { method: 'PUT', auth: true, body: { club_activo: true, club_pesos_por_punto: 20 } });
  assert.equal((await api('/api/club/info')).json.pesos_por_punto, 20);
});

// Va al final: agota el límite de intentos fallidos de esta IP.
test('login: los accesos correctos no agotan el límite, los fallidos sí', async () => {
  for (let i = 0; i < 12; i++) {
    const ok = await api('/api/auth/login', { method: 'POST', body: { email: 'dueno@example.com', password: 'otra-contraseña-larga' } });
    assert.equal(ok.status, 200, `intento ${i}`);
  }
  const sigue = await api('/api/auth/login', { method: 'POST', body: { email: 'dueno@example.com', password: 'otra-contraseña-larga' } });
  assert.notEqual(sigue.status, 429);
  let ultimo;
  for (let i = 0; i < 12; i++) ultimo = await api('/api/auth/login', { method: 'POST', body: { email: 'dueno@example.com', password: 'mala' } });
  assert.equal(ultimo.status, 429, 'tras 10 fallos se bloquea');
});
