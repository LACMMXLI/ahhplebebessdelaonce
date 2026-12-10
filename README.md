# Fatboy · El Rey del Sabor — tarjeta digital, menú y pedidos

Tarjeta NFC/QR con el diseño del negocio, menú digital con carrito (el pedido sale por WhatsApp) y un
panel para que el dueño administre **pedidos, platillos, categorías y datos del negocio**.
Pensado para móvil; el panel también se usa cómodo en escritorio.

## Qué incluye

| Sección | Ruta | Qué hace |
|---|---|---|
| **Tarjeta** | `/` | Réplica animada del diseño: logo neón, redes, menú, llamar, WhatsApp, cómo llegar, guardar contacto (.vcf) y compartir. Todos los iconos de redes se ven siempre; los que aún no tienen enlace avisan "estará disponible muy pronto" al tocarlos. Funciona aunque el backend esté caído. |
| **Menú** | `/menu/` | Categorías, fotos, precios, "agotado", carrito con notas, pedido para llevar o comer aquí, confirmación y envío a WhatsApp. |
| **Seguimiento** | `/pedido/?c=…` | El cliente ve su pedido en vivo (recibido, preparando, listo para recoger, entregado), con hora estimada y aviso cuando está listo. |
| **Reseñas** | `/resenas/` | El cliente califica de 1 a 5 estrellas. **4-5★** → se le lleva directo al enlace de Google de tu negocio; **1-3★** → formulario privado de retroalimentación. |
| **Club** | `/club/` | Club de lealtad: registro rápido, tarjeta de socio con QR y nivel, puntos, premios para canjear con código y avisos (ver abajo). |
| **Panel** | `/admin/` | App instalable. Pedidos en vivo (aviso con sonido, **impresión automática de comanda y ticket de 80 mm**, estados, alerta de pedidos atrasados, aviso al cliente por WhatsApp, historial con tiempos, ventas de hoy), platillos con fotos, categorías, ajustes del negocio, **código QR y enlace para el NFC**, cambio de contraseña, y la pestaña **Reseñas** (métricas, mensajes de retroalimentación con fecha y contacto, estado "atendida"). |

## Piezas (cada una se despliega por separado)

```
apps/
  backend/    API Node.js + Express  →  Postgres + almacenamiento S3
  frontend/   Sitio estático (nginx) →  tarjeta (/), menú (/menu/), panel (/admin/)
e2e/          Pruebas de navegador de punta a punta (opcionales, no se despliegan)
```

| Pieza | Qué es | Si se cae… |
|---|---|---|
| **frontend** | nginx con HTML/CSS/JS (sin build) | Nada se ve de cara al cliente, pero el backend y los datos siguen intactos |
| **backend** | API REST + migraciones automáticas | La tarjeta sigue funcionando con datos de respaldo (llamar, WhatsApp, Maps); el menú muestra "No pudimos cargar" con botones para llamar/escribir |
| **Postgres** | Recurso de base de datos de Coolify | `/api/health` responde 503 y el backend reintenta solo al volver |
| **Almacenamiento (MinIO)** | S3 propio para las fotos | El menú y los pedidos siguen; solo dejan de verse/subirse fotos |

Los datos viven en Postgres y las fotos en el bucket S3. El frontend no guarda nada del servidor.

## Despliegue en Coolify (una pieza a la vez)

Crea los 4 recursos en el mismo proyecto/entorno de Coolify, en este orden.

### 1. Postgres
*New Resource → Database → PostgreSQL.* Copia la **URL interna** (`postgres://…@<host-interno>:5432/<db>`). Activa backups programados.

