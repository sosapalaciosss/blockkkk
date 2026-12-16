// Pruebas de la API de rastreo. Ejecutar con:  node pruebas/api.test.mjs
// Usa almacenamiento en memoria (DT_MEMORIA=1), no toca Netlify.
process.env.DT_MEMORIA = '1';
process.env.CLAVE_ADMIN = 'una-clave-larga-de-prueba';
const { default: api, _vaciarMemoria } = await import('../netlify/functions/api.mjs');
const { default: traccar } = await import('../netlify/functions/traccar.mjs');

const BASE = 'https://logistica.grupodtodo.com/.netlify/functions/api';
let fallos = 0, total = 0;
const ok = (cond, msg) => { total++; if (cond) console.log('OK    ' + msg); else { fallos++; console.log('FALLA ' + msg); } };

async function pedir(accion, { metodo = 'GET', cuerpo, codigo, cookie, token, ip = '10.0.0.1', origin = 'https://logistica.grupodtodo.com', tipo = 'application/json' } = {}) {
  const url = new URL(BASE);
  url.searchParams.set('accion', accion);
  if (codigo) url.searchParams.set('codigo', codigo);
  const headers = { host: 'logistica.grupodtodo.com' };
  if (metodo === 'POST') { headers['content-type'] = tipo; if (origin) headers.origin = origin; }
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await api(new Request(url, { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) }), { ip });
  let datos = null; try { datos = await r.json(); } catch {}
  return { estado: r.status, datos, cookie: r.headers.get('set-cookie') };
}

_vaciarMemoria();

// ---------- público
let r = await pedir('estados'); ok(r.estado === 200 && r.datos.estados.length === 4, 'estados');
r = await pedir('salud'); ok(r.estado === 200 && r.datos.panel_configurado === true && !('viajes' in r.datos), 'salud no revela datos');
r = await pedir('rastreo', { codigo: 'DT-AAAA-BBBB' }); ok(r.estado === 404, 'rastreo de código inexistente: 404');
r = await pedir('rastreo', { codigo: '<script>' }); ok(r.estado === 404, 'rastreo con basura: 404');

// ---------- el panel exige sesión
r = await pedir('viajes'); ok(r.estado === 401, 'panel sin sesión: 401');
r = await pedir('crear-viaje', { metodo: 'POST', cuerpo: { cliente: 'X', origen: 'A', destino: 'B', conductor: 'C' } });
ok(r.estado === 401, 'crear viaje sin sesión: 401');
r = await pedir('viajes', { cookie: 'dt_admin=falsa.firma' }); ok(r.estado === 401, 'cookie falsificada: 401');

// ---------- login
r = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'incorrecta' }, ip: '10.0.0.9' });
ok(r.estado === 401 && !r.cookie, 'login con clave incorrecta: 401 sin cookie');
r = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'una-clave-larga-de-prueba' }, origin: 'https://sitio-malo.com' });
ok(r.estado === 403, 'login desde otro sitio: 403');
r = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'una-clave-larga-de-prueba' }, tipo: 'text/plain' });
ok(r.estado === 415, 'login sin JSON: 415');
r = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'una-clave-larga-de-prueba' } });
ok(r.estado === 200 && /HttpOnly/.test(r.cookie) && /Secure/.test(r.cookie) && /SameSite=Strict/.test(r.cookie), 'login correcto: cookie HttpOnly, Secure, SameSite=Strict');
const cookie = r.cookie.split(';')[0];
r = await pedir('sesion', { cookie }); ok(r.datos.autenticado === true, 'sesión válida');
const manipulada = cookie.replace(/\.(.)/, (m, c) => '.' + (c === 'A' ? 'B' : 'A'));
r = await pedir('viajes', { cookie: manipulada }); ok(r.estado === 401, 'cookie con firma alterada: 401');

// ---------- límite de intentos de login
for (let i = 0; i < 5; i++) await pedir('login', { metodo: 'POST', cuerpo: { clave: 'mala' + i }, ip: '10.0.0.66' });
r = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'una-clave-larga-de-prueba' }, ip: '10.0.0.66' });
ok(r.estado === 429, 'tras 5 fallos la IP queda bloqueada aunque acierte: 429');

