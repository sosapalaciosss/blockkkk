/* Utilidades compartidas de la plataforma de rastreo.
   Regla de seguridad: los datos que vienen del servidor se insertan SIEMPRE
   como texto (textContent), nunca como HTML. */
(function () {
  'use strict';

  var API = '/.netlify/functions/api';

  function ErrorApi(mensaje, estado) { this.message = mensaje; this.estado = estado; }

  async function llamar(accion, opciones) {
    opciones = opciones || {};
    var url = new URL(API, location.origin);
    url.searchParams.set('accion', accion);
    if (opciones.codigo) url.searchParams.set('codigo', opciones.codigo);
    Object.keys(opciones.params || {}).forEach(function (k) { url.searchParams.set(k, opciones.params[k]); });
    var init = { method: opciones.metodo || 'GET', headers: {}, credentials: 'same-origin', cache: 'no-store' };
    if (opciones.cuerpo !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(opciones.cuerpo);
    }
    if (opciones.token) init.headers.authorization = 'Bearer ' + opciones.token;
    var r;
    try { r = await fetch(url, init); }
    catch (e) { throw new ErrorApi('No hay conexión. Revisa tu internet e intenta de nuevo.', 0); }
    var datos = null;
    try { datos = await r.json(); } catch (e) { /* respuesta sin JSON */ }
    if (!r.ok) {
      var msg = datos && datos.error;
      if (!msg) msg = r.status === 404
        ? 'El servicio de rastreo no está disponible en este momento. Escríbenos por WhatsApp al +503 7593-7814.'
        : 'Ocurrió un error en el servidor. Intenta de nuevo.';
      throw new ErrorApi(msg, r.status);
    }
    return datos;
  }

  /** Crea un elemento. Los hijos de texto se insertan como texto, nunca como HTML. */
  function el(tag, props) {
    var n = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 2; i < arguments.length; i++) agregar(n, arguments[i]);
    return n;
  }
  /** Reemplaza el contenido de un nodo; acepta listas y omite valores vacíos. */
  function poner(n) {
    n.replaceChildren();
    for (var i = 1; i < arguments.length; i++) agregar(n, arguments[i]);
    return n;
  }
  function agregar(n, h) {
    if (h === null || h === undefined || h === false) return;
    if (Array.isArray(h)) { h.forEach(function (x) { agregar(n, x); }); return; }
    n.append(h instanceof Node ? h : document.createTextNode(String(h)));
  }

  /* Iconos fijos (no contienen datos del usuario). */
  var ICONOS = {
    camion: '<path d="M10 17h4V5H2v12h3"/><path d="M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    pin: '<path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    caja: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    candado: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
  };
  function icono(nombre, clase) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'ico' + (clase ? ' ' + clase : ''));
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICONOS[nombre] || '';
    return s;
  }

  function fecha(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('es-SV', { dateStyle: 'medium', timeStyle: 'short' });
  }
  function hace(iso) {
    var min = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (!isFinite(min)) return '';
    if (min < 1) return 'hace un momento';
    if (min < 60) return 'hace ' + min + ' min';
    var h = Math.floor(min / 60);
    return h < 24 ? 'hace ' + h + ' h' : 'hace ' + Math.floor(h / 24) + ' d';
  }

  function normalizarCodigo(t) {
    var s = String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s.indexOf('DT') === 0) s = s.slice(2);
    return s.length === 8 ? 'DT-' + s.slice(0, 4) + '-' + s.slice(4) : null;
  }

  function mostrarAviso(nodo, tipo, texto) {
    nodo.className = 'aviso ' + tipo;
    nodo.textContent = texto;
    nodo.hidden = !texto;
  }

  async function copiar(texto, boton) {
    var original = boton.textContent;
    try { await navigator.clipboard.writeText(texto); boton.textContent = 'Copiado'; }
    catch (e) { boton.textContent = 'Selecciona y copia'; }
    setTimeout(function () { boton.textContent = original; }, 1800);
  }

  /** Línea de tiempo de estados, construida solo con texto. */
  function lineaTiempo(estados, actual, eventos) {
    var pos = estados.indexOf(actual);
    var porEstado = {};
    (eventos || []).forEach(function (e) { porEstado[e.estado] = e; });
    return el('div', { class: 'progreso' }, estados.map(function (nombre, i) {
      var clase = i < pos ? 'hecho' : i === pos ? (i === estados.length - 1 ? 'hecho' : 'actual') : 'pendiente';
      var ev = porEstado[nombre];
      return el('div', { class: 'paso ' + clase },
        el('div', { class: 'linea' },
          el('span', { class: 'punto' }, clase === 'hecho' ? icono('check') : null),
          i < estados.length - 1 ? el('span', { class: 'conector' }) : null),
        el('div', { class: 'texto' },
          el('div', { class: 'nombre', text: nombre }),
          ev ? el('div', { class: 'fecha', text: fecha(ev.fecha) }) : null,
          ev && ev.nota ? el('div', { class: 'nota', text: ev.nota }) : null));
    }));
  }

  window.DT = { llamar: llamar, el: el, poner: poner, icono: icono, fecha: fecha, hace: hace, normalizarCodigo: normalizarCodigo,
    mostrarAviso: mostrarAviso, copiar: copiar, lineaTiempo: lineaTiempo, ErrorApi: ErrorApi };
})();