### 2. Almacenamiento S3 (MinIO)
*New Resource → Service → MinIO.* Dale dos dominios: uno para la API S3 (ej. `files.tudominio.com`) y otro opcional para la consola.
1. En la consola crea una **Access Key** (no uses el usuario root en el backend).
2. No hace falta crear el bucket: el backend lo crea (`S3_BUCKET`) y lo deja con **lectura pública** de objetos al arrancar. La escritura exige las credenciales.
3. `S3_PUBLIC_URL` es el dominio público del paso 1 (`https://files.tudominio.com`); `S3_ENDPOINT` puede ser la URL **interna** de MinIO.

### 3. Backend
*New Resource → Application → este repositorio.*
- Rama: **`main`** · Build Pack: **Dockerfile** · Base Directory: **`/apps/backend`** · Puerto: **3000**
- Healthcheck path: `/api/health`
- Dominio: `https://api.tudominio.com`
- En *Watch Paths* pon `apps/backend/**` para que un cambio del frontend no redespliegue el backend.

Variables (ver `apps/backend/.env.example`):

| Variable | Valor |
|---|---|
| `DATABASE_URL` | URL interna de Postgres |
| `JWT_SECRET` | `openssl rand -hex 32` |
| `CORS_ORIGINS` | `https://tudominio.com` (el dominio del frontend; varios separados por coma) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Primer usuario del dueño (mín. 10 caracteres). Solo se crea si no hay usuarios; luego cambia la contraseña desde el panel |
| `S3_ENDPOINT` | URL interna de MinIO |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | La Access Key del paso 2 |
| `S3_BUCKET` | `platillos` |
| `S3_PUBLIC_URL` | `https://files.tudominio.com` |
| `TRUST_PROXY` | `1` (Traefik de Coolify). Pon `2` si además hay Cloudflare delante |
| `RATE_LIMIT_REVIEWS` / `RATE_LIMIT_ORDERS` | `10` y `10` (calificaciones y pedidos por IP cada 15 min, anti-spam). No los subas en producción |
| `BUSINESS_TZ` | `America/Tijuana` (zona para "ventas de hoy") |

Al arrancar aplica las migraciones (`apps/backend/migrations`) y crea las categorías iniciales. No inventa precios: los 3 platillos de ejemplo quedan **ocultos y sin precio**.

### 4. Frontend
*New Resource → Application → este repositorio.*
- Rama: **`main`** · Build Pack: **Dockerfile** · Base Directory: **`/apps/frontend`** · Puerto: **80**
- Healthcheck path: `/healthz`
- Dominio: `https://tudominio.com`
- *Watch Paths:* `apps/frontend/**`

| Variable | Valor |
|---|---|
| `API_URL` | `https://api.tudominio.com` (debe ser **https** si el sitio es https) |
| `SITE_URL` | `https://tudominio.com` (para la vista previa al compartir en WhatsApp/Facebook) |

La imagen es la misma en cualquier entorno: `API_URL` y `SITE_URL` se aplican al arrancar el contenedor.

### Primer uso
1. Entra a `https://tudominio.com/admin/` con `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
2. **Ajustes**: confirma teléfono y WhatsApp; agrega Facebook, Instagram, TikTok cuando existan (mientras estén vacíos, su icono se ve y avisa "muy pronto"). Ahí mismo están el **enlace y el QR** de la tarjeta para grabar el NFC e imprimir.
3. **Platillos**: edita los de ejemplo o crea los tuyos (precio obligatorio para publicar) y sube la foto.
4. Deja el panel abierto en el celular o la tablet del local: avisa con sonido cuando llega un pedido.

## Reseñas de Google
1. En **Ajustes → Reseñas de Google** captura el **ID de lugar (Place ID)** de tu negocio. Búscalo con el
   [Place ID Finder de Google](https://developers.google.com/maps/documentation/javascript/examples/places-placeid-finder):
   escribe el nombre del negocio y copia el ID (empieza con `ChIJ…`). Hay un botón para probar el enlace.
2. Comparte el enlace `https://tudominio.com/resenas/` con tus clientes (el panel lo muestra en la pestaña Reseñas).
3. **4 y 5 estrellas**: se registra la calificación y se envía al cliente a
   `https://search.google.com/local/writereview?placeid=<tu ID>`. No se guarda ningún dato personal.
   Mientras el ID esté vacío no se envía a nadie a Google.