// ---------- crear viaje
r = await pedir('crear-viaje', { metodo: 'POST', cookie, cuerpo: { cliente: 'Panadería Luna', origen: 'San Salvador', destino: 'Santa Ana' } });
ok(r.estado === 400 && /conductor/.test(r.datos.error), 'crear viaje sin conductor: 400');
r = await pedir('crear-viaje', { metodo: 'POST', cookie, cuerpo: { cliente: 'x'.repeat(81), origen: 'A', destino: 'B', conductor: 'C' } });
ok(r.estado === 400, 'campo demasiado largo: 400');
r = await pedir('crear-viaje', { metodo: 'POST', cookie, origin: 'https://sitio-malo.com', cuerpo: { cliente: 'A', origen: 'A', destino: 'B', conductor: 'C' } });
ok(r.estado === 403, 'crear viaje desde otro sitio con cookie válida: 403');
r = await pedir('crear-viaje', { metodo: 'POST', cookie, cuerpo: { cliente: 'Panadería <b>Luna</b>', origen: 'San Salvador', destino: 'Santa Ana', conductor: 'Carlos Mejía', telefono: '7000-0000', nota: 'Carga de 200 cajas' } });
ok(r.estado === 201 && /^DT-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(r.datos.viaje.codigo) && r.datos.token_conductor.length >= 40, 'crear viaje: código aleatorio y enlace de conductor');
ok(!('token_conductor' in r.datos.viaje), 'la vista del dueño no expone el hash del token');
const codigo = r.datos.viaje.codigo, token = r.datos.token_conductor;

// ---------- vista pública mínima
r = await pedir('rastreo', { codigo: codigo.toLowerCase().replace(/-/g, ' ') });
ok(r.estado === 200 && r.datos.viaje.codigo === codigo, 'rastreo acepta minúsculas y espacios');
ok(!('cliente' in r.datos.viaje) && !('telefono' in r.datos.viaje) && !('token_conductor' in r.datos.viaje), 'rastreo no muestra cliente, teléfono ni token');
ok(r.datos.viaje.conductor === 'Carlos', 'rastreo muestra solo el primer nombre del motorista');
ok(r.datos.viaje.ubicacion === null, 'sin ubicación mientras está pendiente');

// ---------- motorista
r = await pedir('conductor', { codigo }); ok(r.estado === 401, 'conductor sin token: 401');
r = await pedir('conductor', { codigo, token: 'x'.repeat(43) }); ok(r.estado === 401, 'conductor con token falso: 401');
r = await pedir('conductor', { codigo, token }); ok(r.estado === 200 && r.datos.viaje.cliente === 'Panadería <b>Luna</b>', 'conductor con su enlace ve el viaje');
r = await pedir('conductor-ubicacion', { metodo: 'POST', codigo, token, cuerpo: { lat: 13.7, lng: -89.2 } });
ok(r.estado === 200 && r.datos.guardada === false, 'ubicación ignorada mientras está pendiente');
r = await pedir('conductor-estado', { metodo: 'POST', codigo, token, cuerpo: { estado: 'En ruta', nota: 'Saliendo de bodega' } });
ok(r.estado === 200 && r.datos.viaje.estado_actual === 'En ruta', 'conductor avanza a En ruta');
r = await pedir('conductor-estado', { metodo: 'POST', codigo, token, cuerpo: { estado: 'Inicio de carga' } });
ok(r.estado === 409, 'no se puede retroceder de estado');
r = await pedir('conductor-estado', { metodo: 'POST', codigo, token, cuerpo: { estado: 'Volando' } });
ok(r.estado === 400, 'estado inventado: 400');
r = await pedir('conductor-ubicacion', { metodo: 'POST', codigo, token, cuerpo: { lat: 999, lng: 0 } });
ok(r.estado === 400, 'coordenadas fuera de rango: 400');
r = await pedir('conductor-ubicacion', { metodo: 'POST', codigo, token, cuerpo: { lat: 13.701234567, lng: -89.212345678, precision: 12 } });
ok(r.estado === 200 && r.datos.guardada === true, 'ubicación guardada en ruta');
r = await pedir('conductor-ubicacion', { metodo: 'POST', codigo, token, cuerpo: { lat: 13.71, lng: -89.21 } });
ok(r.datos.guardada === false, 'ubicaciones muy seguidas se ignoran (máx. una cada 15 s)');
r = await pedir('rastreo', { codigo });
ok(r.datos.viaje.ubicacion && r.datos.viaje.ubicacion.lat === 13.70123, 'rastreo muestra la ubicación (redondeada) mientras va en ruta');

