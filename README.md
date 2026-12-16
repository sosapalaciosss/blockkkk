# Grupo D Todo · sitios web

Este repositorio contiene **todo** el conjunto web de Grupo D Todo y se publica
en Netlify como un solo sitio que atiende tres dominios:

| Dominio                        | Carpeta                | Qué es                                              |
|--------------------------------|------------------------|-----------------------------------------------------|
| `grupodtodo.com`               | `sites/grupo/`         | Hub del grupo: reparte hacia las dos empresas       |
| `distribuidora.grupodtodo.com` | `sites/distribuidora/` | Distribuidora D Todo                                |
| `logistica.grupodtodo.com`     | `sites/transporte/`    | Transporte D Todo + plataforma de rastreo de envíos |

La API de rastreo (`/api/...` en `logistica.grupodtodo.com`) vive en
`netlify/functions/api.mjs` y guarda los viajes en **Netlify Blobs**, el
almacenamiento integrado de Netlify. No hace falta servidor ni base de datos
aparte.

## Publicar en Netlify (primera vez)

1. En Netlify: **Add new site → Import an existing project → GitHub** y elige
   este repositorio y la rama que quieras publicar. Netlify lee `netlify.toml`
   y configura solo la carpeta a publicar (`sites`) y las funciones. No hay que
   escribir ningún comando de build.
2. Espera el primer deploy. Verás el hub en la dirección `*.netlify.app` que
   te asigne Netlify. En esa misma dirección puedes revisar las otras dos
   páginas en `/distribuidora/` y `/transporte/`, y la API en `/.netlify/functions/api?accion=salud`.
3. **Dominios.** En *Domain management → Add a domain* agrega, al mismo sitio:
   - `grupodtodo.com` (márcalo como dominio principal)
   - `www.grupodtodo.com`
   - `distribuidora.grupodtodo.com`
   - `logistica.grupodtodo.com`
4. **DNS.** Lo más simple es usar Netlify DNS: al agregar `grupodtodo.com`,
   Netlify te ofrece gestionar el DNS y te da los nameservers para ponerlos
   donde compraste el dominio. Con eso los subdominios quedan configurados
   solos. Si prefieres dejar el DNS en tu registrador, crea estos registros:

   | Tipo  | Nombre          | Valor                          |
   |-------|-----------------|--------------------------------|
   | A     | `@`             | `75.2.60.5`                    |
   | CNAME | `www`           | `TU-SITIO.netlify.app`         |
   | CNAME | `distribuidora` | `TU-SITIO.netlify.app`         |
   | CNAME | `logistica`     | `TU-SITIO.netlify.app`         |

5. Netlify emite el certificado HTTPS para los cuatro dominios en unos
   minutos (*Domain management → HTTPS*). Listo: cada dominio sirve su carpeta.

A partir de ahí, **cada push a la rama conectada publica solo**.

### Variables de entorno

Las de la plataforma de rastreo se explican en la sección siguiente.

## La plataforma de rastreo

**Requisito:** el sitio tiene que publicarse desde GitHub (Netlify → *Link
repository*). Subir la carpeta a mano NO instala la función de la API, y sin
ella el rastreo no funciona.

### Configuración (una sola vez)

En Netlify → *Site configuration → Environment variables*:

| Variable            | Obligatoria | Para qué                                                            |
|---------------------|-------------|---------------------------------------------------------------------|
| `CLAVE_ADMIN`       | Sí          | Contraseña del panel de oficina. Mínimo 12 caracteres; mejor 16+.   |
| `SECRETO_SESION`    | No          | Firma de las sesiones (32+ caracteres). Si falta, se deriva de la clave. |
| `UMBRAL_ALERTA_MIN` | No          | Minutos sin cambios para marcar un envío como atascado. Por defecto 60. |

Después de agregarlas, vuelve a publicar (*Deploys → Trigger deploy*).
Comprobación: `https://logistica.grupodtodo.com/.netlify/functions/api?accion=salud`
debe responder `{"ok":true,"panel_configurado":true}`.

### Cómo se usa

