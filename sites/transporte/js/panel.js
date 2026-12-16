/* Panel del dueño (panel.html). La sesión vive en una cookie HttpOnly que
   este código no puede leer; solo pregunta al servidor si es válida. */
(function () {
  'use strict';
  var el = DT.el;
  var $ = function (id) { return document.getElementById(id); };
  var estados = [], temporizador = null;

  function pagina(ruta) { return new URL(ruta, location.href).href; }
  function enlaceCliente(codigo) { return pagina('cliente.html?codigo=' + encodeURIComponent(codigo)); }
  function enlaceConductor(codigo, token) { return pagina('conductor.html#' + codigo + '.' + token); }
  function whatsapp(numero, texto) {
    var d = String(numero || '').replace(/\D/g, '');
    if (d.length === 8) d = '503' + d;
    return 'https://wa.me/' + (d.length >= 10 ? d : '') + '?text=' + encodeURIComponent(texto);
  }

  function mostrar(seccion) {
    $('acceso').hidden = seccion !== 'acceso';
    $('panel').hidden = seccion !== 'panel';
    $('salir').hidden = seccion !== 'panel';
  }

  function sinSesion() {
    clearTimeout(temporizador);
    mostrar('acceso');
    DT.mostrarAviso($('aviso-login'), 'info', 'Tu sesión terminó. Vuelve a entrar.');
    $('clave').focus();
  }

  async function iniciar() {
    try {
      var s = await DT.llamar('sesion');
      if (!s.configurado) {
        mostrar('');
        DT.mostrarAviso($('aviso-general'), 'error',
          'El panel aún no está configurado. En Netlify agrega la variable de entorno CLAVE_ADMIN con una contraseña de 12 caracteres o más y vuelve a publicar.');
        return;
      }
      if (s.autenticado) { mostrar('panel'); cargar(); } else { mostrar('acceso'); $('clave').focus(); }
    } catch (e) {
      mostrar('');
      DT.mostrarAviso($('aviso-general'), 'error', e.message);
    }
  }

  $('form-login').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var boton = ev.target.querySelector('button');
    boton.disabled = true;
    try {
      await DT.llamar('login', { metodo: 'POST', cuerpo: { clave: $('clave').value } });
      $('clave').value = '';
      DT.mostrarAviso($('aviso-login'), '', '');
      mostrar('panel');
      cargar();
    } catch (e) {
      DT.mostrarAviso($('aviso-login'), 'error', e.message);
    } finally { boton.disabled = false; }
  });

  $('salir').addEventListener('click', async function () {
    try { await DT.llamar('logout', { metodo: 'POST', cuerpo: {} }); } catch (e) {}
    clearTimeout(temporizador);
    $('creado').hidden = true;
    mostrar('acceso');
  });

  async function cargar() {
    clearTimeout(temporizador);
    try {
      var d = await DT.llamar('viajes');
      estados = d.estados;
      pintar(d);
      DT.mostrarAviso($('aviso-panel'), '', '');
    } catch (e) {
      if (e.estado === 401) return sinSesion();
      DT.mostrarAviso($('aviso-panel'), 'error', e.message);
    }
    temporizador = setTimeout(function () {
      if (document.visibilityState === 'visible') cargar(); else temporizador = setTimeout(cargar, 30000);
    }, 30000);
  }

  function kpi(clase, num, lbl) { return el('div', { class: 'kpi ' + clase }, el('div', { class: 'num', text: String(num) }), el('div', { class: 'lbl', text: lbl })); }

  function tiempo(min) {
    if (min < 1) return 'recién';
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60);
    return h < 48 ? h + ' h' : Math.floor(h / 24) + ' d';
  }

  function pintar(d) {
    $('kpis').replaceChildren(kpi('activos', d.activos, 'Envíos activos'), kpi('fin', d.finalizados, 'Entregados'), kpi('alerta', d.en_alerta, 'Atascados'));
    var filas = d.viajes.map(fila);
    $('filas').replaceChildren.apply($('filas'), filas.length ? filas
      : [el('tr', null, el('td', { colspan: '7', class: 'vacio', text: 'Todavía no hay envíos. Registra el primero arriba.' }))]);
    $('actualizado').textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-SV', { timeStyle: 'short' }) +
      ' · se marca "atascado" tras ' + d.umbral_min + ' min sin cambios';
  }

  function fila(v) {
    var pos = estados.indexOf(v.estado_actual);
    var opciones = estados.slice(pos + 1);
    var selector = el('select', { 'aria-label': 'Nuevo estado para ' + v.codigo },
      opciones.map(function (e) { return el('option', { value: e, text: e }); }));
    var acciones = el('div', { class: 'mini' });
    if (opciones.length) {
      acciones.append(selector,
        el('button', { class: 'btn btn-azul', type: 'button', onclick: function (ev) { cambiarEstado(v.codigo, selector.value, ev.target); } }, 'Actualizar'),
        el('button', { class: 'btn btn-linea', type: 'button', onclick: function (ev) { nuevoEnlace(v, ev.target); } }, 'Enlace motorista'));
    }
    var eliminar = el('button', { class: 'btn btn-peligro', type: 'button' }, 'Eliminar');
    eliminar.addEventListener('click', function () { confirmarEliminar(v.codigo, eliminar); });
    acciones.append(eliminar);

    return el('tr', { class: v.alerta ? 'fila-alerta' : null },
      el('td', { class: 'cod', 'data-label': 'Código' }, el('a', { class: 'codlink', href: enlaceCliente(v.codigo), target: '_blank', rel: 'noopener', text: v.codigo })),
      el('td', { 'data-label': 'Cliente', text: v.cliente }),
      el('td', { 'data-label': 'Ruta', text: v.origen + ' → ' + v.destino }),
      el('td', { 'data-label': 'Motorista', text: v.conductor }),
      el('td', { 'data-label': 'Estado' }, el('span', { class: 'pill' + (v.finalizado ? ' fin' : ''), text: v.estado_actual })),
      el('td', { 'data-label': 'Sin cambios' }, v.finalizado ? '—' : v.alerta ? el('span', { class: 'pill alerta', text: 'Atascado ' + tiempo(v.minutos_inactivo) }) : tiempo(v.minutos_inactivo)),
      el('td', { 'data-label': 'Acciones' }, acciones));
  }

  async function accion(nombre, codigo, cuerpo, boton) {
    if (boton) boton.disabled = true;
    try { return await DT.llamar(nombre, { metodo: 'POST', codigo: codigo, cuerpo: cuerpo || {} }); }
    catch (e) {
      if (e.estado === 401) { sinSesion(); return null; }
      DT.mostrarAviso($('aviso-panel'), 'error', e.message);
      return null;
    } finally { if (boton) boton.disabled = false; }
  }

  async function cambiarEstado(codigo, estado, boton) {
    if (await accion('estado', codigo, { estado: estado }, boton)) cargar();
  }

  function confirmarEliminar(codigo, boton) {
    if (!boton.classList.contains('confirmar')) {
      boton.classList.add('confirmar');
      boton.textContent = '¿Eliminar ' + codigo + '?';
      setTimeout(function () { boton.classList.remove('confirmar'); boton.textContent = 'Eliminar'; }, 4000);
      return;
    }
    accion('eliminar', codigo, {}, boton).then(function (r) { if (r) cargar(); });
  }

  async function nuevoEnlace(v, boton) {
    var r = await accion('enlace-conductor', v.codigo, {}, boton);
    if (r) mostrarCreado(v, r.token_conductor, true);
  }

  function filaEnlace(titulo, url, compartir) {
    var campo = el('input', { type: 'text', readonly: true, value: url, 'aria-label': titulo });
    campo.addEventListener('focus', function () { campo.select(); });
    var copiar = el('button', { class: 'btn btn-linea btn-sm', type: 'button' }, 'Copiar');
    copiar.addEventListener('click', function () { DT.copiar(url, copiar); });
    return el('div', null,
      el('label', { text: titulo }),
      el('div', { class: 'enlace' }, campo, copiar,
        el('a', { class: 'btn btn-acento btn-sm', href: compartir, target: '_blank', rel: 'noopener' }, 'WhatsApp')));
  }

  function mostrarCreado(v, token, soloConductor) {
    var urlCliente = enlaceCliente(v.codigo);
    var urlConductor = enlaceConductor(v.codigo, token);
    var msgCliente = 'Hola, le saluda Transporte D Todo. Su envío ' + v.codigo + ' (' + v.origen + ' → ' + v.destino +
      ') ya está registrado. Puede seguirlo aquí: ' + urlCliente;
    var msgConductor = 'Viaje ' + v.codigo + ' (' + v.origen + ' → ' + v.destino + '). Abre este enlace para marcar avances y compartir tu ubicación: ' + urlConductor;
    $('creado').replaceChildren(
      el('div', { class: 'aviso ok' }, soloConductor ? 'Nuevo enlace para el motorista de ' + v.codigo + '. El anterior ya no funciona.' : 'Envío registrado.'),
      soloConductor ? null : el('div', { style: 'margin-top:14px' }, el('div', { class: 'r-codigo', text: 'CÓDIGO DEL ENVÍO' }), el('div', { class: 'codigo-grande', text: v.codigo })),
      soloConductor ? null : filaEnlace('Enlace para el cliente', urlCliente, whatsapp(v.telefono, msgCliente)),
      filaEnlace('Enlace privado del motorista', urlConductor, whatsapp('', msgConductor)),
      el('p', { class: 'ayuda', text: 'Por seguridad, el enlace del motorista solo se muestra ahora. Si se pierde, genera uno nuevo desde la tabla.' }));
    $('creado').hidden = false;
    $('creado').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('form-viaje').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var f = ev.target, boton = f.querySelector('button');
    var cuerpo = {};
    ['cliente', 'telefono', 'origen', 'destino', 'conductor', 'nota'].forEach(function (k) { cuerpo[k] = f.elements[k].value; });
    var falta = ['cliente', 'origen', 'destino', 'conductor'].filter(function (k) { return !cuerpo[k].trim(); });
    if (falta.length) { DT.mostrarAviso($('aviso-viaje'), 'error', 'Completa: ' + falta.join(', ') + '.'); return; }
    DT.mostrarAviso($('aviso-viaje'), '', '');
    boton.disabled = true;
    try {
      var r = await DT.llamar('crear-viaje', { metodo: 'POST', cuerpo: cuerpo });
      f.reset();
      mostrarCreado(r.viaje, r.token_conductor, false);
      cargar();
    } catch (e) {
      if (e.estado === 401) sinSesion(); else DT.mostrarAviso($('aviso-viaje'), 'error', e.message);
    } finally { boton.disabled = false; }
  });

  iniciar();
})();
