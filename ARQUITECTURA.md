# Cuervito — Arquitectura

Marketplace de fotografía de eventos deportivos. El fotógrafo sube las fotos de
una carrera o partido, la plataforma las indexa por **cara** y por **número de
dorsal**, y cada participante encuentra las suyas y las compra sin necesidad de
crear una cuenta.

**Escala del código:** 216 archivos TS/TSX (~35.500 líneas) + 15 hojas de estilo
(~10.200 líneas). 38 páginas, 36 rutas de API, 30 modelos y enums en Prisma.

---

## 1. Stack

| Capa | Elección | Notas |
|---|---|---|
| Framework | **Next.js 15** (App Router) + React 19 | Server Components por defecto; `"use client"` solo donde hace falta interacción |
| Lenguaje | TypeScript estricto | `tsc --noEmit` es parte de `npm run check` |
| Base de datos | **PostgreSQL** en Supabase, vía **Prisma 6** | Se usa `prisma db push`, no migraciones versionadas |
| Auth | **NextAuth v5** (beta) con estrategia JWT + PrismaAdapter | Credenciales (bcrypt) y Google OAuth |
| Almacenamiento | **AWS S3** + **CloudFront** | CloudFront solo para entrega al comprador |
| Reconocimiento | **AWS Rekognition** | `DetectText` para dorsales, `IndexFaces`/`SearchFacesByImage` para caras |
| Pagos | **Mercado Pago** marketplace | Cada fotógrafo conecta su cuenta por OAuth; la plataforma retiene 10% |
| Email | **Resend** | Entrega de compra, notificación de venta, invitaciones |
| Imágenes | **sharp** | Watermark, previews, derivados |
| API interna | **tRPC 11** | Uso mínimo — la mayor parte son Route Handlers y Server Actions |
| Editor (admin) | **Konva** / react-konva | Herramienta interna de composición sobre canvas |

Deploy en **VPS con PM2** (no serverless). Esto importa: hay estado en memoria
que sobrevive entre requests, como el caché de colecciones de Rekognition y el
bus de ventas en tiempo real.

---

## 2. Modelo de dominio

```
User (PHOTOGRAPHER | ADMIN)
 ├── Event  (dueño = host)
 │    ├── Photo          ownerId = dueño · uploadedById = quien subió
 │    │    └── FaceRecord      (1 por cara indexada)
 │    ├── EventCollaborator    (invitación + parámetros de comisión)
 │    ├── Discount             (CODE | BUNDLE | QTYPCT)
 │    └── Sale
 │         ├── SaleItem        (photoId nullable → SetNull)
 │         ├── SaleCommission  (devengo por colaborador)
 │         └── DownloadLog
 ├── RecognitionUsage     (consumo mensual, para cuotas)
 └── CustomDomain         (dominio propio del storefront)
```

Tres decisiones que definen todo lo demás:

**El comprador no tiene cuenta.** `Sale.buyerEmail` es el identificador. El
acceso a las fotos compradas es un `downloadToken` con vencimiento, no una
sesión.

**El dueño del evento es el centro económico.** Aunque suba un colaborador,
`Photo.ownerId` apunta al dueño: él paga el storage y él cobra la venta.
`uploadedById` registra quién subió, solo para repartir comisiones.

**Las fotos se borran en dos tiempos.** `deletedAt` las saca del storefront de
inmediato, pero siguen disponibles para quien ya las compró. Un cron las elimina
de S3 recién pasado `PHOTO_RETENTION_DAYS`.

---

## 3. Mapa de rutas

**Público**
- `/` — landing
- `/[slug]` — storefront del fotógrafo
- `/[slug]/[eventSlug]` — galería del evento, búsqueda por dorsal y por selfie
- `/[slug]/p/[portfolio]` — portfolio del fotógrafo (plantillas en `src/app/_portfolio`);
  el borrador lo ve sólo el dueño. Por eso un evento no puede llamarse `p`
- `/vista-portfolio/[plantilla]` — una plantilla armada con fotos propias, para
  el asistente (iframe)
- `/vista-tienda/[plantilla]` — la página del fotógrafo que mira, dibujada con
  esa plantilla; es la previa del diálogo de plantillas en `/dashboard/pagina`
  (iframe), sólo con sesión. Es la misma página que `/[slug]`
  (`src/app/[slug]/_tienda.tsx`) con la plantilla por parámetro
- `/descarga/[token]` — descarga post-compra
- `/pago/{exito,error,pendiente,procesando}` — retorno de Mercado Pago
- `/invitacion/[token]` — aceptar invitación de colaborador
- `/eventos` — buscador de eventos para el atleta
- `/blog`, `/blog/[slug]` — posts en MDX desde `content/blog/` (ver su README),
  estáticos; `[slug]` es una sección (`fotografos`, `atletas`, `ayuda`) o un post
- `/sitemap.xml`, `/robots.txt`, `/llms.txt`, `/llms-full.txt` — para buscadores
  y agentes; los slugs que no puede tener un fotógrafo están en
  `src/lib/slugs-reservados.ts`