4. **1 a 3 estrellas**: el cliente deja un mensaje (y opcionalmente nombre y teléfono/correo). Lo ves en la pestaña
   **Reseñas** → *Por atender*, con fecha, contacto (llamar/WhatsApp) y el pedido relacionado; lo marcas *atendida* o lo borras.
   Llega un aviso con sonido cuando entra uno nuevo.
5. Las métricas muestran promedio, distribución de estrellas, últimos 14 días y cuántos clientes fueron enviados a Google.
   Ojo: eso cuenta **clientes dirigidos a Google**, no reseñas publicadas (Google no avisa cuántos terminan publicando).

> **Aviso sobre las políticas de Google.** Google pide no "filtrar" reseñas (mandar a Google solo a quien califica bien);
> si lo detecta puede eliminar reseñas o sancionar el perfil. Es una decisión del negocio; aquí solo se deja constancia.

## Club de lealtad

Página para clientes en **`/club/`** (enlazada desde la tarjeta y el menú) y pestaña **Club** en el panel.

- **Registro en segundos:** nombre, teléfono, fecha de nacimiento y correo (opcional). El cliente vuelve a entrar con su teléfono + fecha de nacimiento; la sesión dura 180 días en su celular.
- **Puntos:** 1 punto por cada $X (configurable en Ajustes). Se suman cuando un pedido hecho desde el menú con la sesión abierta se marca **Entregado** (y se retiran si luego se cancela). Las compras en mostrador se registran en Club → Socios → *Registrar compra*.
- **Regalos automáticos:** puntos de bienvenida y de cumpleaños (una vez al año, en su mes).
- **Niveles:** Bronce, Plata (500), Oro (1,500) y Leyenda (4,000) según los puntos ganados en total; canjear no baja de nivel.
- **Recompensas:** productos del menú, descuentos o experiencias. El cliente canjea y recibe un código de 6 caracteres; en caja se busca en Club → Canjes y se marca *Entregar* (cancelar devuelve los puntos). El panel suena y avisa cuando alguien canjea.
- **Avisos:** campañas a todos, por nivel, a cumpleañeros del mes, a quien no visita hace 30 días o a un socio, con regalo de puntos opcional. Llegan a la campanita de la tarjeta del socio. Quien desmarca "recibir promociones" solo recibe avisos personales. Desde la ficha del socio también hay botón de WhatsApp.
- **Privacidad:** el dueño puede borrar a un socio y todos sus datos desde su ficha.

## Cómo funciona un pedido
1. El cliente arma el carrito en `/menu/` (se guarda en su navegador).
2. Al enviar, el backend **recalcula los precios desde la base de datos** (nunca confía en el cliente) y guarda el pedido con un código secreto de seguimiento.
3. El cliente ve **"Seguir mi pedido en vivo"** (`/pedido/?c=…`): pasos Recibido → En preparación → Listo para recoger → Entregado, hora estimada, y aviso con sonido, vibración y confeti cuando está listo. Si regresa al menú, ve su pedido en curso arriba. Si quiere, también puede mandarlo por WhatsApp.
4. En el panel suena el aviso y, en la PC de caja con impresión automática, **sale solo la comanda de cocina y el ticket del cliente** (80 mm, con QR de seguimiento).
5. El equipo lo pasa a *preparando → listo → entregado* (o lo cancela). Con "listo" aparece **"Avisar por WhatsApp"**, que abre el chat del cliente con el mensaje escrito. Si un pedido pasa del tiempo estimado (Ajustes → Pedidos en línea), se marca en rojo y suena.
6. Al entregar, los socios del club reciben sus puntos. El historial muestra cuánto tardó cada pedido.

No hay pagos en línea: el cliente paga al recoger.

