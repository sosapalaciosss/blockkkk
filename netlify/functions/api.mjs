/**
 * API de rastreo de Transporte D Todo (función de Netlify).
 *
 * Se llama SIEMPRE por la ruta interna de Netlify, que las reglas de dominio
 * no reescriben:  /.netlify/functions/api?accion=<accion>&...
 *
 * Tres niveles de acceso:
 *   - Público (cualquier persona con el código del envío): solo lectura y solo
 *     lo mínimo (estado, ruta, historial y ubicación mientras va en camino).
 *     Los códigos son aleatorios (DT-XXXX-XXXX, ~40 bits): no se pueden adivinar
 *     en orden, y los intentos fallidos por IP están limitados.
 *   - Motorista: un enlace privado por viaje (token aleatorio de 256 bits que
 *     se guarda solo como hash). Sirve únicamente para ese viaje y deja de
 *     funcionar cuando el viaje llega a destino o el dueño lo regenera.
 *   - Dueño: contraseña en la variable de entorno CLAVE_ADMIN (mínimo 12
 *     caracteres). Sesión firmada con HMAC en una cookie HttpOnly, Secure y
 *     SameSite=Strict, con vencimiento de 12 horas. Intentos limitados por IP.
 *
 * Variables de entorno (Netlify → Site configuration → Environment variables):
 *   CLAVE_ADMIN        obligatoria para el panel del dueño (12+ caracteres)
 *   SECRETO_SESION     opcional (32+ caracteres); si falta se deriva de CLAVE_ADMIN.
 *                      Cambiar cualquiera de las dos cierra todas las sesiones.
 *   UMBRAL_ALERTA_MIN  opcional; minutos sin cambios para marcar un viaje como atascado (60)
 *
 * Acciones:
 *   GET  estados                         lista de estados en orden
 *   GET  salud                           comprobación (no revela datos)
 *   GET  rastreo&codigo=DT-...           consulta pública de un envío
 *   GET  conductor&codigo=...            datos del viaje para el motorista   (Bearer)
 *   POST conductor-estado&codigo=...     {estado, nota}                       (Bearer)
 *   POST conductor-ubicacion&codigo=...  {lat, lng, precision}                (Bearer)
 *   POST login                           {clave}
 *   POST logout
 *   GET  sesion
 *   GET  viajes                          panel del dueño                      (cookie)
 *   POST crear-viaje                     {cliente, origen, destino, conductor, telefono, nota}
 *   POST estado&codigo=...               {estado, nota}  el dueño corrige el estado
 *   POST enlace-conductor&codigo=...     genera un enlace nuevo e invalida el anterior
 *   POST eliminar&codigo=...
 *   GET  dispositivos                    motoristas con la app Traccar Client
 *   POST crear-dispositivo               {nombre}  devuelve el identificador UNA sola vez
 *   POST eliminar-dispositivo&ref=...
 *   POST asignar-dispositivo&codigo=...  {dispositivo: ref | ""}
 *
 * GPS en segundo plano (gratis): app Traccar Client (Android / iPhone).
 *   El motorista pone en la app la dirección /.netlify/functions/traccar y el
 *   identificador secreto que da el panel. La app envía la posición aunque el
 *   teléfono esté bloqueado. Ver recibirPosicion() más abajo.
 */
import { getStore } from '@netlify/blobs';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const ESTADOS = ['Pendiente', 'Inicio de carga', 'En ruta', 'Llegada al destino'];
const ESTADO_FINAL = ESTADOS[ESTADOS.length - 1];
const ESTADOS_CON_UBICACION = new Set(['Inicio de carga', 'En ruta']);
const SESION_HORAS = 12;
const COOKIE = 'dt_admin';
const ALFABETO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // sin 0/O, 1/I/L

// ---------------------------------------------------------------- almacén
const memoria = new Map();
function almacen() {
  // Memoria solo para pruebas locales, nunca en producción.
  if (process.env.DT_MEMORIA === '1') {
    return {
      async leer(k) { return memoria.has(k) ? JSON.parse(memoria.get(k)) : null; },
      async escribir(k, v) { memoria.set(k, JSON.stringify(v)); },
      async claves(p) { return [...memoria.keys()].filter(k => k.startsWith(p)); },
      async borrar(k) { memoria.delete(k); },
    };
  }
  const store = getStore({ name: 'rastreo', consistency: 'strong' });
  return {
    async leer(k) { return store.get(k, { type: 'json' }); },
    async escribir(k, v) { await store.setJSON(k, v); },
    async claves(p) { const { blobs } = await store.list({ prefix: p }); return blobs.map(b => b.key); },
    async borrar(k) { await store.delete(k); },
  };
}
export function _vaciarMemoria() { memoria.clear(); }