**Fotógrafo** (`/dashboard/*`)
`events`, `events/new`, `events/[id]`, `ventas`, `tienda`, `cobros`, `perfil`,
`ayuda`, `portfolio` (lista, `nuevo`, `[id]`, `[id]/editor`). Portfolio lo
usan sólo quienes habilita `src/lib/portfolio-acceso.ts` (hoy, admins): es el
único interruptor, lo leen el riel, las pantallas y las acciones.

**Admin** (`/admin/*`)
`users`, `sales`, `metricas`, `watermark`, `editor`, `settings`

**Middleware** (`src/middleware.ts`) hace dos cosas: resuelve dominios propios
(`anafoto.com.ar` → rewrite a `/ana-liotta`) y protege `/dashboard` y `/admin`
leyendo el JWT.

---

## 4. Los cinco flujos que importan

### 4.1 Subida de fotos

```
Cliente                     Servidor                        AWS
  │                            │                             │
  ├── POST /photos/presign ───►│ valida cuota + acceso       │
  │                            ├── crea Photo (fileSize null)│
  │◄────── URLs firmadas ──────┤                             │
  ├──────── PUT directo a S3 ──────────────────────────────► │
  ├── POST /photos/[id]/commit►│ HeadObject → fileSize       │
  │◄───────── ok ──────────────┤                             │
  │                            └─ en background:             │
  │                               generatePreview()          │
  │                                 ├ watermark  → S3 (webp) │
  │                                 ├ clean      → S3 (webp) │
  │                                 └ jpeg 2400px (memoria)  │
  │                               runOcr(bytes) ───────────► DetectText
  │                               runFaceIndex(bytes) ─────► IndexFaces
```

El archivo **nunca pasa por el servidor** en la subida: va directo del navegador
a S3 con URL firmada. El servidor solo verifica con `HeadObject` que llegó.

`generatePreview` produce tres derivados de un mismo buffer redimensionado a
2400px: la preview con marca de agua (pública), la preview limpia (dashboard del
fotógrafo) y un **JPEG en memoria** que se pasa a OCR e indexación. Ese último no
se guarda en S3 — existe solo para evitar que cada función vuelva a bajar el
original.

> **Por qué JPEG y no la preview WebP:** Rekognition solo acepta JPEG y PNG.

### 4.2 Compra

```
Carrito → POST /api/mp/checkout
            ├── valida fotos, calcula subtotal
            ├── aplica descuento (código, o el mejor automático)
            ├── platformFee = 10% · sellerNet = total − fee
            ├── crea Sale (PENDING)
            └── crea preferencia MP con marketplace_fee
                   ↓
             Mercado Pago
                   ↓
POST /api/mp/webhook  →  Sale = PAID
            ├── downloadToken (vence a los 30 días)
            ├── accrueCommissionsForSale()
            ├── email de entrega al comprador
            ├── notificación al vendedor
            └── publishSale() → toast en vivo en el dashboard
```

Mercado Pago repite las notificaciones, a veces semanas después y por tandas,
y manda `payment.created` y `payment.updated` casi juntos. Por eso el paso a
PAID se reclama en la base (`updateMany` con `status != PAID`): sólo el aviso
que cambia la fila dispara lo de abajo, y los repetidos no hacen nada.
`paidAt` es el `date_approved` del pago, no la hora del aviso. Una venta ya
cobrada sólo la mueve su propio pago: el aviso de una tarjeta rechazada antes
de la que pasó no la baja a FAILED. Las ventas anteriores a este cambio se
corrigen con `scripts/corregir-fecha-pago.mjs`.

**Modo de prueba** (`testModeEnabled`, solo admins) saltea Mercado Pago: crea la
venta ya pagada y dispara el mismo flujo posterior. El checkout **revalida el rol
en vivo** antes de aplicar el bypass, así una degradación de permisos lo desactiva
aunque la columna quede en `true`.

### 4.3 Descarga

`/descarga/[token]` valida el token y su vencimiento. Cada foto se sirve con URL
firmada de corta duración, o todas juntas en un ZIP armado al vuelo con
`archiver`. Cada descarga queda en `DownloadLog`.

### 4.4 Búsqueda por selfie

Cada evento tiene su propia colección de Rekognition
(`cuervito-event-{eventId}`). El comprador sube una selfie, se hace
`SearchFacesByImage` contra esa colección y se devuelven las fotos cuyos
`FaceRecord` coinciden. **Una búsqueda cuesta 1 llamada**, sin importar si la
colección tiene 50 o 50.000 caras.

### 4.5 Colaboradores

