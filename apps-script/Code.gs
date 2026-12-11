/**
 * API de "Planes" sobre Google Sheets.
 * Despliegue: Implementar > Gestionar implementaciones > editar > Nueva versión
 *   Ejecutar como: Yo · Quién tiene acceso: Cualquier usuario
 */
const SHEET_ID = '1wCANuHk3XOe82WimgyrtTbhEKKKeaomsKRY_aTmf4h0';
const HOJA = 'Planes';
const H_USU = 'Usuarios';      // nombre | codigo_hash | reclamado | anadido_por | creado | codigo (visible para el admin)
const H_NOT = 'Notas';         // id | plan_id | autor | para (uno o varios, uno por línea) | texto | fecha | leida_por
const H_VAL = 'Valoraciones';  // plan_id | usuario | puntos | fecha
const H_REG = 'Registro';      // fecha | usuario | accion | plan_id | plan | detalle
const H_AVI = 'Avisos';
const H_DIS = 'Dispositivos';  // token | usuario | plataforma | creado | ultimo
const FCM_PROYECTO = 'planes-d1599';
const WEB_URL = 'https://yurinietofaus2-commits.github.io/planes/';        // id | plan_id | quien | para (uno por línea) | fecha | leido_por
const CLAVE = 'TU_CLAVE'; // la real está solo en el proyecto de Apps Script
const COLS = ['id', 'titulo', 'descripcion', 'links', 'fecha', 'presupuesto', 'total', 'actualizado', 'participantes', 'parking', 'fecha_fin'];
const TZ = 'Europe/Madrid';

function doGet(e) {
  return responder(e && e.parameter ? e.parameter : {});
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) {}
  return responder(body);
}

function responder(p) {
  try {
    if (String(p.clave || '') !== CLAVE) return salida({ ok: false, error: 'clave' });
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const hoja = ss.getSheetByName(HOJA);
    const accion = p.action || 'list';
    const yo = quienSoy(ss, p);

    if (accion === 'list') {
      return salida({
        ok: true,
        planes: leer(hoja),
        usuarios: usuarios(ss).map(u => ({ nombre: u.nombre, reclamado: !!(u.hash || u.codigo) })),
        yo: yo,
        sesionInvalida: !!(p.usuario && !yo),
        notas: yo ? notasVisibles(ss, yo) : [],
        valoraciones: resumenValoraciones(ss, yo),
        avisos: yo ? avisosPendientes(ss, yo) : []
      });
    }
    if (accion === 'login') {
      return yo ? salida({ ok: true, yo: yo }) : salida({ ok: false, error: 'codigo' });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    let res = null;
    try {
      res = ejecutar(accion, p, ss, hoja, yo);
    } finally {
      lock.releaseLock();
    }
    try { enviarCola(ss); } catch (e) { console.error('push', e); }   // los avisos se envían ya sin bloquear la hoja
    return res || salida({ ok: false, error: 'accion desconocida' });
  } catch (err) {
    return salida({ ok: false, error: String(err) });
  }
}

function ejecutar(accion, p, ss, hoja, yo) {
  {
    {
      if (accion === 'subscribe') return yo ? salida(suscribir(ss, String(p.token || ''), yo, String(p.plataforma || ''))) : salida({ ok: false, error: 'sesion' });
      if (accion === 'unsubscribe') return salida(desuscribir(ss, String(p.token || '')));
      if (accion === 'save') return salida({ ok: true, plan: guardar(hoja, p.plan || {}, ss, yo) });
      if (accion === 'delete') { borrar(ss, hoja, String(p.id || ''), yo); return salida({ ok: true }); }
      if (accion === 'view') return salida(registrarVistas(ss, hoja, p.ids, yo));
      if (accion === 'claim') return salida(reclamar(ss, String(p.nombre || '')));
      if (accion === 'addUser') return yo ? salida(anadirUsuario(ss, String(p.nombre || ''), yo)) : salida({ ok: false, error: 'sesion' });
      if (accion === 'saveNota') return yo ? salida(guardarNota(ss, hoja, p, yo)) : salida({ ok: false, error: 'sesion' });
      if (accion === 'markRead') return yo ? salida(marcarLeidas(ss, p.ids, yo)) : salida({ ok: false, error: 'sesion' });
      if (accion === 'deleteNota') return yo ? salida(borrarNota(ss, String(p.id || ''), yo)) : salida({ ok: false, error: 'sesion' });
      if (accion === 'join' || accion === 'leave') return yo ? salida(apuntar(ss, hoja, String(p.planId || ''), yo, accion === 'join')) : salida({ ok: false, error: 'sesion' });
      if (accion === 'rate') return yo ? salida(valorar(ss, hoja, String(p.planId || ''), p.puntos, yo)) : salida({ ok: false, error: 'sesion' });
    }
  }
  return null;
}

function salida(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

const ahoraTxt = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
const hoyTxt = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
const esFecha = f => /^\d{4}-\d{2}-\d{2}$/.test(f || '');
// último día del plan: fecha_fin (col 11) si es posterior a fecha (col 5)
function ultimoDia(hoja, fila) {
  const v = hoja.getRange(fila, 5, 1, 7).getDisplayValues()[0];
  return esFecha(v[6]) && v[6] > v[0] ? v[6] : v[0];
}
const nuevoId = () => Utilities.getUuid().slice(0, 8) + Date.now().toString(36);

function filasDe(sh, ncols) {
  const n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, ncols).getDisplayValues();
}

/* ---------- usuarios ---------- */
const limpiaCodigo = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function hashCodigo(c) {
  const limpio = limpiaCodigo(c);
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'planes:' + limpio, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(d);
}

function generarCodigo() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 8; i++) c += abc[Math.floor(Math.random() * abc.length)];
  return c;
}