// ---------------------------------------------------------------- utilidades
const sha256 = (t) => createHash('sha256').update(String(t)).digest();
const sha256hex = (t) => sha256(t).toString('hex');
const ahora = () => new Date().toISOString();

const CABECERAS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
function json(cuerpo, estado = 200, extra = {}) {
  return new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CABECERAS, ...extra } });
}
const error = (mensaje, estado, extra) => json({ error: mensaje }, estado, extra);

function normalizarCodigo(c) {
  const t = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cuerpo = t.startsWith('DT') ? t.slice(2) : t;
  if (cuerpo.length !== 8 || [...cuerpo].some(ch => !ALFABETO.includes(ch))) return null;
  return `DT-${cuerpo.slice(0, 4)}-${cuerpo.slice(4)}`;
}
function nuevoCodigo() {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALFABETO[randomInt(ALFABETO.length)];
  return `DT-${s.slice(0, 4)}-${s.slice(4)}`;
}
const claveViaje = (codigo) => 'viaje/' + codigo;

function texto(v, max, obligatorio, campo) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new Error(`El campo "${campo}" debe ser texto`);
  // Quita caracteres de control y espacios repetidos.
  const t = v.replace(/[\x00-\x1f\x7f\u200b-\u200f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  if (obligatorio && !t) throw new Error(`Falta el campo "${campo}"`);
  if (t.length > max) throw new Error(`El campo "${campo}" admite como máximo ${max} caracteres`);
  return t;
}

function ipDe(req, context) {
  return (context && context.ip) || req.headers.get('x-nf-client-connection-ip') || 'desconocida';
}

/** Cuenta eventos por IP en una ventana. Devuelve true si se superó el máximo. */
async function excedido(db, tipo, ip, max, ventanaMin) {
  const k = `limite/${tipo}/${sha256hex(ip).slice(0, 32)}`;
  const r = await db.leer(k);
  return !!(r && Date.now() - r.desde < ventanaMin * 60000 && r.n >= max);
}
async function sumarIntento(db, tipo, ip, ventanaMin) {
  const k = `limite/${tipo}/${sha256hex(ip).slice(0, 32)}`;
  const r = await db.leer(k);
  const vigente = r && Date.now() - r.desde < ventanaMin * 60000;
  await db.escribir(k, vigente ? { n: r.n + 1, desde: r.desde } : { n: 1, desde: Date.now() });
}
async function limpiarIntentos(db, tipo, ip) {
  await db.borrar(`limite/${tipo}/${sha256hex(ip).slice(0, 32)}`);
}

// ---------------------------------------------------------------- sesión del dueño
function claveAdmin() {
  const c = process.env.CLAVE_ADMIN || '';
  return c.length >= 12 ? c : null;
}
function secretoSesion() {
  const s = process.env.SECRETO_SESION || '';
  if (s.length >= 32) return s;
  const c = claveAdmin();
  return c ? createHmac('sha256', c).update('grupo-d-todo/sesion/v1').digest('hex') : null;
}
const b64 = (buf) => Buffer.from(buf).toString('base64url');

function firmarSesion() {
  const datos = b64(JSON.stringify({ r: 'admin', exp: Date.now() + SESION_HORAS * 3600000, n: b64(randomBytes(9)) }));
  const firma = b64(createHmac('sha256', secretoSesion()).update(datos).digest());
  return `${datos}.${firma}`;
}
function sesionValida(req) {
  const secreto = secretoSesion();
  if (!secreto) return false;
  const cookie = (req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!cookie) return false;
  const [datos, firma] = cookie.slice(COOKIE.length + 1).split('.');
  if (!datos || !firma) return false;
  const esperada = createHmac('sha256', secreto).update(datos).digest();
  const recibida = Buffer.from(firma, 'base64url');
  if (recibida.length !== esperada.length || !timingSafeEqual(recibida, esperada)) return false;
  try {
    const p = JSON.parse(Buffer.from(datos, 'base64url').toString());
    return p.r === 'admin' && typeof p.exp === 'number' && p.exp > Date.now();
  } catch { return false; }
}
function cookieSesion(valor, segundos) {
  return `${COOKIE}=${valor}; Path=/.netlify/functions; HttpOnly; Secure; SameSite=Strict; Max-Age=${segundos}`;
}

/** Protección contra peticiones de otros sitios (CSRF) en acciones que cambian datos. */
function mismoOrigen(req) {
  const origen = req.headers.get('origin');
  if (!origen) return req.headers.get('sec-fetch-site') !== 'cross-site';
  try {
    const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || new URL(req.url).host;
    return new URL(origen).host === host;
  } catch { return false; }
}

// ---------------------------------------------------------------- conductor
function tokenConductor(req) {
  const a = req.headers.get('authorization') || '';
  return a.startsWith('Bearer ') ? a.slice(7).trim() : '';
}
function tokenValido(viaje, token) {
  if (!viaje || !viaje.token_conductor || !token || token.length > 100) return false;
  const a = sha256(token), b = Buffer.from(viaje.token_conductor, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
function nuevoToken() { return b64(randomBytes(32)); }

// ---------------------------------------------------------------- app Traccar Client
// Cada motorista con la app tiene un identificador secreto de ~119 bits. Se guarda
// solo su hash; la referencia pública (ref) es el inicio de ese hash.
const refDe = (id) => sha256hex(id).slice(0, 16);
const claveDispositivo = (ref) => 'dispositivo/' + ref;
function nuevoIdentificador() {
  let s = 'DT';
  for (let i = 0; i < 24; i++) s += ALFABETO[randomInt(ALFABETO.length)];
  return s;
}
async function dispositivoPorId(db, id) {
  if (typeof id !== 'string' || id.length < 10 || id.length > 64) return null;
  const d = await db.leer(claveDispositivo(refDe(id)));
  if (!d) return null;
  const a = sha256(id), b = Buffer.from(d.hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b) ? d : null;
}
const vistaDispositivo = (d) => ({ ref: d.ref, nombre: d.nombre, creado_en: d.creado_en, recibido_en: d.recibido_en || null, fecha: d.fecha || null });

function fechaPosicion(valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  const n = Number(valor);
  let t;
  if (Number.isFinite(n)) t = n < 2147483647 ? n * 1000 : n;           // segundos o milisegundos
  else t = Date.parse(String(valor).includes('T') ? valor : String(valor).replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? t : null;
}

/** Ubicación más reciente para un viaje: la del enlace web o la de la app, la que sea más nueva
 *  y recibida después de crear el viaje. */
function ubicacionDe(viaje, dev) {
  const opciones = [];
  if (typeof viaje.lat === 'number' && viaje.ubicacion_en) opciones.push({ lat: viaje.lat, lng: viaje.lng, fecha: viaje.ubicacion_en });
  // Se filtra por la hora en que el servidor la recibió: no depende del reloj del teléfono.
  if (dev && typeof dev.lat === 'number' && dev.recibido_en && dev.recibido_en >= viaje.creado_en) opciones.push({ lat: dev.lat, lng: dev.lng, fecha: dev.fecha });
  opciones.sort((a, b) => b.fecha.localeCompare(a.fecha));
  return opciones[0] || null;
}
async function dispositivoDeViaje(db, viaje) {
  return viaje && viaje.dispositivo ? db.leer(claveDispositivo(viaje.dispositivo)) : null;
}

/**
 * Receptor del protocolo OsmAnd que usa Traccar Client, con los mismos formatos
 * que el servidor oficial de Traccar:
 *   - JSON (content-type application/json): {device_id, location: {timestamp, coords: {latitude, longitude, accuracy}}}
 *   - Parámetros en la URL o en el cuerpo: id|deviceid, lat + lon (o location=lat,lon), timestamp, accuracy
 * Responde 200 si acepta, 404 (JSON) o 400 (parámetros) si el identificador no existe.
 */
export async function recibirPosicion(req, context) {
  const vacia = (estado) => new Response(null, { status: estado, headers: { 'cache-control': 'no-store' } });
  const metodo = req.method.toUpperCase();
  if (metodo !== 'GET' && metodo !== 'POST') return vacia(405);
  let db;
  try { db = almacen(); } catch { return vacia(503); }
  const ip = ipDe(req, context);
  if (await excedido(db, 'gps', ip, 30, 15)) return vacia(429);

  const url = new URL(req.url);
  const tipo = req.headers.get('content-type') || '';
  const crudo = metodo === 'POST' ? await req.text() : '';
  if (crudo.length > 20000) return vacia(413);
  const esJson = tipo.startsWith('application/json');

  let id, lat, lng, precision, momento;
  try {
    if (esJson) {
      const raiz = JSON.parse(crudo || '{}');
      id = raiz && raiz.device_id;
      let loc = raiz && raiz.location;
      if (Array.isArray(loc)) loc = loc[loc.length - 1];
      const c = loc && loc.coords;
      if (c) { lat = c.latitude; lng = c.longitude; precision = c.accuracy; }
      momento = fechaPosicion(loc && loc.timestamp);
    } else {
      let p = url.searchParams;
      if (!p.has('id') && !p.has('deviceid') && crudo) p = new URLSearchParams(crudo);
      id = p.get('id') || p.get('deviceid');
      if (p.has('lat') && p.has('lon')) { lat = parseFloat(p.get('lat')); lng = parseFloat(p.get('lon')); }
      else if (p.has('location')) { const [a, b] = p.get('location').split(','); lat = parseFloat(a); lng = parseFloat(b); }
      precision = p.has('accuracy') ? parseFloat(p.get('accuracy')) : null;
      momento = fechaPosicion(p.get('timestamp'));
    }
  } catch { return vacia(400); }

  const dev = await dispositivoPorId(db, typeof id === 'string' ? id.trim() : '');
  if (!dev) { await sumarIntento(db, 'gps', ip, 15); return vacia(esJson ? 404 : 400); }

  const valida = typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
  if (!valida) return vacia(200); // latido sin coordenadas: se acepta y no se guarda

  const ahoraMs = Date.now();
  if (!momento || momento > ahoraMs + 5 * 60000) momento = ahoraMs;
  const fecha = new Date(momento).toISOString();
  if (dev.fecha && fecha <= dev.fecha) return vacia(200);                        // posición vieja o repetida
  if (dev.recibido_en && ahoraMs - Date.parse(dev.recibido_en) < 10000) return vacia(200); // máx. una cada 10 s

  dev.lat = Math.round(lat * 1e5) / 1e5;
  dev.lng = Math.round(lng * 1e5) / 1e5;
  dev.precision = Number.isFinite(precision) ? Math.round(precision) : null;
  dev.fecha = fecha;
  dev.recibido_en = new Date(ahoraMs).toISOString();
  await db.escribir(claveDispositivo(dev.ref), dev);
  return vacia(200);
}

// ---------------------------------------------------------------- vistas
const primerNombre = (n) => String(n || '').split(' ')[0];
function vistaPublica(v, dev) {
  const u = ubicacionDe(v, dev);
  const reciente = u && Date.now() - Date.parse(u.fecha) < 3 * 3600000;
  return {
    codigo: v.codigo,
    estado_actual: v.estado_actual,
    origen: v.origen,
    destino: v.destino,
    conductor: primerNombre(v.conductor),
    actualizado_en: v.actualizado_en,
    eventos: v.eventos.map(e => ({ estado: e.estado, nota: e.nota || null, fecha: e.fecha })),
    ubicacion: ESTADOS_CON_UBICACION.has(v.estado_actual) && reciente ? u : null,
  };
}
function vistaConductor(v, dev) {
  return {
    codigo: v.codigo, cliente: v.cliente, origen: v.origen, destino: v.destino, conductor: v.conductor,
    estado_actual: v.estado_actual, eventos: v.eventos, ubicacion_en: v.ubicacion_en,
    usa_app: !!dev, app_recibido_en: dev ? dev.recibido_en || null : null,
  };
}
function vistaAdmin(v, umbral, dev) {
  const { token_conductor, ...resto } = v;
  const minutos = Math.floor((Date.now() - Date.parse(v.actualizado_en)) / 60000);
  const finalizado = v.estado_actual === ESTADO_FINAL;
  const u = ubicacionDe(v, dev);
  return { ...resto, minutos_inactivo: minutos, finalizado, alerta: !finalizado && minutos >= umbral,
    ultima_senal: u ? u.fecha : null, dispositivo_nombre: dev ? dev.nombre : null };
}

async function avanzar(db, viaje, estado, nota, por) {
  if (!ESTADOS.includes(estado)) return error('Estado inválido', 400);
  if (ESTADOS.indexOf(estado) <= ESTADOS.indexOf(viaje.estado_actual)) {
    return error(`El viaje ya está en "${viaje.estado_actual}" o más avanzado.`, 409);
  }
  const t = ahora();
  viaje.eventos.push({ estado, nota: nota || null, fecha: t, por });
  viaje.estado_actual = estado;
  viaje.actualizado_en = t;
  if (estado === ESTADO_FINAL) viaje.token_conductor = null; // el enlace del motorista deja de servir
  await db.escribir(claveViaje(viaje.codigo), viaje);
  return null;
}

// ---------------------------------------------------------------- manejador
export default async function manejar(req, context) {
  const url = new URL(req.url);
  const accion = url.searchParams.get('accion') || url.pathname.split('/').filter(Boolean).pop() || '';
  const metodo = req.method.toUpperCase();
  const ip = ipDe(req, context);

  if (metodo === 'OPTIONS') return new Response(null, { status: 204, headers: CABECERAS });

  let db;
  try { db = almacen(); } catch (e) { return error('El almacenamiento no está disponible', 503); }

  let cuerpo = {};
  if (metodo === 'POST') {
    const tipo = req.headers.get('content-type') || '';
    if (!tipo.startsWith('application/json')) return error('Se esperaba JSON', 415);
    const crudo = await req.text();
    if (crudo.length > 4000) return error('Petición demasiado grande', 413);
    try { cuerpo = crudo ? JSON.parse(crudo) : {}; } catch { return error('JSON inválido', 400); }
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return error('JSON inválido', 400);
  }

  try {
    // ------------------------------------------------ públicas
    if (accion === 'estados' && metodo === 'GET') return json({ estados: ESTADOS });
    if (accion === 'salud' && metodo === 'GET') {
      return json({ ok: true, panel_configurado: !!claveAdmin() });
    }

    if (accion === 'rastreo' && metodo === 'GET') {
      if (await excedido(db, 'rastreo', ip, 30, 15)) {
        return error('Demasiados intentos. Espera unos minutos y vuelve a probar.', 429, { 'retry-after': '900' });
      }
      const codigo = normalizarCodigo(url.searchParams.get('codigo'));
      const viaje = codigo && await db.leer(claveViaje(codigo));
      if (!viaje) {
        await sumarIntento(db, 'rastreo', ip, 15);
        return error('No encontramos un envío con ese código. Revisa que esté bien escrito.', 404);
      }
      return json({ viaje: vistaPublica(viaje, await dispositivoDeViaje(db, viaje)), estados: ESTADOS });
    }

    // ------------------------------------------------ motorista
    if (accion.startsWith('conductor')) {
      if (await excedido(db, 'conductor', ip, 20, 15)) return error('Demasiados intentos. Espera unos minutos.', 429);
      const codigo = normalizarCodigo(url.searchParams.get('codigo'));
      const viaje = codigo && await db.leer(claveViaje(codigo));
      if (!tokenValido(viaje, tokenConductor(req))) {
        await sumarIntento(db, 'conductor', ip, 15);
        return error('Este enlace no es válido o ya venció. Pide uno nuevo a la oficina.', 401);
      }
      if (accion === 'conductor' && metodo === 'GET') {
        return json({ viaje: vistaConductor(viaje, await dispositivoDeViaje(db, viaje)), estados: ESTADOS });
      }

      if (accion === 'conductor-estado' && metodo === 'POST') {
        const nota = texto(cuerpo.nota, 200, false, 'nota');
        const fallo = await avanzar(db, viaje, cuerpo.estado, nota, 'conductor');
        return fallo || json({ ok: true, viaje: vistaConductor(viaje, await dispositivoDeViaje(db, viaje)) });
      }

      if (accion === 'conductor-ubicacion' && metodo === 'POST') {
        const { lat, lng } = cuerpo;
        const precision = Number.isFinite(cuerpo.precision) ? Math.round(cuerpo.precision) : null;
        if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)
            || lat < -90 || lat > 90 || lng < -180 || lng > 180) return error('Coordenadas inválidas', 400);
        if (!ESTADOS_CON_UBICACION.has(viaje.estado_actual)) return json({ ok: true, guardada: false });
        if (viaje.ubicacion_en && Date.now() - Date.parse(viaje.ubicacion_en) < 15000) return json({ ok: true, guardada: false });
        viaje.lat = Math.round(lat * 1e5) / 1e5;
        viaje.lng = Math.round(lng * 1e5) / 1e5;
        viaje.precision = precision;
        viaje.ubicacion_en = ahora();
        await db.escribir(claveViaje(viaje.codigo), viaje);
        return json({ ok: true, guardada: true });
      }
      return error('Acción no encontrada', 404);
    }

    // ------------------------------------------------ dueño
    if (accion === 'login' && metodo === 'POST') {
      if (!claveAdmin()) return error('El panel no está configurado: falta la variable CLAVE_ADMIN (12 caracteres o más).', 503);
      if (!mismoOrigen(req)) return error('Origen no permitido', 403);
      if (await excedido(db, 'login', ip, 5, 15)) {
        return error('Demasiados intentos fallidos. Espera 15 minutos.', 429, { 'retry-after': '900' });
      }
      const recibida = typeof cuerpo.clave === 'string' ? cuerpo.clave.slice(0, 200) : '';
      if (!timingSafeEqual(sha256(recibida), sha256(claveAdmin()))) {
        await sumarIntento(db, 'login', ip, 15);
        return error('Contraseña incorrecta', 401);
      }
      await limpiarIntentos(db, 'login', ip);
      return json({ ok: true }, 200, { 'set-cookie': cookieSesion(firmarSesion(), SESION_HORAS * 3600) });
    }
    if (accion === 'logout' && metodo === 'POST') {
      return json({ ok: true }, 200, { 'set-cookie': cookieSesion('', 0) });
    }
    if (accion === 'sesion' && metodo === 'GET') {
      return json({ autenticado: sesionValida(req), configurado: !!claveAdmin() });
    }

    const ACCIONES_ADMIN = new Set(['viajes', 'crear-viaje', 'estado', 'enlace-conductor', 'eliminar',
      'dispositivos', 'crear-dispositivo', 'eliminar-dispositivo', 'asignar-dispositivo']);
    if (ACCIONES_ADMIN.has(accion)) {
      if (!sesionValida(req)) return error('Inicia sesión para continuar', 401);
      if (metodo === 'POST' && !mismoOrigen(req)) return error('Origen no permitido', 403);
      const umbral = Number(process.env.UMBRAL_ALERTA_MIN) || 60;

      if (accion === 'viajes' && metodo === 'GET') {
        const devs = new Map();
        for (const d of (await Promise.all((await db.claves('dispositivo/')).map(k => db.leer(k)))).filter(Boolean)) devs.set(d.ref, d);
        const claves = await db.claves('viaje/');
        const viajes = (await Promise.all(claves.map(k => db.leer(k)))).filter(Boolean)
          .map(v => vistaAdmin(v, umbral, v.dispositivo ? devs.get(v.dispositivo) : null));
        viajes.sort((a, b) => (b.alerta - a.alerta) || a.finalizado - b.finalizado || b.actualizado_en.localeCompare(a.actualizado_en));
        return json({
          umbral_min: umbral,
          activos: viajes.filter(v => !v.finalizado).length,
          finalizados: viajes.filter(v => v.finalizado).length,
          en_alerta: viajes.filter(v => v.alerta).length,
          viajes, estados: ESTADOS,
          dispositivos: [...devs.values()].map(vistaDispositivo).sort((a, b) => a.nombre.localeCompare(b.nombre)),
        });
      }

      if (accion === 'dispositivos' && metodo === 'GET') {
        const devs = (await Promise.all((await db.claves('dispositivo/')).map(k => db.leer(k)))).filter(Boolean);
        return json({ dispositivos: devs.map(vistaDispositivo).sort((a, b) => a.nombre.localeCompare(b.nombre)) });
      }
      if (accion === 'crear-dispositivo' && metodo === 'POST') {
        const nombre = texto(cuerpo.nombre, 60, true, 'nombre');
        const id = nuevoIdentificador(), ref = refDe(id);
        const dev = { ref, hash: sha256hex(id), nombre, creado_en: ahora(), lat: null, lng: null, precision: null, fecha: null, recibido_en: null };
        await db.escribir(claveDispositivo(ref), dev);
        return json({ ok: true, dispositivo: vistaDispositivo(dev), identificador: id }, 201);
      }
      if (accion === 'eliminar-dispositivo' && metodo === 'POST') {
        const ref = String(url.searchParams.get('ref') || '');
        if (!/^[0-9a-f]{16}$/.test(ref) || !(await db.leer(claveDispositivo(ref)))) return error('Motorista no encontrado', 404);
        await db.borrar(claveDispositivo(ref));
        return json({ ok: true });
      }

      if (accion === 'crear-viaje' && metodo === 'POST') {
        const datos = {
          cliente: texto(cuerpo.cliente, 80, true, 'cliente'),
          origen: texto(cuerpo.origen, 80, true, 'origen'),
          destino: texto(cuerpo.destino, 80, true, 'destino'),
          conductor: texto(cuerpo.conductor, 60, true, 'conductor'),
          telefono: texto(cuerpo.telefono, 20, false, 'telefono').replace(/[^\d+ -]/g, ''),
          nota: texto(cuerpo.nota, 200, false, 'nota'),
          dispositivo: null,
        };
        if (cuerpo.dispositivo) {
          const ref = String(cuerpo.dispositivo);
          if (!/^[0-9a-f]{16}$/.test(ref) || !(await db.leer(claveDispositivo(ref)))) return error('El motorista con app elegido no existe', 400);
          datos.dispositivo = ref;
        }
        let codigo;
        for (let i = 0; i < 6; i++) { codigo = nuevoCodigo(); if (!(await db.leer(claveViaje(codigo)))) break; }
        const token = nuevoToken(), t = ahora();
        const viaje = {
          codigo, ...datos, estado_actual: ESTADOS[0], creado_en: t, actualizado_en: t,
          lat: null, lng: null, precision: null, ubicacion_en: null,
          token_conductor: sha256hex(token),
          eventos: [{ estado: ESTADOS[0], nota: datos.nota || 'Viaje registrado', fecha: t, por: 'oficina' }],
        };
        await db.escribir(claveViaje(codigo), viaje);
        const dev = await dispositivoDeViaje(db, viaje);
        return json({ ok: true, viaje: vistaAdmin(viaje, umbral, dev), token_conductor: token }, 201);
      }

      const codigo = normalizarCodigo(url.searchParams.get('codigo'));
      const viaje = codigo && await db.leer(claveViaje(codigo));
      if (!viaje) return error('Viaje no encontrado', 404);

      if (accion === 'estado' && metodo === 'POST') {
        const nota = texto(cuerpo.nota, 200, false, 'nota');
        const fallo = await avanzar(db, viaje, cuerpo.estado, nota, 'oficina');
        return fallo || json({ ok: true, viaje: vistaAdmin(viaje, umbral, await dispositivoDeViaje(db, viaje)) });
      }
      if (accion === 'enlace-conductor' && metodo === 'POST') {
        if (viaje.estado_actual === ESTADO_FINAL) return error('El viaje ya terminó', 409);
        const token = nuevoToken();
        viaje.token_conductor = sha256hex(token);
        await db.escribir(claveViaje(viaje.codigo), viaje);
        return json({ ok: true, codigo: viaje.codigo, token_conductor: token });
      }
      if (accion === 'eliminar' && metodo === 'POST') {
        await db.borrar(claveViaje(viaje.codigo));
        return json({ ok: true });
      }
      if (accion === 'asignar-dispositivo' && metodo === 'POST') {
        const ref = String(cuerpo.dispositivo || '');
        if (ref && (!/^[0-9a-f]{16}$/.test(ref) || !(await db.leer(claveDispositivo(ref))))) return error('Motorista no encontrado', 404);
        viaje.dispositivo = ref || null;
        await db.escribir(claveViaje(viaje.codigo), viaje);
        return json({ ok: true, viaje: vistaAdmin(viaje, umbral, await dispositivoDeViaje(db, viaje)) });
      }
    }

    return error('Acción no encontrada', 404);
  } catch (e) {
    if (e instanceof Error && /^(Falta|El campo)/.test(e.message)) return error(e.message, 400);
    console.error('[api]', e);
    return error('Error interno. Intenta de nuevo.', 500);
  }
}