```
Host invita (email + scope + %)
   └── EventCollaborator PENDING + inviteToken → email
       (y el link queda en la solapa Equipo, por si el mail no llega)
          ↓
   /invitacion/[token]
     ├── sin sesión        → login/signup precargados, con vuelta acá
     ├── otro email        → «cambiar de cuenta»: cierra sesión y vuelve al login con el mail puesto
     └── acepta            → ACCEPTED + userId → /dashboard/evento/[id]
          ↓
   En el panel: el evento le aparece en la lista ("con <dueño>") y lo abre
   con la vista de colaborador: sube fotos (uploadedById = él), ve y borra
   SÓLO las suyas, ve cuántas vendió y cuánto le corresponde. No ve el precio
   ni las ventas de los demás, ni puede publicar, invitar, descontar o borrar.
          ↓
   Al pagarse una venta: accrueCommissionsForSale()
     · ALL → % sobre todo el neto
     · OWN → % sobre la parte del neto de las fotos que él subió,
             prorrateada por precio de cada ítem
          ↓
   El dueño ve en Equipo cuántas subió y vendió cada uno y cuánto le debe.
```

> **Es contabilidad, no un split de pago.** Mercado Pago acredita la venta
> completa al dueño; la comisión queda anotada como deuda entre fotógrafos. Un
> split real necesita múltiples receptores en una preferencia, que MP no soporta.
> La UI lo dice explícitamente, y por eso al colaborador NO se le pide Mercado
> Pago para aceptar.

`SaleCommission` congela `scope`, `pct` y monto al momento del pago: cambiar los
parámetros del colaborador después no reescribe la historia. Hay una guardia que
descarta el registro si la suma de comisiones supera el neto.

Quién puede qué sobre un evento vive en UN módulo, `src/server/acceso-evento.ts`:
`accesoEvento` responde dueño, colaborador o admin; `puedeSubirAlEvento` deja
afuera al admin (sus fotos quedarían a su nombre); `filtroFotosPropias` es el
`where` que limita al colaborador a lo que subió. Las pantallas y las rutas
preguntan ahí y no comparan `ownerId` por su cuenta: la pantalla del evento se
reescribió una vez con "¿dueño o admin?" y el colaborador quedó en un 404.

---

## 5. Infraestructura

### Layout de S3

```
cuervito/
  _platform/watermark.png
  users/{userId}/
    avatar.jpg
    watermark.png
    storefront-logo-{versión}.{ext}  ← clave nueva en cada subida (ver abajo)
    events/{eventId}/
      cover.jpg
      original/{photoId}.jpg        ← lo que compra el comprador
      preview/{photoId}.webp        ← con marca de agua, público
      preview-clean/{photoId}.webp  ← sin marca, dashboard del dueño
    portfolio/{photoId}-{token}.webp ← sin marca, 1600px, sólo fotos en un portfolio
    editor/{projectId}/...
```

### CloudFront: qué pasa y qué no

Esto es la fuente de confusión más común del proyecto:

| Tráfico | Ruta | ¿CloudFront? |
|---|---|---|
| Comprador viendo/descargando | `resolveMediaUrl()` → `getCFUrl()` | **Sí** |
| Watermark bajando el original | `getS3ObjectBytes()` | **No** — SDK contra la API de S3 |
| Rekognition | `getS3ObjectBytes()` | **No** |

CloudFront intercepta requests HTTP al dominio del CDN. El pipeline del servidor
usa el SDK de AWS y entra por otra puerta, así que **no se beneficia del CDN ni
de su free tier**.

### Cuotas

`RecognitionUsage` acumula por usuario y mes en tres contadores con **unidades
distintas**:

| Acción | Contador | Suma |
|---|---|---|
| Subir 1 foto (OCR) | `ocrCalls` | 1 |
| Subir 1 foto (caras) | `indexedFaces` | **N = caras detectadas** (tope 10) |
| Búsqueda por selfie | `searchedFaces` | 1 |

`getQuotaUsage` los suma como si fueran comparables. Es una simplificación
conocida: quien sube fotos grupales quema cuota mucho más rápido con el mismo
volumen de fotos. Pendiente separarlo en tres límites.

### Procesamiento de fotos

Lo que convierte una foto subida en una foto vendible —marca de agua,
miniatura, dorsal, caras— **no corre en el request del commit**. Corre en una
cola (`src/server/cola-fotos.ts`) que arranca desde `src/instrumentation.ts` y
saca el trabajo pendiente de la tabla `Photo`.

El estado del trabajo son columnas de la propia fila: `previewKey` nulo es "sin
marca de agua", `processLeaseUntil` es quién la tiene tomada, `processAttempts`
cuántas veces se intentó y `processError` por qué falló. No hay tabla de
trabajos porque no hace falta: la fila ya dice todo eso.

El commit sólo confirma que el archivo llegó y llama a `despertar()`. Si ese
aviso se pierde, no pasa nada: la foto ya quedó anotada como pendiente y la
levanta la próxima pasada. Ésa es la diferencia con lo de antes, que era un
`void (async …)` en memoria y moría con el proceso.

Ritmo real: ~5 s por foto, 3 en paralelo (semáforo de sharp) ≈ **30 fotos por
minuto**.

