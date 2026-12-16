/* Vista del motorista (conductor.html).
   El enlace trae el código y un token privado en el fragmento (#DT-XXXX-XXXX.token).
   El fragmento nunca viaja al servidor ni aparece en los registros; al abrir la
   página se guarda en este teléfono y se borra de la barra de direcciones. */
(function () {
  'use strict';
  var el = DT.el, icono = DT.icono;
  var aviso = document.getElementById('aviso');
  var cont = document.getElementById('viaje');
  var LLAVE = 'dt_conductor';
  var cred = null, estados = [], viaje = null;
  var vigilancia = null, ultimoEnvio = 0, bloqueoPantalla = null;

  function leerCredencial() {
    var h = decodeURIComponent(location.hash.replace(/^#/, ''));
    var punto = h.indexOf('.');
    if (punto > 0) {
      var c = { codigo: DT.normalizarCodigo(h.slice(0, punto)), token: h.slice(punto + 1) };
      if (c.codigo && /^[A-Za-z0-9_-]{20,100}$/.test(c.token)) {
        try { localStorage.setItem(LLAVE, JSON.stringify(c)); } catch (e) { /* modo privado */ }
        history.replaceState(null, '', location.pathname);
        return c;
      }
    }
    try { return JSON.parse(localStorage.getItem(LLAVE) || 'null'); } catch (e) { return null; }
  }
  function olvidar() { try { localStorage.removeItem(LLAVE); } catch (e) {} }

  function falloAcceso(msg) {
    detenerUbicacion();
    olvidar();
    cont.hidden = true;
    DT.mostrarAviso(aviso, 'error', msg);
  }

  async function cargar() {
    try {
      var d = await DT.llamar('conductor', { codigo: cred.codigo, token: cred.token });
      viaje = d.viaje; estados = d.estados;
      pintar();
    } catch (e) {
      if (e.estado === 401) falloAcceso(e.message); else DT.mostrarAviso(aviso, 'error', e.message);
    }
  }

  function siguiente() {
    var i = estados.indexOf(viaje.estado_actual);
    return i >= 0 && i < estados.length - 1 ? estados[i + 1] : null;
  }

  function pintar() {
    var sig = siguiente();
    var nota = el('textarea', { id: 'nota', maxlength: '200', placeholder: 'Ej.: Salí de bodega, carga completa' });
    var boton = el('button', { class: 'boton-grande', type: 'button', onclick: function () { avanzar(sig, nota.value, boton); } },
      sig ? 'Marcar: ' + sig : 'Viaje completado');
    if (!sig) boton.disabled = true;

    cont.replaceChildren(
      el('div', { class: 'card' },
        el('div', { class: 'r-codigo', text: 'VIAJE ' + viaje.codigo }),
        el('div', { class: 'r-ruta', text: viaje.origen + ' → ' + viaje.destino }),
        el('p', { class: 'dato', text: 'Cliente: ' + viaje.cliente }),
        el('div', { style: 'margin-top:12px' }, el('span', { class: 'estado-actual' + (sig ? '' : ' fin') }, icono(sig ? 'camion' : 'check'), viaje.estado_actual)),
        DT.lineaTiempo(estados, viaje.estado_actual, viaje.eventos),
        sig ? [el('label', { for: 'nota', text: 'Nota para el cliente (opcional)' }), nota, boton]
            : el('div', { class: 'completado', text: '¡Viaje completado! Gracias.' }),
        sig ? seccionUbicacion() : null));
    cont.hidden = false;
    if (!sig) { detenerUbicacion(); olvidar(); }
  }

  function seccionUbicacion() {
    var activa = vigilancia !== null;
    if (viaje.usa_app && !activa) {
      var ultima = viaje.app_recibido_en;
      return el('div', { style: 'margin-top:20px;border-top:1px solid var(--borde);padding-top:16px' },
        el('div', { class: 'aviso ' + (ultima && Date.now() - Date.parse(ultima) < 15 * 60000 ? 'ok' : 'info'),
          text: ultima ? 'La app Traccar Client está enviando tu ubicación. Última señal ' + DT.hace(ultima) + '.'
                       : 'Tu ubicación la envía la app Traccar Client. Ábrela y enciende el servicio.' }),
        el('button', { class: 'btn btn-linea', type: 'button', style: 'width:100%;margin-top:12px;white-space:normal;line-height:1.3',
          onclick: function () { iniciarUbicacion(); pintar(); } }, '¿La app no funciona? Compartir desde aquí'));
    }
    var estado = el('div', { class: 'ubic-estado', id: 'ubic-estado',
      text: activa ? 'Compartiendo ubicación. Deja esta página abierta.' : 'El cliente verá dónde va su carga mientras compartes tu ubicación.' });
    var boton = el('button', { class: 'boton-ubic' + (activa ? ' activo' : ''), type: 'button',
      onclick: function () { if (vigilancia === null) iniciarUbicacion(); else detenerUbicacion(); pintar(); } },
      activa ? 'Dejar de compartir ubicación' : 'Compartir mi ubicación');
    return el('div', { style: 'margin-top:20px;border-top:1px solid var(--borde);padding-top:16px' }, boton, estado);
  }

  async function avanzar(estado, nota, boton) {
    boton.disabled = true;
    try {
      var d = await DT.llamar('conductor-estado', { metodo: 'POST', codigo: cred.codigo, token: cred.token, cuerpo: { estado: estado, nota: nota } });
      viaje = d.viaje;
      DT.mostrarAviso(aviso, 'ok', 'Listo: el viaje quedó en "' + estado + '".');
      if (estado === estados[estados.length - 1]) detenerUbicacion();
      else if (estado === 'En ruta' && vigilancia === null && !viaje.usa_app) iniciarUbicacion();
      pintar();
    } catch (e) {
      boton.disabled = false;
      if (e.estado === 401) falloAcceso(e.message); else DT.mostrarAviso(aviso, 'error', e.message);
    }
  }

  function textoUbic(t) { var n = document.getElementById('ubic-estado'); if (n) n.textContent = t; }

  function iniciarUbicacion() {
    if (!('geolocation' in navigator)) { DT.mostrarAviso(aviso, 'error', 'Este teléfono no permite compartir la ubicación.'); return; }
    vigilancia = navigator.geolocation.watchPosition(function (p) {
      if (Date.now() - ultimoEnvio < 30000) return;
      ultimoEnvio = Date.now();
      DT.llamar('conductor-ubicacion', { metodo: 'POST', codigo: cred.codigo, token: cred.token,
        cuerpo: { lat: p.coords.latitude, lng: p.coords.longitude, precision: p.coords.accuracy } })
        .then(function () { textoUbic('Ubicación enviada (' + new Date().toLocaleTimeString('es-SV', { timeStyle: 'short' }) + '). Deja esta página abierta.'); })
        .catch(function (e) { if (e.estado === 401) falloAcceso(e.message); else textoUbic('Sin conexión; se reintentará en unos segundos.'); });
    }, function (err) {
      detenerUbicacion();
      DT.mostrarAviso(aviso, 'error', err.code === 1
        ? 'Permiso de ubicación denegado. Actívalo en los ajustes del navegador para este sitio.'
        : 'No se pudo obtener la ubicación. Revisa que el GPS esté encendido.');
      if (viaje) pintar();
    }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
    if ('wakeLock' in navigator) navigator.wakeLock.request('screen').then(function (b) { bloqueoPantalla = b; }).catch(function () {});
  }

  function detenerUbicacion() {
    if (vigilancia !== null) navigator.geolocation.clearWatch(vigilancia);
    vigilancia = null; ultimoEnvio = 0;
    if (bloqueoPantalla) { bloqueoPantalla.release().catch(function () {}); bloqueoPantalla = null; }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && vigilancia !== null && 'wakeLock' in navigator && !bloqueoPantalla) {
      navigator.wakeLock.request('screen').then(function (b) { bloqueoPantalla = b; }).catch(function () {});
    }
  });

  cred = leerCredencial();
  if (!cred || !cred.codigo) {
    DT.mostrarAviso(aviso, 'error', 'Abre esta página desde el enlace que te envió la oficina por WhatsApp.');
  } else {
    cargar();
  }
})();