function usuarios(ss) {
  return filasDe(ss.getSheetByName(H_USU), 6)
    .map((f, i) => ({ fila: i + 2, nombre: f[0].trim(), hash: f[1], codigo: limpiaCodigo(f[5]) }))
    .filter(u => u.nombre);
}

function buscarUsuario(ss, nombre) {
  const n = String(nombre || '').trim().toLowerCase();
  return usuarios(ss).find(u => u.nombre.toLowerCase() === n) || null;
}

function quienSoy(ss, p) {
  if (!p.usuario || !p.codigo) return null;
  const u = buscarUsuario(ss, p.usuario);
  if (!u) return null;
  const limpio = limpiaCodigo(p.codigo);
  if (!limpio) return null;
  if (u.codigo && u.codigo === limpio) return u.nombre;          // código visible (o puesto a mano por el admin)
  if (u.hash && u.hash === hashCodigo(limpio)) {
    // usuarios anteriores a la columna visible: se guarda su código la primera vez que entran
    if (!u.codigo) ss.getSheetByName(H_USU).getRange(u.fila, 6).setNumberFormat('@').setValue(limpio);
    return u.nombre;
  }
  return null;
}

function reclamar(ss, nombre) {
  const u = buscarUsuario(ss, nombre);
  if (!u) return { ok: false, error: 'no_existe' };
  if (u.hash || u.codigo) return { ok: false, error: 'ocupado' };
  const codigo = generarCodigo();
  const sh = ss.getSheetByName(H_USU);
  sh.getRange(u.fila, 2, 1, 2).setValues([[hashCodigo(codigo), ahoraTxt()]]);
  sh.getRange(u.fila, 6).setNumberFormat('@').setValue(codigo);
  return { ok: true, yo: u.nombre, codigo: codigo };
}

function anadirUsuario(ss, nombre, yo) {
  nombre = nombre.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!nombre) return { ok: false, error: 'vacio' };
  if (buscarUsuario(ss, nombre)) return { ok: false, error: 'existe' };
  const sh = ss.getSheetByName(H_USU);
  const fila = sh.getLastRow() + 1;
  sh.getRange(fila, 1, 1, 6).setNumberFormat('@').setValues([[nombre, '', '', yo, hoyTxt(), '']]);
  return { ok: true, nombre: nombre };
}

/* ---------- notas privadas ---------- */
const listaPara = t => String(t || '').split('\n').map(x => x.trim()).filter(Boolean);