**Reintentos.** Una foto que falla se reintenta cuatro veces a cinco minutos y
después cada vez más espaciado (1, 2, 4, 8, 16 h, y después una vez por día)
durante unos 7 días; a los 15 intentos queda quieta y hay que destrabarla con
`reintentar-venenosas`. Antes se rendía a la cuarta, y la falla de S3 del 16 al
20/9 dejó fotos sin reconocer durante días. Dos cosas acompañan a eso:

- **El freno.** Si Rekognition falla diez veces seguidas (credenciales,
  permisos, AWS), la cola deja de tomar reconocimientos media hora, para que
  los reintentos no se coman el tope de gasto del fotógrafo
  (`RECOGNITION_HARD_CAP_MONTHLY`). Queda anotado en `Setting`
  `procesador:freno-reconocimiento`, y un reinicio lo borra.
- **Los reinicios.** Next sale apenas cierra el servidor HTTP, sin esperar a la
  cola, así que casi todo deploy corta lo que estaba a medias. Al arrancar, la
  cola deshace los reclamos de reconocimiento que quedaron sin resultado (si no,
  la foto quedaba "reconocida" sin caras para siempre) y le cuenta el intento a
  la foto, para que una que tumba el proceso no lo tumbe en loop. Además, el
  reclamo de una columna de reconocimiento lleva el lease de la unidad en el
  `where`: una unidad que el tope ya dio por perdida no puede reclamar nada.

Todo esto lo informa `get_health` del MCP de operaciones (`mcp/`), en
`photo_processing` y `recognition`.

### La marca de agua

Es configurable desde `/admin/watermark` y vive en `Setting` como JSON
(`watermark:config`, forma en `src/server/marca-agua-config.ts`). Son dos cosas
separadas (`src/server/marca-agua.ts`):

- **La unidad**: la imagen —el PNG subido por el admin (`Setting "watermark"`,
  clave de S3) o el logo de encontrate de `public/marca/`— más un texto debajo,
  renderizado con satori y las fuentes del repo. Se cachea por (imagen, texto,
  ancho) en `globalThis`.
- **El patrón**: cómo se reparte. Es un SVG del tamaño de la foto con un
  `<pattern>` (mosaico con filas corridas, diagonal con la trama rotada) o una
  sola `<image>` (centro, esquina). Escala, opacidad, rotación, separación y
  margen son atributos del SVG, no bucles de composites.

Un fotógrafo con PNG propio (`User.watermarkKey`) lleva el suyo solo, con el
patrón de la plataforma pero sin el texto. La config se lee con un TTL de 15 s
en memoria y no con `unstable_cache`: la pide el procesador fuera de cualquier
request, donde `unstable_cache` no tiene dónde guardar.

**La filigrana** (opcional, apagada de fábrica) es una tercera capa: una línea
de texto fina a baja opacidad, repetida en filas con la trama rotada por toda
la foto, DEBAJO de la marca. Dice «evento · fotógrafo · encontrate.app» foto
por foto (o un texto fijo), y con marca propia va sin el «encontrate.app».
La línea la arma el VPS con satori (`armarFiligrana`), recortada al cuadro de
las letras; la capa (`capaFiligrana` en `marca-agua-capa.ts`) la comparten el
VPS y la Lambda, que la recibe armada en `PedidoDerivados.filigrana`. La
miniatura NO la lleva: se estampa la marca sola otra vez sobre la grande y se
achica. Una Lambda anterior ignora el campo y contesta sin `filigrana: true`;
el VPS lo avisa en el log hasta que se vuelva a desplegar.

Cambiarla vale desde la próxima foto. Lo ya procesado se regenera desde la
misma pantalla (`/api/admin/watermark/regenerate`, por cursor, de a 20) y al
terminar se invalida CloudFront con `/*`: las claves de las vistas previas no
cambian y el CDN las guarda un día.

### Historias

Abiertas a toda cuenta activa desde el 14/9/2026: `puedeUsarHistorias` lee la
bandera `historias_abierta` con `true` por defecto, así que sin fila en
`Setting` está abierto; apagarla en `/admin/settings` es la llave de
emergencia. La pieza lleva el logo de encontrate arriba del título (los dos
PNG de `public/marca/` como data URI, satori no sale a la red).

El encuadre se arrastra en el estudio. La regla del recorte es una sola y es
la de CSS: `object-fit: cover` + `object-position` con un punto `{x, y}` en
fracciones de la foto. El navegador la aplica a la foto sola mientras se
arrastra; el servidor la aplica en `recortar()` al soltar. `cajaFoto()` en
`formatos.ts` dice dónde va la foto en cada plantilla, y la usan los dos lados.
Sin foco, sharp elige con `strategy.attention` y devuelve dónde quedó en el
header `x-foco`, para que el arrastre arranque de ahí.

### Cron