// ---------- otro viaje: el token de uno no sirve para otro
r = await pedir('crear-viaje', { metodo: 'POST', cookie, cuerpo: { cliente: 'Ferretería', origen: 'La Libertad', destino: 'San Miguel', conductor: 'Ana Ramírez' } });
const codigo2 = r.datos.viaje.codigo;
r = await pedir('conductor', { codigo: codigo2, token }); ok(r.estado === 401, 'el enlace de un viaje no sirve para otro');

// ---------- regenerar enlace invalida el anterior
r = await pedir('enlace-conductor', { metodo: 'POST', cookie, codigo });
const token2 = r.datos.token_conductor;
ok(r.estado === 200 && token2 && token2 !== token, 'regenerar enlace de conductor');
r = await pedir('conductor', { codigo, token }); ok(r.estado === 401, 'el enlace anterior deja de funcionar');
r = await pedir('conductor', { codigo, token: token2 }); ok(r.estado === 200, 'el enlace nuevo funciona');

// ---------- llegada: el enlace vence y la ubicación deja de mostrarse
r = await pedir('conductor-estado', { metodo: 'POST', codigo, token: token2, cuerpo: { estado: 'Llegada al destino', nota: 'Entregado y firmado' } });
ok(r.estado === 200, 'conductor marca llegada');
r = await pedir('conductor', { codigo, token: token2 }); ok(r.estado === 401, 'al llegar a destino el enlace vence');
r = await pedir('rastreo', { codigo }); ok(r.datos.viaje.ubicacion === null && r.datos.viaje.eventos.length === 3, 'al llegar ya no se muestra la ubicación del motorista');

// ---------- panel
r = await pedir('viajes', { cookie });
ok(r.estado === 200 && r.datos.viajes.length === 2 && r.datos.finalizados === 1 && r.datos.activos === 1, 'panel lista los viajes con totales');
ok(r.datos.viajes.every(v => !('token_conductor' in v)), 'el panel nunca devuelve hashes de tokens');
r = await pedir('estado', { metodo: 'POST', cookie, codigo: codigo2, cuerpo: { estado: 'Inicio de carga' } });
ok(r.estado === 200 && r.datos.viaje.estado_actual === 'Inicio de carga', 'el dueño puede avanzar el estado');
r = await pedir('eliminar', { metodo: 'POST', cookie, codigo: codigo2 });
ok(r.estado === 200, 'eliminar viaje');
r = await pedir('rastreo', { codigo: codigo2 }); ok(r.estado === 404, 'viaje eliminado ya no se encuentra');

// ---------- límite de búsquedas fallidas (evita adivinar códigos)
for (let i = 0; i < 30; i++) await pedir('rastreo', { codigo: 'DT-ZZZZ-ZZ' + 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'.slice(i % 29, i % 29 + 2).padEnd(2, 'Z'), ip: '10.0.0.77' });
r = await pedir('rastreo', { codigo, ip: '10.0.0.77' }); ok(r.estado === 429, 'tras 30 búsquedas fallidas la IP espera: 429');
r = await pedir('rastreo', { codigo, ip: '10.0.0.78' }); ok(r.estado === 200, 'otra IP sigue pudiendo consultar');

// ---------- app Traccar Client (GPS en segundo plano)
const GPS = 'https://logistica.grupodtodo.com/.netlify/functions/traccar';
async function gps({ metodo = 'POST', query = '', cuerpo = null, tipo = null, ip = '10.0.1.1' } = {}) {
  const headers = {}; if (tipo) headers['content-type'] = tipo;
  const r = await traccar(new Request(GPS + query, { method: metodo, headers, body: cuerpo }), { ip });
  return r.status;
}
const login2 = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'una-clave-larga-de-prueba' }, ip: '10.0.0.50' });
const cookie2 = login2.cookie.split(';')[0];
r = await pedir('crear-dispositivo', { metodo: 'POST', cuerpo: { nombre: 'Mario Pérez' } });
ok(r.estado === 401, 'registrar motorista con app exige sesión');
r = await pedir('crear-dispositivo', { metodo: 'POST', cookie: cookie2, cuerpo: { nombre: 'Mario Pérez' } });
ok(r.estado === 201 && /^DT[2-9A-HJKMNP-Z]{24}$/.test(r.datos.identificador) && /^[0-9a-f]{16}$/.test(r.datos.dispositivo.ref), 'registrar motorista con app: identificador secreto de 26 caracteres');
const idApp = r.datos.identificador, refApp = r.datos.dispositivo.ref;
r = await pedir('dispositivos', { cookie: cookie2 });
ok(r.datos.dispositivos.length === 1 && !JSON.stringify(r.datos).includes(idApp) && !('hash' in r.datos.dispositivos[0]), 'la lista de motoristas no revela el identificador ni su hash');