function notasVisibles(ss, yo) {
  const y = yo.toLowerCase();
  return filasDe(ss.getSheetByName(H_NOT), 7)
    .filter(f => f[0] && (f[2].toLowerCase() === y || listaPara(f[3]).some(n => n.toLowerCase() === y)))
    .map(f => ({
      id: f[0], planId: f[1], autor: f[2], para: listaPara(f[3]), texto: f[4], fecha: f[5],
      leida: f[2].toLowerCase() === y || listaPara(f[6]).some(n => n.toLowerCase() === y)
    }));
}

// marca como leídas notas y avisos (los ids son únicos entre ambas hojas)
function marcarLeidas(ss, ids, yo) {
  const quiero = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  const y = yo.toLowerCase();
  let n = 0;
  [[ss.getSheetByName(H_NOT), 3, 7], [hojaAvisos(ss), 3, 6]].forEach(([sh, colPara, colLeida]) => {
    filasDe(sh, colLeida).forEach((f, i) => {
      if (!quiero.has(f[0])) return;
      if (!listaPara(f[colPara]).some(x => x.toLowerCase() === y)) return;   // solo destinatarios
      const leidas = listaPara(f[colLeida - 1]);
      if (leidas.some(x => x.toLowerCase() === y)) return;
      leidas.push(yo);
      sh.getRange(i + 2, colLeida).setNumberFormat('@').setValue(leidas.join('\n'));
      n++;
    });
  });
  return { ok: true, marcadas: n };
}