La limpieza diaria corre **sola en el proceso** (`server/limpieza.ts`, arranca
desde `instrumentation.ts`): mira cada hora y corre si pasaron más de 24 desde
la última. El VPS no tiene cron, así que mientras dependió de un crontab no
corrió nunca. `POST /api/cron/cleanup` (con `Authorization: Bearer
$CRON_SECRET`) queda como empujón a mano y hace además el paso 1:
1. Adopta o borra las subidas que se firmaron y nunca llegaron, preguntándole a
   S3 con HEAD antes de decidir. Va **primero**: estaba después del paso 2, que
   corta con 502 si S3 falla, así que un mal día de S3 salteaba esta limpieza
   entera.
2. Borra de S3 y de la DB las fotos con `deletedAt` anterior a
   `PHOTO_RETENTION_DAYS`, en lotes de 500 y hasta 4 lotes por corrida.
3. Limpia los `downloadToken` vencidos — la `Sale` queda para la contabilidad.
4. Deja `cron:cleanup:ultimaCorrida` en `Setting`, que es la única forma de
   saber desde afuera si corrió, y lo que decide si hoy ya se hizo.

`POST /api/cron/procesador` (mismo secreto), cada 5 minutos: **es un respaldo,
no el mecanismo**. La cola trabaja sola mientras el proceso viva; esto la
despierta por si el bucle murió por algo que no previmos. Con `GET` devuelve el
estado (pendientes, en vuelo, enfriándose, venenosas). Acepta además
`barrer-huerfanas`, `reintentar-venenosas` y `reconocer-evento`.

```
*/5 * * * * curl -fsS -X POST -H 'Authorization: Bearer <CRON_SECRET>' \
  https://encontrate.app/api/cron/procesador >> /var/log/cuervito-procesador.log 2>&1
```

`POST /api/cron/pagos` (mismo secreto): el **vigía de pagos**
(`src/server/vigia-pagos.ts`). Como los otros dos, corre solo desde
`instrumentation.ts`, cada seis horas; el endpoint es la mirilla (`GET`: cada
credencial de Mercado Pago, cuándo vence) y el empujón. Mercado Pago vence la
credencial de cada fotógrafo a los 180 días de la conexión, y el refresh token
es de un solo uso: `mp-token.ts` renueva las que vencen en menos de 15 días con
un `updateMany` condicionado al refresh token viejo, para que dos pedidos a la
vez no lo gasten dos veces. El checkout pide la credencial por ahí y no de la
fila, y ante un 401 renueva a la fuerza y reintenta una vez. Si la renovación
falla y la credencial ya venció, el fotógrafo tiene que volver a autorizar desde
Métodos de pago, que lo dice con una pill «Vencida».

### Alertas

`src/server/alertas.ts` manda un mail a `ALERTAS_EMAIL` cuando algo necesita
que una persona haga algo hoy: una compra que no pudo iniciar el pago (con el
error de Mercado Pago y cuántas fallaron en 24 h), una credencial que no se pudo
renovar o ya venció, un pago que el webhook no pudo leer con ninguna
credencial. La misma clave no vuelve a sonar hasta que pase su ventana (una
hora; un día para las credenciales): la marca vive en `Setting`
(`alerta:<clave>:ultima`) y se escribe antes de mandar. Sin `ALERTAS_EMAIL`
queda sólo el log, que es como en noviembre de 2026 venció la credencial de un
fotógrafo y sus compras fallaron durante días sin que nadie lo supiera. `POST /api/cron/pagos?accion=prueba` manda un aviso de prueba.

El espacio también avisa: cuando una subida deja la cuenta del dueño del evento
por encima del 90 % de `storageQuotaBytes` (clave `espacio-poco:<id>`, una vez
por semana) y cuando una subida rebota por la cuota (`espacio-lleno:<id>`, cada
seis horas). Ampliarla es a mano, desde la tarjeta de cuotas en la ficha del
usuario. El fotógrafo ve lo mismo abajo del riel (`uso-cuenta.tsx`): espacio y
reconocimientos del mes contra sus cuotas, con la cuenta de cuántas fotos más
entran. Los reconocimientos se miden en llamadas facturables del mes UTC, igual
que el cortacircuitos de `quotas.ts`.

---

## 6. Sistema de diseño

CSS plano con **custom properties**, sin framework de utilidades. Un archivo
por superficie, todos importados desde el layout de su ruta.

### Temas

`<html data-theme="light|dark">`. Un script inline en el layout raíz lo resuelve
**antes del primer pintado** para evitar el flash:

```
localStorage.cuervito-theme  →  hora local (7–19 = claro)  →  oscuro
```

Todo el color sale de tokens (`--bg-base`, `--text-primary`, `--border-accent`,
`--btn-primary-bg`, …), así que el tema claro es una re-declaración de esos
tokens bajo `:root[data-theme="light"]`.

| Superficie | Tema |
|---|---|
| Landing, dashboard, admin | Sigue el toggle |
| `/descarga`, `/pago` | Sigue el toggle |
| Storefront `/[slug]` | **Siempre oscuro** — es la página de marca del fotógrafo |
| Visor de la tienda (`visor-foto.tsx`) | Siempre oscuro (va sobre fotos) |