r = await pedir('crear-viaje', { metodo: 'POST', cookie: cookie2, cuerpo: { cliente: 'Súper X', origen: 'Soyapango', destino: 'Sonsonate', conductor: 'Mario Pérez', dispositivo: 'ffffffffffffffff' } });
ok(r.estado === 400, 'no se puede asignar un motorista con app inexistente');
r = await pedir('crear-viaje', { metodo: 'POST', cookie: cookie2, cuerpo: { cliente: 'Súper X', origen: 'Soyapango', destino: 'Sonsonate', conductor: 'Mario Pérez', dispositivo: refApp } });
ok(r.estado === 201 && r.datos.viaje.dispositivo === refApp && r.datos.viaje.dispositivo_nombre === 'Mario Pérez', 'envío asignado al motorista con app');
const codigoApp = r.datos.viaje.codigo, tokenApp = r.datos.token_conductor;

// Formatos tomados de la prueba oficial de Traccar (OsmAndProtocolDecoderTest)
let st = await gps({ tipo: 'application/json', cuerpo: JSON.stringify({ device_id: 'DTFALSOFALSOFALSOFALSOFALS', location: { timestamp: new Date().toISOString(), coords: { latitude: 13.7, longitude: -89.2, accuracy: 5, speed: 0, heading: -1, altitude: 5 } } }) });
ok(st === 404, 'app con identificador falso (JSON): 404 como el servidor oficial');
st = await gps({ query: '?id=DTFALSOFALSOFALSOFALSOFALS&lat=13.7&lon=-89.2' });
ok(st === 400, 'app con identificador falso (parámetros): 400 como el servidor oficial');

r = await pedir('conductor-estado', { metodo: 'POST', codigo: codigoApp, token: tokenApp, cuerpo: { estado: 'En ruta' } });
const t1 = new Date(Date.now() - 1000).toISOString();
st = await gps({ tipo: 'application/json', cuerpo: JSON.stringify({ location: { timestamp: t1, coords: { latitude: 13.6929, longitude: -89.2182, accuracy: 8, speed: 12, heading: 90, altitude: 650 }, is_moving: true, odometer: 0, event: 'motionchange', battery: { level: 0.8, is_charging: false }, activity: { type: 'in_vehicle' } }, device_id: idApp }) });
ok(st === 200, 'posición JSON de la app aceptada (200)');
r = await pedir('rastreo', { codigo: codigoApp });
ok(r.datos.viaje.ubicacion && r.datos.viaje.ubicacion.lat === 13.6929 && r.datos.viaje.ubicacion.fecha === t1, 'el cliente ve la ubicación que mandó la app');
r = await pedir('conductor', { codigo: codigoApp, token: tokenApp });
ok(r.datos.viaje.usa_app === true && r.datos.viaje.app_recibido_en, 'la vista del motorista sabe que la app está enviando');

// Formato de parámetros (versiones anteriores de la app) y posiciones fuera de orden
st = await gps({ query: `?id=${idApp}&lat=13.8&lon=-89.3&timestamp=${Math.floor(Date.now() / 1000) - 3600}` });
r = await pedir('rastreo', { codigo: codigoApp });
ok(st === 200 && r.datos.viaje.ubicacion.lat === 13.6929, 'una posición más vieja que la guardada se ignora');
r = await pedir('viajes', { cookie: cookie2 });
ok(r.datos.viajes.find(v => v.codigo === codigoApp).ultima_senal === t1, 'el panel muestra la hora de la última señal');

