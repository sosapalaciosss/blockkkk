/* Rastreo público de envíos (cliente.html). */
(function () {
  'use strict';
  var el = DT.el, icono = DT.icono;
  var form = document.getElementById('buscar');
  var input = document.getElementById('codigo');
  var aviso = document.getElementById('aviso');
  var resultado = document.getElementById('resultado');
  var temporizador = null, mapa = null, marcador = null, codigoActual = null;

  function limpiarMapa() {
    if (mapa) { mapa.remove(); mapa = null; marcador = null; }
  }

  function dibujarMapa(contenedor, ubic) {
    if (!ubic) {
      limpiarMapa();
      contenedor.replaceChildren(el('div', { class: 'sin-mapa', text: 'La ubicación del camión se muestra mientras el envío va en camino.' }));
      return;
    }
    if (typeof L === 'undefined') {
      contenedor.replaceChildren(el('div', { class: 'sin-mapa', text: 'No se pudo cargar el mapa. El estado del envío sigue disponible abajo.' }));
      return;
    }
    var pos = [ubic.lat, ubic.lng];
    if (!mapa || !document.getElementById('mapa')) {
      limpiarMapa();
      var div = el('div', { id: 'mapa', role: 'img', 'aria-label': 'Mapa con la ubicación del camión' });
      contenedor.replaceChildren(div, el('div', { class: 'vivo' }, el('span', { class: 'dot-vivo' }), 'En vivo · actualizada ' + DT.hace(ubic.fecha)));
      mapa = L.map(div, { scrollWheelZoom: false }).setView(pos, 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18, attribution: '&copy; OpenStreetMap'
      }).addTo(mapa);
      marcador = L.marker(pos, { icon: L.divIcon({ className: '', html: '<div class="map-pin"></div>', iconSize: [34, 34], iconAnchor: [17, 34] }) }).addTo(mapa);
    } else {
      marcador.setLatLng(pos);
      mapa.panTo(pos);
      var vivo = contenedor.querySelector('.vivo');
      if (vivo) vivo.lastChild.textContent = 'En vivo · actualizada ' + DT.hace(ubic.fecha);
    }
  }

  function pintar(v, estados) {
    var fin = v.estado_actual === estados[estados.length - 1];
    var contMapa = resultado.querySelector('[data-mapa]');
    if (!contMapa || resultado.dataset.codigo !== v.codigo) {
      limpiarMapa();
      resultado.dataset.codigo = v.codigo;
      resultado.replaceChildren(
        el('div', { class: 'r-codigo', text: 'ENVÍO ' + v.codigo }),
        el('div', { class: 'r-ruta', 'data-ruta': '' }),
        el('div', { 'data-estado': '' }),
        el('p', { class: 'dato', 'data-dato': '' }),
        el('div', { class: 'mapa-titulo' }, icono('pin'), 'Ubicación del camión'),
        el('div', { 'data-mapa': '' }),
        el('div', { 'data-progreso': '' }));
      contMapa = resultado.querySelector('[data-mapa]');
    }
    resultado.querySelector('[data-ruta]').textContent = v.origen + ' → ' + v.destino;
    resultado.querySelector('[data-estado]').replaceChildren(
      el('span', { class: 'estado-actual' + (fin ? ' fin' : '') }, icono(fin ? 'check' : 'camion'), v.estado_actual));
    resultado.querySelector('[data-dato]').textContent =
      (v.conductor ? 'Motorista: ' + v.conductor + ' · ' : '') + 'Última actualización ' + DT.hace(v.actualizado_en);
    dibujarMapa(contMapa, v.ubicacion);
    resultado.querySelector('[data-progreso]').replaceChildren(DT.lineaTiempo(estados, v.estado_actual, v.eventos));
    resultado.hidden = false;
    return fin;
  }

  async function consultar(codigo, silencioso) {
    try {
      var d = await DT.llamar('rastreo', { codigo: codigo });
      DT.mostrarAviso(aviso, '', '');
      var fin = pintar(d.viaje, d.estados);
      programar(fin ? null : codigo);
    } catch (e) {
      if (silencioso && e.estado !== 404) return; // un fallo de red al refrescar no borra lo que se ve
      programar(null);
      resultado.hidden = true;
      limpiarMapa();
      DT.mostrarAviso(aviso, 'error', e.message);
    }
  }

  function programar(codigo) {
    clearTimeout(temporizador);
    if (!codigo) return;
    temporizador = setTimeout(function () {
      if (document.visibilityState === 'visible') consultar(codigo, true); else programar(codigo);
    }, 30000);
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var codigo = DT.normalizarCodigo(input.value);
    if (!codigo) {
      DT.mostrarAviso(aviso, 'error', 'El código tiene este formato: DT-XXXX-XXXX. Revisa que esté completo.');
      return;
    }
    input.value = codigo;
    codigoActual = codigo;
    history.replaceState(null, '', '?codigo=' + encodeURIComponent(codigo));
    consultar(codigo, false);
  });

  var inicial = DT.normalizarCodigo(new URLSearchParams(location.search).get('codigo'));
  if (inicial) { input.value = inicial; codigoActual = inicial; consultar(inicial, false); }
})();