El storefront se fija cambiando el **atributo**, no con CSS
(`src/app/_components/storefront-theme.tsx`): script para la carga inicial y
componente cliente para las navegaciones SPA, restaurando la preferencia al
salir.

### Componentes transversales

| Componente | Qué resuelve |
|---|---|
| `<TooltipProvider />` | Un listener global: cualquier elemento con `data-tip="..."` obtiene tooltip. Evita envolver cientos de botones. |
| `<Select />` | Dropdown canónico (`.cs-*`). Reemplaza los `<select>` nativos |
| `<DateInput />` | Calendario propio; hoy marcado pero no seleccionado |
| `<Tooltip />` | Versión envolvente, para casos con contenido JSX |

### El visor de la tienda

`src/app/[slug]/[eventSlug]/visor-foto.tsx` + `src/styles/visor-foto.css`: UNO para
las tres plantillas. Feed y cobertura lo montan por `public-lightbox.tsx`, que le
conecta el carrito; encontrate lo monta directo. Tres bandas: arriba el evento y
cerrar; en el medio el escenario, que mide lo mismo para todas las fotos del
dispositivo y donde la foto entra con `object-fit: contain`; abajo el dorsal, el
zoom y la compra. Nada se dibuja sobre la foto, así el zoom no pisa un botón.
Siempre muestra la vista previa de 2400 (`fullUrl`); la miniatura de la grilla
sólo tapa el hueco mientras carga. Zoom: rueda, doble clic y una lupa 2× que
sigue al mouse; pellizco y doble toque sin mouse; `+`, `-` y `0` por teclado.
Deslizar sin zoom pasa de foto; con zoom, mueve la foto. El clic derecho sobre
la foto no abre el menú.

**El barrido** (un interruptor en Mi página, `User.storefrontSweep`, para todos
los eventos, y otro en Precio de cada evento, `Event.sweep`, que manda sobre
aquél; el del evento muestra lo que rige y al tocarlo queda escrito; los nombres
viven en `src/lib/barrido.ts`): la foto borrosa y una banda diagonal nítida que
va y vuelve, hecha con una máscara CSS animada sobre una segunda copia de la
imagen. Se ve entera, pero nunca entera a la vez. Prendido vale para la grilla
también: cada foto va borrosa y la misma banda la recorre, más despacio y
fuera de fase por índice, con la copia nítida en una capa propia para que
sesenta bandas no repinten sesenta desenfoques. La tienda entiende además un grado
intermedio, «visor», sólo la foto grande, que hoy ningún interruptor escribe.
El velo de captura (Ctrl) desenfoca también la copia nítida y la lupa.

---

## 7. Trampas conocidas

Cosas que ya causaron bugs y conviene tener presentes.

**Lo que se difiere con `void (async …)` muere con el proceso.** Y `pm2
restart` es la operación normal, no una falla rara: su `kill_timeout` por
defecto son 1,6 s, y una marca de agua tarda 5. Así se perdieron 160 fotos —
cobrables e invisibles en un evento publicado— la noche de tres deploys
seguidos. Por eso el trabajo diferido vive en la tabla `Photo` y no en promesas
sueltas, y por eso `ecosystem.config.cjs` sube el `kill_timeout` a 30 s.

**`Promise.race` no cancela a la perdedora.** El tope de cuatro minutos por
foto dejaba de ESPERAR el trabajo, pero el trabajo seguía: con su original de
16 MB en memoria y su permiso del semáforo tomado, hasta que terminaba solo.
Con cuatro fotos en vuelo eso se acumula, el servidor se queda sin memoria,
todo tarda más, y más fotos pasan el tope. Se realimenta y no se recupera
hasta que alguien reinicia. El 19/9 dejó dos álbumes de un fotógrafo con 42 de
472 fotos visibles, a 0,5 fotos por minuto contra las 13 a 20 de siempre. Hoy
el tope aborta de verdad: corta la descarga de S3 y no arranca lo que falta.
Lo que ya está adentro de sharp no se puede interrumpir, y eso sigue siendo
cierto.

**libvips abre un hilo por núcleo POR OPERACIÓN.** `sharp.concurrency()` da el
número de núcleos por defecto: en una máquina de 16, con tres fotos a la vez,
son 48 hilos peleándose por un VPS que además sirve el sitio. Medido, no
cambia nada el tiempo por foto (494 ms con un hilo, 548 ms con dieciséis:
repartir un resize y tres encodes en más hilos sólo agrega coordinación). Se
fija en 1 en `watermark.ts`, y el paralelismo que importa —entre fotos— lo
gobierna el semáforo.

**Rasterizar un SVG del tamaño de la foto cuesta por foto.** La marca de agua
se arma como un `<pattern>` de SVG y se rasteriza a los píxeles de la foto.
Hacerlo en cada foto eran 800 ms y 25 MB de pico que se repetían 472 veces
para dar exactamente el mismo resultado, porque las fotos de un evento miden
todas lo mismo. Se rasteriza una vez por tamaño y se guarda en crudo en
`globalThis` (dos entradas: apaisado y vertical).