// latido sin coordenadas y cuerpo como formulario
st = await gps({ query: `?id=${idApp}` }); ok(st === 200, 'latido sin coordenadas se acepta sin guardar');
st = await gps({ tipo: 'application/x-www-form-urlencoded', cuerpo: `deviceid=${idApp}&location=13.75,-89.25` });
ok(st === 200, 'formato de formulario aceptado');
st = await gps({ tipo: 'application/json', cuerpo: '{malformado' }); ok(st === 400, 'JSON roto: 400');
st = await gps({ metodo: 'PUT', query: `?id=${idApp}` }); ok(st === 405, 'método no permitido: 405');

// límite de identificadores falsos por IP
for (let i = 0; i < 30; i++) await gps({ query: `?id=DTINTENTO${i}XXXXXXXXXXXXXXX&lat=1&lon=1`, ip: '10.0.1.99' });
st = await gps({ query: `?id=${idApp}&lat=13.7&lon=-89.2`, ip: '10.0.1.99' }); ok(st === 429, 'tras 30 identificadores falsos la IP espera: 429');

// ubicación de antes de crear el viaje no se muestra
r = await pedir('crear-viaje', { metodo: 'POST', cookie: cookie2, cuerpo: { cliente: 'Otro', origen: 'A', destino: 'B', conductor: 'Mario Pérez', dispositivo: refApp } });
const codigoNuevo = r.datos.viaje.codigo, tokenNuevo = r.datos.token_conductor;
await pedir('conductor-estado', { metodo: 'POST', codigo: codigoNuevo, token: tokenNuevo, cuerpo: { estado: 'En ruta' } });
r = await pedir('rastreo', { codigo: codigoNuevo }); ok(r.datos.viaje.ubicacion === null, 'no se muestra una ubicación anterior a la creación del envío');

// desasignar y eliminar motorista
r = await pedir('asignar-dispositivo', { metodo: 'POST', cookie: cookie2, codigo: codigoApp, cuerpo: { dispositivo: '' } });
ok(r.estado === 200 && r.datos.viaje.dispositivo === null, 'quitar la app de un envío');
r = await pedir('eliminar-dispositivo', { metodo: 'POST', cookie: cookie2, cuerpo: {}, codigo: null });
ok(r.estado === 404, 'eliminar sin referencia: 404');
const urlElim = new URL(BASE); urlElim.searchParams.set('accion', 'eliminar-dispositivo'); urlElim.searchParams.set('ref', refApp);
const rr = await api(new Request(urlElim, { method: 'POST', headers: { host: 'logistica.grupodtodo.com', origin: 'https://logistica.grupodtodo.com', 'content-type': 'application/json', cookie: cookie2 }, body: '{}' }), { ip: '10.0.0.50' });
ok(rr.status === 200, 'eliminar motorista con app');
st = await gps({ query: `?id=${idApp}&lat=13.7&lon=-89.2`, ip: '10.0.1.2' }); ok(st === 400, 'tras eliminarlo, su identificador deja de funcionar');

// ---------- cerrar sesión
r = await pedir('logout', { metodo: 'POST', cookie }); ok(/Max-Age=0/.test(r.cookie), 'logout borra la cookie');

// ---------- sin CLAVE_ADMIN el panel queda deshabilitado
const guardada = process.env.CLAVE_ADMIN; process.env.CLAVE_ADMIN = 'corta';
r = await pedir('login', { metodo: 'POST', cuerpo: { clave: 'corta' }, ip: '10.0.0.5' }); ok(r.estado === 503, 'con una clave de menos de 12 caracteres el panel no se habilita');
r = await pedir('viajes', { cookie }); ok(r.estado === 401, 'las sesiones anteriores dejan de valer al cambiar la clave');
process.env.CLAVE_ADMIN = guardada;

console.log(`\n${total - fallos}/${total} pruebas correctas`);
if (fallos) process.exit(1);