/* ---------- apuntarse ---------- */
function hojaAvisos(ss) {
  let sh = ss.getSheetByName(H_AVI);
  if (!sh) {
    sh = ss.insertSheet(H_AVI);
    sh.getRange(1, 1, 1, 6).setValues([['id', 'plan_id', 'quien', 'para', 'fecha', 'leido_por']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function avisosPendientes(ss, yo) {
  const y = yo.toLowerCase();
  return filasDe(hojaAvisos(ss), 6)
    .filter(f => f[0] && listaPara(f[3]).some(n => n.toLowerCase() === y) && !listaPara(f[5]).some(n => n.toLowerCase() === y))
    .map(f => ({ id: f[0], tipo: 'apunte', planId: f[1], quien: f[2], fecha: f[4], leida: false }));
}

// añade o quita SOLO al usuario identificado de los participantes; no toca el resto del plan
function apuntar(ss, hoja, planId, yo, voy) {
  const fila = buscarFila(hoja, planId);
  if (!fila) return { ok: false, error: 'plan' };
  const fecha = ultimoDia(hoja, fila);
  if (esFecha(fecha) && fecha < hoyTxt()) return { ok: false, error: 'pasado' };
  const celda = hoja.getRange(fila, 9);
  const lista = listaPara(celda.getDisplayValue());
  const y = yo.toLowerCase();
  const esta = lista.some(n => n.toLowerCase() === y);
  const avisos = hojaAvisos(ss);
  if (voy && !esta) {
    const otros = lista.filter(n => n.toLowerCase() !== y);
    lista.push(yo);
    celda.setNumberFormat('@').setValue(lista.join('\n'));
    if (otros.length) {
      avisos.getRange(avisos.getLastRow() + 1, 1, 1, 6).setNumberFormat('@')
        .setValues([[nuevoId(), planId, yo, otros.join('\n'), ahoraTxt(), '']]);
      const titulo = hoja.getRange(fila, 2).getDisplayValue() || 'un plan';
      encolar(otros, '🙋 ' + yo + ' se apunta a ' + titulo, lista.length === 2 ? 'Ya sois 2' : 'Ya vais ' + lista.length, planId, 'apunte-' + planId);
    }
  } else if (!voy && esta) {
    celda.setNumberFormat('@').setValue(lista.filter(n => n.toLowerCase() !== y).join('\n'));
    // si se desapunta, retira sus avisos de ese plan
    const filas = filasDe(avisos, 3);
    for (let i = filas.length - 1; i >= 0; i--) {
      if (filas[i][1] === planId && filas[i][2].toLowerCase() === y) avisos.deleteRow(i + 2);
    }
  }
  return { ok: true, plan: filaAPlan(hoja.getRange(fila, 1, 1, COLS.length).getDisplayValues()[0]) };
}

function guardarNota(ss, hoja, p, yo) {
  const planId = String(p.planId || '');
  const texto = String(p.texto || '').trim().slice(0, 2000);
  const pedidos = Array.isArray(p.para) ? p.para : listaPara(p.para);
  const para = [];
  for (const n of pedidos) {
    const u = buscarUsuario(ss, n);
    if (!u) return { ok: false, error: 'destinatario' };
    if (u.nombre.toLowerCase() !== yo.toLowerCase() && para.indexOf(u.nombre) < 0) para.push(u.nombre);
  }
  if (!texto) return { ok: false, error: 'vacio' };
  if (!buscarFila(hoja, planId)) return { ok: false, error: 'plan' };
  const nota = { id: nuevoId(), planId: planId, autor: yo, para: para, texto: texto, fecha: ahoraTxt() };
  const sh = ss.getSheetByName(H_NOT);
  sh.getRange(sh.getLastRow() + 1, 1, 1, 6).setNumberFormat('@')
    .setValues([[nota.id, nota.planId, nota.autor, para.join('\n'), nota.texto, nota.fecha]]);
  nota.leida = true;
  if (para.length) {
    const titulo = hoja.getRange(buscarFila(hoja, planId), 2).getDisplayValue() || 'un plan';
    encolar(para, '🔒 Nota privada de ' + yo, 'En «' + titulo + '». Ábrela para leerla.', planId, 'nota-' + nota.id);
  }
  return { ok: true, nota: nota };
}

function borrarNota(ss, id, yo) {
  const sh = ss.getSheetByName(H_NOT);
  const filas = filasDe(sh, 6);
  for (let i = 0; i < filas.length; i++) {
    if (filas[i][0] === id) {
      if (filas[i][2].toLowerCase() !== yo.toLowerCase()) return { ok: false, error: 'permiso' };
      sh.deleteRow(i + 2);
      return { ok: true };
    }
  }
  return { ok: true };
}

/* ---------- valoraciones ---------- */
function resumenValoraciones(ss, yo) {
  const res = {};
  const y = yo ? yo.toLowerCase() : null;
  filasDe(ss.getSheetByName(H_VAL), 4).forEach(f => {
    const pts = Number(f[2]);
    if (!f[0] || !(pts >= 1 && pts <= 10)) return;
    const r = res[f[0]] || (res[f[0]] = { suma: 0, n: 0, mio: null, votantes: [] });
    r.suma += pts; r.n++;
    r.votantes.push(f[1]);
    if (y && f[1].toLowerCase() === y) r.mio = pts;
  });
  Object.keys(res).forEach(k => {
    res[k].media = Math.round(res[k].suma / res[k].n * 10) / 10;
    delete res[k].suma;
  });
  return res;
}

function valorar(ss, hoja, planId, puntos, yo) {
  const pts = Math.round(Number(puntos));
  if (!(pts >= 1 && pts <= 10)) return { ok: false, error: 'puntos' };
  const fila = buscarFila(hoja, planId);
  if (!fila) return { ok: false, error: 'plan' };
  const fecha = ultimoDia(hoja, fila);
  if (!esFecha(fecha) || fecha >= hoyTxt()) return { ok: false, error: 'no_pasado' };
  const apuntados = listaPara(hoja.getRange(fila, 9).getDisplayValue()).map(n => n.toLowerCase());
  if (apuntados.indexOf(yo.toLowerCase()) < 0) return { ok: false, error: 'no_apuntado' };
  const sh = ss.getSheetByName(H_VAL);
  const filas = filasDe(sh, 4);
  const y = yo.toLowerCase();
  let destino = 0;
  for (let i = 0; i < filas.length; i++) {
    if (filas[i][0] === planId && filas[i][1].toLowerCase() === y) { destino = i + 2; break; }
  }
  if (!destino) destino = sh.getLastRow() + 1;
  sh.getRange(destino, 1, 1, 2).setNumberFormat('@');
  sh.getRange(destino, 1, 1, 4).setValues([[planId, yo, pts, ahoraTxt()]]);
  return { ok: true, resumen: resumenValoraciones(ss, yo)[planId] || null };
}

/* ---------- planes: lectura ---------- */
function leer(hoja) {
  return filasDe(hoja, COLS.length).filter(f => f[0]).map(filaAPlan);
}

function filaAPlan(f) {
  return {
    id: f[0],
    titulo: f[1],
    descripcion: f[2],
    links: f[3] ? f[3].split('\n').map(s => s.trim()).filter(Boolean) : [],
    fecha: f[4],
    presupuesto: textoAPresupuesto(f[5]),
    actualizado: f[7],
    participantes: f[8] ? f[8].split('\n').map(s => s.trim()).filter(Boolean) : [],
    parking: f[9] || '',
    fechaFin: esFecha(f[10]) && f[10] > f[4] ? f[10] : ''
  };
}

// "Gasolina: 30\nActividad: 25.5"  <->  [{concepto, importe}]
function textoAPresupuesto(t) {
  if (!t) return [];
  return t.split('\n').map(l => {
    const i = l.lastIndexOf(':');
    if (i < 0) return { concepto: l.trim(), importe: null };
    const v = l.slice(i + 1).trim().replace(',', '.');
    return { concepto: l.slice(0, i).trim(), importe: v === '' ? null : Number(v) };
  }).filter(x => x.concepto);
}

function presupuestoATexto(arr) {
  return (arr || [])
    .filter(x => x && String(x.concepto || '').trim())
    .map(x => String(x.concepto).replace(/\n/g, ' ').trim() + ': ' +
      (x.importe === null || x.importe === '' || isNaN(Number(x.importe)) ? '' : Number(x.importe)))
    .join('\n');
}

/* ---------- planes: escritura ---------- */
function guardar(hoja, plan, ss, yo) {
  const id = plan.id ? String(plan.id) : nuevoId();
  const filaPrev = plan.id ? buscarFila(hoja, id) : 0;
  const antes = filaPrev ? filaAPlan(hoja.getRange(filaPrev, 1, 1, COLS.length).getDisplayValues()[0]) : null;
  const presupuesto = (plan.presupuesto || []).filter(x => x && String(x.concepto || '').trim());
  const total = presupuesto.reduce((s, x) => s + (Number(x.importe) || 0), 0);
  const fecha = esFecha(plan.fecha) ? plan.fecha : '';
  const fechaFin = fecha && esFecha(plan.fechaFin) && plan.fechaFin > fecha ? plan.fechaFin : '';
  const fila = [
    id,
    String(plan.titulo || '').trim(),
    String(plan.descripcion || '').trim(),
    (plan.links || []).map(s => String(s).trim()).filter(Boolean).join('\n'),
    fecha,
    presupuestoATexto(presupuesto),
    presupuesto.length ? total : '',
    ahoraTxt(),
    (plan.participantes || []).map(s => String(s).replace(/\n/g, ' ').trim()).filter(Boolean).join('\n'),
    String(plan.parking || '').replace(/\n/g, ' ').trim(),
    fechaFin
  ];

  const r = buscarFila(hoja, id);
  const destino = r ? r : hoja.getLastRow() + 1;
  const rango = hoja.getRange(destino, 1, 1, COLS.length);
  rango.setNumberFormat('@');
  hoja.getRange(destino, 7).setNumberFormat('#,##0.00 "€"');
  rango.setValues([fila]);
  const despues = filaAPlan(hoja.getRange(destino, 1, 1, COLS.length).getDisplayValues()[0]);
  if (ss) {
    const quien = yo || 'Alguien';
    const titulo = despues.titulo || 'Plan sin título';
    if (!antes) {
      registrar(ss, yo, 'creó', id, despues.titulo, '');
      const todos = usuarios(ss).map(u => u.nombre).filter(n => !yo || n.toLowerCase() !== yo.toLowerCase());
      encolar(todos, '🆕 Nuevo plan: ' + titulo, quien + ' lo ha creado' + (despues.fecha ? ' para el ' + fechaBonita(despues.fecha) : '') + '. ¿Te apuntas?', id, 'nuevo-' + id);
    } else {
      const cambios = diferencias(antes, despues);
      if (cambios) registrar(ss, yo, 'editó', id, despues.titulo, cambios);
      if (antes.fecha !== despues.fecha || antes.fechaFin !== despues.fechaFin) {
        const dest = despues.participantes.filter(n => !yo || n.toLowerCase() !== yo.toLowerCase());
        const cuando = despues.fecha
          ? 'Ahora es el ' + fechaBonita(despues.fecha) + (despues.fechaFin ? ' – ' + fechaBonita(despues.fechaFin) : '')
          : 'Ahora está sin fecha';
        encolar(dest, '📅 Cambio de fecha: ' + titulo, cuando + ' (lo ha cambiado ' + quien + ')', id, 'fecha-' + id);
      }
    }
  }
  return despues;
}

function borrar(ss, hoja, id, yo) {
  const r = buscarFila(hoja, id);
  if (r) {
    const plan = filaAPlan(hoja.getRange(r, 1, 1, COLS.length).getDisplayValues()[0]);
    hoja.deleteRow(r);
    registrar(ss, yo, 'borró', id, plan.titulo, [plan.fecha, plan.participantes.join(', ')].filter(Boolean).join(' · '));
  }
  // limpia notas y valoraciones del plan borrado
  [[H_NOT, 1, 6], [H_VAL, 0, 4], [H_AVI, 1, 6]].forEach(([nombre, col, ncols]) => {
    const sh = nombre === H_AVI ? hojaAvisos(ss) : ss.getSheetByName(nombre);
    const filas = filasDe(sh, ncols);
    for (let i = filas.length - 1; i >= 0; i--) if (filas[i][col] === id) sh.deleteRow(i + 2);
  });
}

function buscarFila(hoja, id) {
  const n = hoja.getLastRow();
  if (n < 2 || !id) return 0;
  const ids = hoja.getRange(2, 1, n - 1, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) if (ids[i][0] === id) return i + 2;
  return 0;
}

/* ---------- registro: tarjetas abiertas y cambios en planes ---------- */
function hojaRegistro(ss) {
  let sh = ss.getSheetByName(H_REG);
  if (!sh) {
    sh = ss.insertSheet(H_REG);
    sh.getRange(1, 1, 1, 6).setValues([['fecha', 'usuario', 'accion', 'plan_id', 'plan', 'detalle']]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 130); sh.setColumnWidth(5, 220); sh.setColumnWidth(6, 420);
  }
  return sh;
}

function registrar(ss, yo, accion, planId, titulo, detalle) {
  registrarFilas(ss, [[ahoraTxt(), yo || 'anónimo', accion, planId, titulo || '(sin título)', detalle || '']]);
}

function registrarFilas(ss, filas) {
  if (!filas.length) return;
  const sh = hojaRegistro(ss);
  limpiarRegistro(sh);
  sh.getRange(sh.getLastRow() + 1, 1, filas.length, 6).setNumberFormat('@').setValues(filas);
}

// borra las filas de más de 3 meses (las filas van en orden de fecha)
const DIAS_REGISTRO = 90;
function limpiarRegistro(sh) {
  const n = sh.getLastRow();
  if (n < 2) return;
  const corte = Utilities.formatDate(new Date(Date.now() - DIAS_REGISTRO * 86400000), TZ, 'yyyy-MM-dd');
  const primera = String(sh.getRange(2, 1).getDisplayValue()).slice(0, 10);
  if (!primera || primera >= corte) return;          // lo normal: no hay nada viejo, una sola lectura
  const fechas = sh.getRange(2, 1, n - 1, 1).getDisplayValues();
  let k = 0;
  while (k < fechas.length && fechas[k][0] && String(fechas[k][0]).slice(0, 10) < corte) k++;
  if (k) sh.deleteRows(2, k);
}

function registrarVistas(ss, hoja, ids, yo) {
  const quiero = (Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean).slice(0, 50);
  if (!quiero.length) return { ok: true };
  const titulos = {};
  filasDe(hoja, 2).forEach(f => { titulos[f[0]] = f[1]; });
  const ahora = ahoraTxt();
  registrarFilas(ss, quiero.filter(id => id in titulos)
    .map(id => [ahora, yo || 'anónimo', 'abrió', id, titulos[id] || '(sin título)', '']));
  return { ok: true };
}

function diferencias(a, b) {
  const corto = t => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t ? (t.length > 60 ? t.slice(0, 57) + '…' : t) : '(vacío)'; };
  const lista = (nombre, x, y) => {
    const mas = y.filter(v => x.indexOf(v) < 0), menos = x.filter(v => y.indexOf(v) < 0);
    if (!mas.length && !menos.length) return null;
    return nombre + ': ' + mas.map(v => '+' + corto(v)).concat(menos.map(v => '−' + corto(v))).join(' ');
  };
  const cambio = (nombre, x, y) => String(x || '') === String(y || '') ? null : nombre + ': ' + corto(x) + ' → ' + corto(y);
  const total = arr => arr.reduce((s, g) => s + (Number(g.importe) || 0), 0);
  const presA = presupuestoATexto(a.presupuesto), presB = presupuestoATexto(b.presupuesto);
  return [
    cambio('título', a.titulo, b.titulo),
    cambio('fecha', a.fecha, b.fecha),
    cambio('hasta', a.fechaFin, b.fechaFin),
    String(a.descripcion || '') === String(b.descripcion || '') ? null : 'descripción editada',
    lista('participantes', a.participantes, b.participantes),
    cambio('parking', a.parking, b.parking),
    lista('enlaces', a.links, b.links),
    presA === presB ? null : 'presupuesto: ' + total(a.presupuesto) + ' € → ' + total(b.presupuesto) + ' €'
  ].filter(Boolean).join(' · ');
}

/* ---------- avisos en el móvil (Firebase Cloud Messaging) ---------- */
function hojaDispositivos(ss) {
  let sh = ss.getSheetByName(H_DIS);
  if (!sh) {
    sh = ss.insertSheet(H_DIS);
    sh.getRange(1, 1, 1, 5).setValues([['token', 'usuario', 'plataforma', 'creado', 'ultimo']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function suscribir(ss, token, yo, plataforma) {
  if (!token || token.length < 20) return { ok: false, error: 'token' };
  const sh = hojaDispositivos(ss);
  const filas = filasDe(sh, 5);
  const i = filas.findIndex(f => f[0] === token);
  if (i >= 0) {
    sh.getRange(i + 2, 2, 1, 4).setNumberFormat('@').setValues([[yo, plataforma || filas[i][2], filas[i][3], ahoraTxt()]]);
  } else {
    sh.getRange(sh.getLastRow() + 1, 1, 1, 5).setNumberFormat('@').setValues([[token, yo, plataforma, ahoraTxt(), ahoraTxt()]]);
  }
  return { ok: true };
}

function desuscribir(ss, token) {
  if (!token) return { ok: true };
  const sh = hojaDispositivos(ss);
  const filas = filasDe(sh, 1);
  for (let i = filas.length - 1; i >= 0; i--) if (filas[i][0] === token) sh.deleteRow(i + 2);
  return { ok: true };
}

const fechaBonita = f => {
  if (!esFecha(f)) return f;
  const d = new Date(f + 'T12:00:00');
  return Utilities.formatDate(d, TZ, 'd') + ' de ' + ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'][d.getMonth()];
};

let COLA = [];
function encolar(nombres, titulo, cuerpo, planId, tag) {
  const vistos = {};
  (nombres || []).forEach(n => { n = String(n || '').trim(); if (n && !vistos[n.toLowerCase()]) { vistos[n.toLowerCase()] = 1; COLA.push({ n: n, titulo: titulo, cuerpo: cuerpo, planId: planId, tag: tag }); } });
}

function enviarCola(ss) {
  if (!COLA.length) return { enviados: 0 };
  const cola = COLA; COLA = [];
  const disp = filasDe(hojaDispositivos(ss), 2).filter(f => f[0]);
  const reqs = [], tokens = [];
  const oauth = ScriptApp.getOAuthToken();
  cola.forEach(a => {
    disp.filter(d => d[1].toLowerCase() === a.n.toLowerCase()).forEach(d => {
      tokens.push(d[0]);
      reqs.push({
        url: 'https://fcm.googleapis.com/v1/projects/' + FCM_PROYECTO + '/messages:send',
        method: 'post',
        contentType: 'application/json',
        muteHttpExceptions: true,
        headers: { Authorization: 'Bearer ' + oauth, 'x-goog-user-project': FCM_PROYECTO },
        payload: JSON.stringify({ message: {
          token: d[0],
          data: { titulo: a.titulo, cuerpo: a.cuerpo, url: WEB_URL + (a.planId ? '?plan=' + encodeURIComponent(a.planId) : ''), tag: a.tag || '' },
          webpush: { headers: { Urgency: 'high', TTL: '86400' } }
        } })
      });
    });
  });
  if (!reqs.length) return { enviados: 0 };
  const resps = UrlFetchApp.fetchAll(reqs);
  const caducados = [];
  let ok = 0;
  resps.forEach((r, i) => {
    const c = r.getResponseCode();
    if (c === 200) { ok++; return; }
    const t = r.getContentText();
    if (c === 404 || /UNREGISTERED|registration-token-not-registered/i.test(t)) caducados.push(tokens[i]);
    else console.warn('FCM ' + c + ': ' + t.slice(0, 300));
  });
  caducados.forEach(t => desuscribir(ss, t));
  return { enviados: ok, fallos: resps.length - ok, caducados: caducados.length };
}

/* Avisos diarios: recordatorio la víspera y petición de voto el día después */
function avisosDiarios() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const planes = leer(ss.getSheetByName(HOJA));
  const hoy = new Date(hoyTxt() + 'T12:00:00');
  const dia = n => Utilities.formatDate(new Date(hoy.getTime() + n * 86400000), TZ, 'yyyy-MM-dd');
  const manana = dia(1), ayer = dia(-1);
  planes.forEach(p => {
    const gente = p.participantes || [];
    if (!gente.length) return;
    const fin = p.fechaFin || p.fecha;
    if (p.fecha === manana) {
      encolar(gente, '⏰ Mañana: ' + (p.titulo || 'plan'), (gente.length === 1 ? 'Vas tú' : 'Vais ' + gente.join(', ')) + (p.parking ? '. Toca para ver el parking' : ''), p.id, 'vispera-' + p.id);
    }
    if (fin === ayer) {
      encolar(gente, '⭐ ¿Qué tal ' + (p.titulo || 'el plan') + '?', 'Puntúalo de 1 a 10 en Planes', p.id, 'vota-' + p.id);
    }
  });
  return enviarCola(ss);
}

/* Ejecutar una vez desde el editor: crea el disparador diario (10:00) y pide los permisos */
function instalarAvisos() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'avisosDiarios').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('avisosDiarios').timeBased().everyDays(1).atHour(10).inTimezone(TZ).create();
  hojaDispositivos(SpreadsheetApp.openById(SHEET_ID));
  return 'Disparador diario creado';
}

/* Prueba: envía un aviso a una persona */
function probarAviso(nombre) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  encolar([nombre || 'Yuri'], '🏔️ Prueba de Planes', 'Si ves esto, los avisos funcionan', '', 'prueba');
  const r = enviarCola(ss);
  console.log(JSON.stringify(r));
  return r;
}

/* Diagnóstico: comprueba que el script puede hablar con Firebase (con un token falso debe responder 400, no 401/403) */
function probarFCM() {
  const r = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + FCM_PROYECTO + '/messages:send', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': FCM_PROYECTO },
    payload: JSON.stringify({ message: { token: 'token-de-prueba', data: { titulo: 'x' } } })
  });
  console.log(r.getResponseCode() + ' ' + r.getContentText().slice(0, 400));
  return r.getResponseCode();
}