**Un semáforo limita a los que TRABAJAN, no a los que ESPERAN.** `Promise.all`
sobre una tanda de veinte fotos arranca veinte descargas de S3 y retiene
veinte originales de 16 MB mientras hacen cola por un permiso. Son 320 MB para
un trabajo que igual va a salir de a dos. Las tandas van en serie.

**`info.cropOffsetLeft` de sharp es negativo.** Con `position: strategy.attention`,
`toBuffer({ resolveWithObject: true })` devuelve cuánto se CORRIÓ la imagen
escalada, no dónde empieza el recorte: `-740` significa que el recorte empieza
en 740. Leído sin el signo, el encuadre automático de las historias decía
"borde izquierdo" para una foto centrada, y el arrastre arrancaba con un salto.

**`unstable_cache` fuera de un request lanza.** Vale para todo lo que pida el
procesador de fotos o el remitente de correos, que arrancan desde
`instrumentation.ts` antes de que exista ningún request. La config de la marca
de agua se cachea a mano en `globalThis` por eso. `leerBandera` (que sí usa
`unstable_cache`) sólo se llama desde páginas y rutas.

**`instrumentation.ts` se compila en otra capa de webpack que los route
handlers.** Un módulo importado desde los dos lados se evalúa DOS veces, así que
cualquier estado que tenga que ser uno por proceso va en `globalThis`: ver
`db.ts` (el cliente de Prisma), `sales-bus.ts` (los suscriptores), `watermark.ts`
(el semáforo de sharp) y `cola-fotos.ts`. Un `let` de módulo son dos contadores,
dos semáforos y dos pools de conexiones.

**El `if` de `instrumentation.ts` tiene que ser un bloque, no un `return`
temprano.** Existe `middleware.ts`, así que Next compila ese archivo también
para Edge, donde sharp no puede ni importarse. webpack elimina el import
dinámico sólo si está dentro de un `if` con condición resoluble en compilación;
con un `return` temprano deja el import vivo y el build se cae con "Module not
found: child_process".

**Los clientes de AWS no tienen timeout por defecto.** El default del SDK es 0 =
sin límite. Una descarga colgada retiene un permiso del semáforo de sharp para
siempre, y tres de ésas detienen el procesamiento sin un solo error en el log.
`socketTimeout` es el que importa: `requestTimeout` sólo cubre hasta los
encabezados.

**El middleware corre en Edge y no puede usar Prisma.** Por eso la resolución de
dominios propios pasa por `/api/interno/domain-map`, un route handler en Node
que el middleware consulta con caché de 60s.

**Las hojas de estilo se pisan entre rutas.** En una navegación SPA, Next mantiene
cargados los bundles de CSS de las páginas visitadas. Dos archivos que declaren la
misma clase global colisionan, y gana el que quedó último — lo que depende del
camino de navegación, así que el bug es *intermitente*. Ya pasó dos veces:
`.section` duplicada entre landing y dashboard, y un pin de tema con selector
`:root` dentro de `public-event.css`. **Regla: todo selector en una hoja
específica de ruta debe estar scopeado a un ancestro de esa ruta.**

**React pisa las clases agregadas con `classList`.** `RevealOnScroll` marcaba con
`.in`, pero los elementos cuyo `className` maneja React perdían la marca en el
siguiente render y volvían a `opacity: 0`. Se resolvió usando el atributo
`data-revealed`, que React no toca.

**Rekognition no acepta WebP.** Las previews se guardan en WebP, así que el
pipeline genera un JPEG aparte.

**`User.image` es una key de S3, no una URL.** Hay que pasarla por
`resolveAvatarUrl()` antes de ponerla en un `<img>`.

**Un archivo que se reemplaza no puede vivir en una clave fija.** Lo que se
sirve por CloudFront lleva un día de caché (`CACHE_MOSTRAR`), y esa caché la
tiene también el navegador. El logo de la tienda se pisaba siempre en
`storefront-logo`: la invalidación del CDN salía, pero el navegador del
fotógrafo seguía mostrando el anterior, y "subí otro logo y no cambió" fue un
bug real. Ahora cada subida estrena clave (`storefront-logo-{versión}.{ext}`),
la base apunta a la nueva y recién después se borra la vieja. Vale para
cualquier archivo que el usuario pueda volver a subir.

**Overlays sobre fotos:** el fondo tiene que ser vidrio oscuro en ambos temas y el
texto blanco fijo. Usar `var(--text-primary)` los vuelve negro sobre negro en modo
claro.

---

## 8. Datos de producción

Medidos sobre 30 días (referencia para dimensionar):