1. **Oficina** entra a `logistica.grupodtodo.com/panel.html` con la contraseña y
   registra el envío (cliente, origen, destino, motorista). El panel da:
   - el **código** del envío (`DT-XXXX-XXXX`) y el enlace para el cliente;
   - el **enlace privado del motorista**, con botón para mandarlo por WhatsApp.
2. **Motorista** abre su enlace en el teléfono, marca *Inicio de carga*,
   *En ruta* y *Llegada al destino*, y comparte su ubicación mientras va en camino.
3. **Cliente** entra a `logistica.grupodtodo.com/cliente.html` (o al formulario
   de la portada) con su código y ve el estado, el historial y el mapa.

### Seguridad

- **Códigos aleatorios** de ~40 bits: no se pueden adivinar en orden. Tras 30
  búsquedas fallidas en 15 minutos, esa IP tiene que esperar.
- **Datos públicos mínimos**: el cliente ve estado, ruta, historial y solo el
  primer nombre del motorista. No ve el nombre del cliente ni el teléfono. La
  ubicación solo se muestra mientras el envío va en camino.
- **Enlace del motorista**: token aleatorio de 256 bits, guardado solo como
  hash. Sirve únicamente para su viaje, viaja en el fragmento de la URL (nunca
  llega a los registros del servidor) y vence al llegar a destino o cuando la
  oficina genera uno nuevo.
- **Panel**: contraseña comparada en tiempo constante, 5 intentos fallidos por
  IP cada 15 minutos, sesión firmada (HMAC) de 12 horas en cookie `HttpOnly`,
  `Secure` y `SameSite=Strict`, y comprobación de origen contra peticiones de
  otros sitios. Cambiar `CLAVE_ADMIN` cierra todas las sesiones.
- **Páginas**: política de seguridad de contenido estricta (solo scripts del
  propio sitio, Leaflet incluido en `vendor/`), todo dato se muestra como texto
  y nunca como HTML, y no se pueden incrustar en otros sitios.

Pruebas: `node pruebas/api.test.mjs` (51 casos, incluidos intentos de abuso).

## Cómo hacer cambios

- **Hub del grupo**: `sites/grupo/index.html`. Las direcciones de cada empresa
  están en el bloque `DESTINOS` al final del archivo.
- **Distribuidora**: `sites/distribuidora/index.html`, un solo archivo con todo
  (estilos, logotipo y cotizador).
- **Transporte**: `sites/transporte/index.html` es la página pública; las otras
  tres son la plataforma. `marca.css` es la hoja de estilos compartida.
- **Logotipos**: `sites/grupo/assets/` tiene los tres en vector (SVG). Los
  colores de marca son grupo `#EB9938`, Distribuidora `#F18711` y Transporte
  `#0056A1`.
- **Imágenes para compartir** (WhatsApp, redes): cada carpeta tiene su
  `og-image.png` de 1200×630.

## SEO

Cada empresa tiene su propio dominio, título, descripción, datos estructurados
(`schema.org`), `robots.txt`, `sitemap.xml` y `llms.txt`, para que en Google y
en los asistentes de IA aparezca **la página de la empresa**, no el hub:

- Distribuidora: "distribuidora mayorista", "huevos al por mayor", "harina de
  trigo por quintal", "proveedor para panaderías", etc.
- Transporte: "transporte de carga El Salvador", "empresa de logística",
  "fletes empresariales", "distribución de mercancía", etc.

Después de publicar, registra los tres dominios en **Google Search Console** y
envía cada `sitemap.xml`. Las vistas internas de la plataforma (`panel.html`,
`conductor.html`) llevan `noindex`.

## Fotos de la Distribuidora

Las fotos de `sites/distribuidora/index.html` y `sites/transporte/index.html` vienen de Unsplash (direcciones directas de images.unsplash.com) (licencia
libre para uso comercial, sin atribución obligatoria). Si una foto deja de
estar disponible, la página muestra el degradado naranja en su lugar. Para
cambiarlas por fotos propias, basta con reemplazar el `src` de cada `<img>`
en la página, o subir las fotos a `sites/distribuidora/` y apuntar ahí.