### PC de caja con impresora térmica USB (80 mm)
1. Instala el controlador de la impresora y ponla como **predeterminada** en Windows, con papel de 80 mm.
2. Crea un acceso directo de Chrome con destino:
   `"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=https://tudominio.com/admin/`
   (`--kiosk-printing` imprime directo, sin ventana de impresión).
3. Abre el panel desde ese acceso directo, entra marcando **"Mantener la sesión en este equipo"** y en Pedidos → **Impresora** activa la impresión automática y pulsa *Imprimir prueba*.
4. Deja el panel abierto y a la vista (minimizado, Chrome lo revisa más lento y un pedido puede tardar hasta 1 minuto). Cada pedido se imprime **una sola vez** aunque el panel esté abierto en varios equipos; cualquier pedido se puede reimprimir con un botón.

El panel también se puede **instalar como app** (Chrome → icono de instalar en la barra de direcciones) y mantiene la pantalla encendida mientras está abierto. Para no tener que volver a entrar cada 8 horas en la PC de caja, sube `JWT_TTL` en el backend (por ejemplo `7d`).

## Seguridad
- Contraseñas con scrypt; sesiones JWT de 8 h. Solo los intentos de login **fallidos** cuentan para el límite (10 cada 15 min por IP); los pedidos también tienen límite por IP.
- Todo contenido de clientes se muestra con `textContent` (sin `innerHTML`); CSP restrictiva y cabeceras de seguridad en nginx; `/admin/` con `noindex`.
- Las imágenes se re-codifican a WebP en el servidor (descarta metadatos y archivos que no sean imagen) y se crea una miniatura.
- El bucket solo permite **leer** objetos al público.

## Desarrollo local
```bash
# Opción A: todo junto con Docker (solo desarrollo; en producción cada pieza va por separado)
docker compose -f docker-compose.dev.yml up --build
#   Sitio http://localhost:8080 · Panel http://localhost:8080/admin/ · API http://localhost:3000
#   Panel: dueno@example.com / cambia-esta-contraseña

# Opción B: sin Docker
cd apps/backend && cp .env.example .env && npm ci && npm run dev
cd apps/frontend/public && python3 -m http.server 8080     # config.js apunta a http://localhost:3000
```

## Pruebas
**Backend** (15 pruebas de API con Postgres real; necesitan una base vacía exclusiva):
```bash
cd apps/backend && TEST_DATABASE_URL=postgres://user:pass@localhost:5432/plebes_test npm test
```
> Estas pruebas **borran el esquema `public`** de esa base: usa una base solo para tests.

**De punta a punta** (navegador real, ~60 pasos): tarjeta, menú, carrito, pedido, reseñas, panel, QR, accesibilidad
(axe, WCAG 2 AA), desborde horizontal en 360/390/768/1280 px, movimiento reducido, teclado y CSP.
Corren contra un entorno ya levantado (p. ej. el de `docker-compose.dev.yml`):
```bash
cd e2e && npm install && npx playwright install chromium
npm test                                   # usa http://localhost:8080 y http://localhost:3000
BASE_URL=https://tudominio.com API_URL=https://api.tudominio.com ADMIN_EMAIL=… ADMIN_PASSWORD=… npm test
SHOTS_DIR=./capturas npm test              # además guarda capturas de pantalla
```
Para repetirlas seguido necesitan `RATE_LIMIT_REVIEWS` y `RATE_LIMIT_ORDERS` altos en el backend (el compose de desarrollo ya lo trae).
Crean sus propios datos (`E2E-…`) y los borran; los pedidos de prueba quedan en el historial, así que
úsalas en desarrollo o en un entorno de pruebas.

## Pendiente de tu parte
- Enlace de **Facebook** (y TikTok/Instagram cuando existan) → se agrega desde **Ajustes**.
- **Platillos, precios y fotos** reales → desde **Platillos**.
- Dominio(s) y DNS para frontend, API y archivos.