| Métrica | Valor |
|---|---|
| Fotos subidas / mes | 4.580 |
| Peso promedio del original | 15,2 MB (mediana 15,3 — distribución cerrada) |
| Storage acumulado | 172 GB |
| Caras indexadas | 28.911 |
| Ventas pagadas / mes | 132 |
| Fotos vendidas / mes | 437 |
| GMV / mes | AR$ 1.014.000 |
| Comisión de plataforma | AR$ 101.400 |

Costos AWS aproximados: Rekognition ~US$9/mes, storage ~US$4/mes creciendo
US$1,55 cada mes. El face storage es despreciable (US$0,29/mes).

Números de subida y procesamiento, medidos en septiembre de 2026 y necesarios
para dimensionar cualquier cambio en ese camino:

| Métrica | Valor |
|---|---|
| Marca de agua | ~5 s por foto, 3 en paralelo ≈ **30 fotos/min** |
| Subida real de la fotógrafa principal | ~16 fotos/min (3,9 MB/s, fotos de 14,9 MB) |
| Filas `Photo` | ~16.000 |
| Evento más grande | 2.162 fotos |

El servidor procesa casi el doble de rápido de lo que entra, así que la cola no
se acumula con un fotógrafo. Con dos subiendo a la vez, sí.

---

## 9. Deploy

```bash
git pull
npx prisma db push     # ANTES del build, siempre. Ver abajo.
npm run build
pm2 restart cuervito
```

**`db push` va antes del build y no es opcional.** Se salteó una vez, en el
deploy del 7 de septiembre de 2026, y el resultado fue que toda tienda pública
devolvió 500 hasta que se corrió: `[slug]/[eventSlug]/page.tsx` leía una columna
que no existía. Y no falla ruidosamente al arrancar, falla en cada request, que
es peor.

La asimetría explica el orden: un cambio aditivo de esquema es compatible hacia
atrás —el código viejo ignora la columna nueva— pero el código nuevo **no** es
compatible con el esquema viejo. Primero la base, después el deploy: así la
ventana entre los dos pasos es segura en lugar de ser una caída.

`prisma db push` sincroniza la base y regenera el cliente. El `npm run build`
corre `prisma generate` por su cuenta, así que un cliente desactualizado ya no
rompe la compilación — pero eso hace que saltearse el `db push` sea todavía más
fácil: **compila igual**.

### Primera vez con `ecosystem.config.cjs`

```bash
pm2 delete cuervito && pm2 start ecosystem.config.cjs && pm2 save
```

Los deploys siguientes son el `pm2 restart cuervito` de arriba.

### Qué mirar en los primeros minutos

```bash
pm2 logs cuervito --nostream --lines 200 | grep '\[cola\]'
```

- Tiene que aparecer **una sola** línea `[cola] arranca` con **un solo** id. Si
  hay dos ids, el estado no quedó en `globalThis`: son dos bucles compitiendo,
  dos semáforos de sharp y dos pools de Prisma. Parar con `PROCESADOR_ACTIVO=false`
  y arreglarlo antes de seguir.
- Después, `[cola] leases huérfanos liberados=N`. Es lo que hace que un restart
  a mitad de una tanda cueste segundos en vez de los diez minutos del lease.

La cola se reconstruye sola desde `Photo`, así que después de un restart no hay
que disparar nada. Esto lo confirma:

```sql
SELECT count(*) FROM "Photo"
WHERE "fileSize" IS NOT NULL AND "deletedAt" IS NULL AND "previewKey" IS NULL
  AND "createdAt" < now() - interval '30 minutes';
```

Tiene que ser 0. Si no baja, el estado de la cola se ve con:

```bash
curl -s -H "Authorization: Bearer $CRON_SECRET" https://encontrate.app/api/cron/procesador
```

### Si algo sale mal

`PROCESADOR_ACTIVO=false` en el `.env` y `pm2 restart` apaga la cola sin tocar
código. Las fotos quedan pendientes en la base —no se pierde nada— y se retoman
al volver a prenderla.

Cuando el build aborta por cualquier motivo, `.next/` queda con el bundle viejo
**incluido el CSS**. Es la causa habitual de "agregaste estilos pero no se ven".

**Variables de entorno:** ~36. Las críticas son `DATABASE_URL` (usar la URL del
pooler de Supabase, no la directa — es IPv6 y el VPS puede no alcanzarla),
`AUTH_SECRET`, las de AWS, `MP_CLIENT_ID`/`MP_CLIENT_SECRET`, `RESEND_API_KEY`,
`CRON_SECRET` y `ALERTAS_EMAIL` (a dónde avisar cuando los pagos fallan; sin
ella, nadie se entera). La lista completa está en `src/env.js`, validada con Zod
al arrancar.

---

## 10. Pendientes

- Distribución real del pago a colaboradores (hoy es contable)
- Separar la cuota en tres límites independientes
- Lifecycle a Glacier para originales de +90 días (~US$3/mes hoy, ~US$19 en un año)
- Generación masiva desde plantillas del editor
- `Event.discipline` sigue en el schema pero ya no se usa en la UI
