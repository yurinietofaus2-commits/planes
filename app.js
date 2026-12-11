(() => {
  'use strict';

  const API = window.PLANES_API;
  const LS_CLAVE = 'planes_clave';
  const LS_CACHE = 'planes_cache';
  const LS_YO = 'planes_yo';

  const CONCEPTOS = [
    { n: 'Gasolina', e: '⛽' },
    { n: 'Actividad', e: '🎟️' },
    { n: 'Transporte', e: '🚌' },
    { n: 'Material', e: '🎒' },
    { n: 'Comida', e: '🥪' },
    { n: 'Alojamiento', e: '⛺' },
    { n: 'Peajes', e: '🛣️' },
    { n: 'Parking', e: '🅿️' }
  ];
  const emojiDe = n => (CONCEPTOS.find(c => c.n.toLowerCase() === String(n).toLowerCase()) || { e: '•' }).e;

  const $ = s => document.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  let planes = [];
  let usuarios = [];        // [{nombre, reclamado}]
  let notas = [];           // notas visibles para mí
  let valoraciones = {};    // planId -> {media, n, mio, votantes}
  let avisos = [];          // [{id, tipo:'apunte', planId, quien, fecha, leida}]
  let yo = null;            // nombre identificado
  let editando = null;      // id en edición
  const desplegados = new Set();
  const PLEGADO_MAX = 0;    // tarjetas desplegadas por defecto en cada sección (0 = todas plegadas)
  let calMes = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })();

  function sesion() {
    try { return JSON.parse(store.get(LS_YO) || 'null'); } catch (e) { return null; }
  }

  /* ---------- utilidades ---------- */
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = n => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
  const hoy = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const parseFecha = f => { if (!/^\d{4}-\d{2}-\d{2}$/.test(f || '')) return null; const [y, m, d] = f.split('-').map(Number); return new Date(y, m - 1, d); };
  const diasHasta = d => Math.round((d - hoy()) / 86400000);
  // varios días: fechaFin opcional (> fecha)
  const finDe = p => { const a = parseFecha(p.fecha); const b = parseFecha(p.fechaFin); return a && b && b > a ? b : a; };
  const nDias = p => { const a = parseFecha(p.fecha); return a ? Math.round((finDe(p) - a) / 86400000) + 1 : 0; };
  const yaPasado = p => { const f = finDe(p); return !!f && f < hoy(); };
  const mesCorto = d => d.toLocaleDateString('es-ES', { month: 'short' }).replace('.', '');
  const diaSem = d => d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '');

  function cuando(dias) {
    if (dias === 0) return 'Hoy';
    if (dias === 1) return 'Mañana';
    if (dias === -1) return 'Ayer';
    if (dias > 1 && dias < 14) return `En ${dias} días`;
    if (dias >= 14 && dias < 60) return `En ${Math.round(dias / 7)} semanas`;
    if (dias >= 60) return `En ${Math.round(dias / 30)} meses`;
    if (dias < -1 && dias > -60) return `Hace ${-dias} días`;
    return `Hace ${Math.round(-dias / 30)} meses`;
  }

  function normalizaUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch (e) { return ''; }
  }

  function toast(msg, error) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast toast--show' + (error ? ' toast--error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, 2800);
  }

  function status(msg, error) {
    const s = $('#status');
    if (!msg) { s.hidden = true; return; }
    s.hidden = false;
    s.textContent = msg;
    s.className = 'status' + (error ? ' status--error' : '');
  }

  /* ---------- API ---------- */
  async function apiList() {
    const s = sesion() || {};
    const url = API + '?action=list&clave=' + encodeURIComponent(store.get(LS_CLAVE) || '')
      + (s.nombre ? '&usuario=' + encodeURIComponent(s.nombre) + '&codigo=' + encodeURIComponent(s.codigo || '') : '')
      + '&t=' + Date.now();
    const r = await fetch(url);
    return r.json();
  }
  async function apiPost(body) {
    body.clave = store.get(LS_CLAVE) || '';
    const s = sesion();
    if (s && !body.usuario) { body.usuario = s.nombre; body.codigo = s.codigo; }
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
    return r.json();
  }

  /* ---------- render ---------- */
  function ordenar(lista) {
    const prox = [], sin = [], pas = [];
    const h = hoy();
    for (const p of lista) {
      const d = parseFecha(p.fecha);
      if (!d) sin.push(p);
      else if (finDe(p) >= h) prox.push(p);
      else pas.push(p);
    }
    prox.sort((a, b) => a.fecha.localeCompare(b.fecha));
    pas.sort((a, b) => b.fecha.localeCompare(a.fecha));
    sin.sort((a, b) => String(b.actualizado || '').localeCompare(String(a.actualizado || '')));
    return { prox, sin, pas };
  }

  function tarjeta(p, plegable) {
    const d = parseFecha(p.fecha);
    const dias = d ? diasHasta(d) : null;
    const multi = nDias(p) > 1;
    const fin = finDe(p);
    const enCurso = multi && dias < 0 && fin >= hoy();
    const pronto = (dias !== null && dias >= 0 && dias <= 7) || enCurso;
    const cls = ['card', !d && 'card--sinfecha', pronto && 'card--pronto'].filter(Boolean).join(' ');

    const datebox = d && multi
      ? `<div class="datebox datebox--multi" title="${esc(d.toLocaleDateString('es-ES', { dateStyle: 'full' }) + ' – ' + fin.toLocaleDateString('es-ES', { dateStyle: 'full' }))}">
           <span class="datebox__m">${esc(mesCorto(d))}${fin.getMonth() !== d.getMonth() ? '–' + esc(mesCorto(fin)) : ''}</span>
           <span class="datebox__d">${d.getDate()}<small>–</small>${fin.getDate()}</span>
           <span class="datebox__w">${esc(diaSem(d))}–${esc(diaSem(fin))}</span>
         </div>`
      : d
      ? `<div class="datebox" title="${esc(d.toLocaleDateString('es-ES', { dateStyle: 'full' }))}">
           <span class="datebox__m">${esc(d.toLocaleDateString('es-ES', { month: 'short' }).replace('.', ''))}</span>
           <span class="datebox__d">${d.getDate()}</span>
           <span class="datebox__w">${esc(d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', ''))}${d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''}</span>
         </div>`
      : `<div class="datebox datebox--none" title="Sin fecha"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg></div>`;

    const when = d
      ? (enCurso
          ? `<span class="when">En curso · día ${1 - dias} de ${nDias(p)}</span>`
          : `<span class="when ${yaPasado(p) ? 'when--past' : ''}">${cuando(yaPasado(p) ? diasHasta(fin) : dias)}</span>`)
        + (multi ? `<span class="durac">${nDias(p)} días</span>` : '')
      : `<span class="when when--past">Cuando surja</span>`;

    const links = (p.links || []).map(u => {
      const url = normalizaUrl(u);
      if (!url) return '';
      const host = new URL(url).hostname.replace(/^www\./, '');
      return `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(url)}">
                <img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32" alt="" loading="lazy" onerror="this.style.display='none'">
                <span>${esc(host)}</span></a>`;
    }).join('');

    const gastos = (p.presupuesto || []);
    const total = gastos.reduce((s, g) => s + (Number(g.importe) || 0), 0);
    const budget = gastos.length
      ? `<div class="budget">
           ${gastos.map(g => `<span class="chip"><i>${emojiDe(g.concepto)}</i>${esc(g.concepto)}${g.importe !== null && g.importe !== '' && !isNaN(g.importe) ? ` <b>${eur(Number(g.importe))}</b>` : ''}</span>`).join('')}
           ${total ? `<span class="budget__total">${eur(total)}</span>` : ''}
         </div>`
      : '';

    const gente = (p.participantes || []);
    const people = gente.length
      ? `<div class="people" title="Participantes">
           ${gente.map(n => `<span class="person"><span class="avatar ${esYo(n) ? 'avatar--yo' : ''}" style="--h:${hue(n)}">${esc(iniciales(n))}</span>${esc(n)}</span>`).join('')}
         </div>`
      : '';

    const park = String(p.parking || '').trim();
    const parking = park
      ? `<a class="parking" href="${esc(urlMapa(park))}" target="_blank" rel="noopener noreferrer" title="Abrir en el mapa">
           <span class="parking__p">P</span>
           <span class="parking__txt"><b>Parking</b><span>${esc(etiquetaParking(park))}</span></span>
           <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>
         </a>`
      : '';

    const misNotas = yo ? notas.filter(n => n.planId === p.id) : [];
    const notasHtml = misNotas.length
      ? `<div class="notas">${misNotas.map(n => {
          const enviada = n.autor.toLowerCase() === yo.toLowerCase();
          const para = (Array.isArray(n.para) ? n.para : [n.para]).filter(x => x && x.toLowerCase() !== n.autor.toLowerCase());
          const otros = para.filter(x => x.toLowerCase() !== yo.toLowerCase());
          const meta = enviada
            ? (para.length ? `Tú y ${esc(para.join(', '))}` : 'Solo para ti')
            : `De ${esc(n.autor)} · ${otros.length ? 'para ti, ' + esc(otros.join(', ')) : 'solo para ti'}`;
          return `<div class="nota ${enviada ? 'nota--enviada' : 'nota--recibida'} ${noLeida(n) ? 'nota--nueva' : ''}">
              <span class="nota__meta">🔒 ${meta}${noLeida(n) ? ' <b class="nota__nueva">Nueva</b>' : ''}</span>
              <p>${esc(n.texto)}</p>
              ${enviada ? `<button type="button" class="nota__x" data-borrar-nota="${esc(n.id)}" aria-label="Borrar nota">×</button>` : ''}
            </div>`;
        }).join('')}</div>`
      : '';

    const pasado = yaPasado(p);
    const v = valoraciones[p.id];
    const rating = pasado
      ? `<div class="rating">
           <div class="rating__media">${v
             ? `<span class="rating__num">★ ${String(v.media).replace('.', ',')}</span><span class="muted">/ 10 · ${v.n} ${v.n === 1 ? 'voto' : 'votos'}</span>`
             : `<span class="muted">Sin valorar todavía</span>`}</div>
           ${yo && !estabaApuntado(p) ? `<span class="muted small">Solo votan quienes estuvieron apuntados.</span>` : ''}
           ${estabaApuntado(p) ? `<div class="rating__mio">
             <span class="muted">${v && v.mio ? 'Tu voto' : 'Valóralo'}</span>
             <div class="stars" data-rate="${esc(p.id)}" style="--mio:${v && v.mio ? v.mio : 0}">
               ${Array.from({ length: 10 }, (_, i) => `<button type="button" data-pts="${i + 1}" class="${v && v.mio > i ? 'on' : ''}" aria-label="${i + 1} de 10">★</button>`).join('')}
             </div>
           </div>` : ''}
         </div>`
      : '';

    const cal = d
      ? `<div class="cal">
           <button type="button" class="calbtn" data-cal="${esc(p.id)}" aria-expanded="false">
             <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4M12 13v5M9.5 15.5h5"/></svg>
             Añadir al calendario
           </button>
           <div class="calmenu" hidden>
             <a href="${esc(urlGoogle(p))}" target="_blank" rel="noopener noreferrer">Google Calendar</a>
             <button type="button" data-ics="${esc(p.id)}">Apple / Outlook (.ics)</button>
           </div>
         </div>`
      : '';

    return `<article class="${cls}" data-id="${esc(p.id)}">
      <div class="card__head">
        ${datebox}
        <div class="card__titles">
          <h3 class="card__title ${p.titulo ? '' : 'card__title--empty'}">${p.titulo ? esc(p.titulo) : 'Plan sin título'}</h3>
          <div class="card__when">${when}</div>
        </div>
      </div>
      <button class="iconbtn card__edit" type="button" data-editar="${esc(p.id)}" aria-label="Editar plan">
        <svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>
      </button>
      ${plegable ? `<button class="iconbtn card__fold" type="button" data-plegar="${esc(p.id)}" aria-label="Plegar tarjeta" title="Plegar">
        <svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg></button>` : ''}
      ${p.descripcion ? `<p class="card__desc">${esc(p.descripcion)}</p>` : ''}
      ${people}
      ${parking}
      ${links ? `<div class="links">${links}</div>` : ''}
      ${budget}
      ${rating}
      ${notasHtml}
      <div class="card__actions">
        ${yo && !pasado ? (estabaApuntado(p)
          ? `<button type="button" class="calbtn apunte apunte--voy" data-desapuntar="${esc(p.id)}" title="Pulsa para desapuntarte">✓ Voy</button>`
          : `<button type="button" class="calbtn apunte" data-apuntar="${esc(p.id)}">🙋 Me apunto</button>`) : ''}
        ${cal}
        ${yo ? `<button type="button" class="calbtn" data-nota="${esc(p.id)}">🔒 Nota privada</button>` : ''}
      </div>
    </article>`;
  }

  /* ---------- participantes: utilidades ---------- */
  function iniciales(n) {
    const p = String(n).trim().split(/\s+/);
    return ((p[0] || '')[0] || '').toUpperCase() + ((p[1] || '')[0] || '').toUpperCase();
  }
  function hue(n) {
    let h = 0;
    for (const c of String(n).toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }

  /* ---------- parking: utilidades ---------- */
  const esUrl = t => /^https?:\/\//i.test(t) || /^(www\.|maps\.|goo\.gl\/)/i.test(t);
  const esCoord = t => /^-?\d{1,2}(\.\d+)?\s*,\s*-?\d{1,3}(\.\d+)?$/.test(t);
  function urlMapa(t) {
    t = t.trim();
    if (esUrl(t)) return normalizaUrl(t);
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(t.replace(/\s*,\s*/g, esCoord(t) ? ',' : ', '));
  }
  function etiquetaParking(t) {
    if (esUrl(t)) return 'Ver ubicación en el mapa';
    if (esCoord(t)) return t.split(',').map(x => Number(x).toFixed(5)).join(', ');
    return t;
  }

  /* ---------- calendario ---------- */
  const yyyymmdd = d => d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  function rangoDia(p) {
    const d = parseFecha(p.fecha);
    const sig = new Date(finDe(p)); sig.setDate(sig.getDate() + 1);
    return [yyyymmdd(d), yyyymmdd(sig)];
  }
  function detallesEvento(p) {
    const partes = [];
    if (p.descripcion) partes.push(p.descripcion);
    if ((p.participantes || []).length) partes.push('Participantes: ' + p.participantes.join(', '));
    if (p.parking) partes.push('Parking: ' + urlMapa(p.parking));
    const ls = (p.links || []).map(normalizaUrl).filter(Boolean);
    if (ls.length) partes.push('Enlaces:\n' + ls.join('\n'));
    const tot = (p.presupuesto || []).reduce((s, g) => s + (Number(g.importe) || 0), 0);
    if (tot) partes.push('Presupuesto estimado: ' + eur(tot));
    return partes.join('\n\n');
  }
  function ubicacionEvento(p) {
    const t = String(p.parking || '').trim();
    if (esUrl(t)) return normalizaUrl(t);
    return /parking|aparcamiento/i.test(t) ? t : 'Parking: ' + t;
  }
  function urlGoogle(p) {
    const [a, b] = rangoDia(p);
    const q = new URLSearchParams({ action: 'TEMPLATE', text: p.titulo || 'Plan', dates: `${a}/${b}`, details: detallesEvento(p) });
    if (p.parking) q.set('location', ubicacionEvento(p));
    return 'https://calendar.google.com/calendar/render?' + q.toString();
  }
  function icsEsc(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
  function icsFold(line) {
    const out = [];
    while (line.length > 72) { out.push(line.slice(0, 72)); line = ' ' + line.slice(72); }
    out.push(line);
    return out.join('\r\n');
  }
  function descargarIcs(p) {
    const [a, b] = rangoDia(p);
    const ahora = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const lineas = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Planes//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${p.id}@planes`,
      `DTSTAMP:${ahora}`,
      `DTSTART;VALUE=DATE:${a}`,
      `DTEND;VALUE=DATE:${b}`,
      `SUMMARY:${icsEsc(p.titulo || 'Plan')}`,
      `DESCRIPTION:${icsEsc(detallesEvento(p))}`,
      ...(p.parking ? [`LOCATION:${icsEsc(ubicacionEvento(p))}`] : []),
      'END:VEVENT', 'END:VCALENDAR'
    ].map(icsFold).join('\r\n');
    const blob = new Blob([lineas], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const el = document.createElement('a');
    el.href = url;
    el.download = (p.titulo || 'plan').replace(/[\\/:*?"<>|]+/g, '').slice(0, 60) + '.ics';
    document.body.appendChild(el);
    el.click();
    el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function cerrarMenusCal(excepto) {
    document.querySelectorAll('.calmenu').forEach(m => {
      if (m === excepto) return;
      m.hidden = true;
      m.previousElementSibling.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-cal]');
    if (b) {
      const m = b.nextElementSibling;
      cerrarMenusCal(m);
      m.hidden = !m.hidden;
      b.setAttribute('aria-expanded', String(!m.hidden));
      return;
    }
    const ics = e.target.closest('[data-ics]');
    if (ics) {
      const p = planes.find(x => x.id === ics.dataset.ics);
      if (p) descargarIcs(p);
      cerrarMenusCal();
      return;
    }
    if (e.target.closest('.calmenu a')) { setTimeout(cerrarMenusCal, 0); return; }
    if (!e.target.closest('.cal')) cerrarMenusCal();
  });

  const noLeida = n => n.leida === false;
  const esYo = n => !!yo && String(n).toLowerCase() === yo.toLowerCase();
  const estabaApuntado = p => !!yo && (p.participantes || []).some(esYo);

  function mini(p) {
    const d = parseFecha(p.fecha);
    const dias = d ? diasHasta(d) : null;
    const pronto = (dias !== null && dias >= 0 && dias <= 7) || (dias < 0 && !yaPasado(p));
    const gente = (p.participantes || []).slice().sort((a, b) => esYo(b) - esYo(a)); // tú, el primero
    const MAXAV = 4;
    const puedoApuntarme = yo && !yaPasado(p) && !estabaApuntado(p);
    const masBtn = puedoApuntarme
      ? `<button type="button" class="avatar avatar--mas" data-apuntar="${esc(p.id)}" title="Apuntarme" aria-label="Apuntarme a ${esc(p.titulo || 'este plan')}">+</button>`
      : '';
    const avatares = gente.length || masBtn
      ? `<span class="mini__gente" title="${esc(gente.join(', '))}">${gente.slice(0, MAXAV).map(n =>
          `<span class="avatar ${esYo(n) ? 'avatar--yo' : ''}" style="--h:${hue(n)}">${esc(iniciales(n))}</span>`).join('')}${gente.length > MAXAV ? `<span class="mini__mas">+${gente.length - MAXAV}</span>` : ''}${masBtn}</span>`
      : '';
    const nNotas = yo ? notas.filter(n => n.planId === p.id).length : 0;
    const nNuevas = yo ? notas.filter(n => n.planId === p.id && noLeida(n)).length : 0;
    const v = yaPasado(p) ? valoraciones[p.id] : null;
    const fin = finDe(p), multi = nDias(p) > 1, enCurso = multi && dias < 0 && fin >= hoy();
    const park = String(p.parking || '').trim();
    return `<div class="mini ${!d ? 'mini--sinfecha' : ''} ${pronto ? 'mini--pronto' : ''}" role="button" tabindex="0" data-desplegar="${esc(p.id)}" data-id="${esc(p.id)}" aria-label="Desplegar ${esc(p.titulo || 'plan')}">
        ${d && multi ? `<span class="mini__fecha mini__fecha--multi"><b>${d.getDate()}–${fin.getDate()}</b>${esc(mesCorto(d))}${fin.getMonth() !== d.getMonth() ? '–' + esc(mesCorto(fin)) : ''}</span>`
          : d ? `<span class="mini__fecha"><b>${d.getDate()}</b>${esc(d.toLocaleDateString('es-ES', { month: 'short' }).replace('.', ''))}</span>`
            : `<span class="mini__fecha mini__fecha--none"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg></span>`}
        <span class="mini__txt">
          <span class="mini__titulo">${p.titulo ? esc(p.titulo) : 'Plan sin título'}</span>
          <span class="mini__meta">
            ${!d && String(p.descripcion || '').replace(/\s+/g, ' ').trim()
              ? `<span class="mini__desc" title="${esc(String(p.descripcion))}">${esc(String(p.descripcion || '').replace(/\s+/g, ' ').trim())}</span>`
              : `<span class="mini__when">${!d ? 'Cuando surja' : enCurso ? 'En curso' : cuando(yaPasado(p) ? diasHasta(fin) : dias)}${multi ? ' · ' + nDias(p) + ' días' : ''}</span>`}
            ${v ? `<span class="mini__stars" title="${v.n} ${v.n === 1 ? 'voto' : 'votos'}">★ ${String(v.media).replace('.', ',')}</span>` : ''}
            ${nNotas ? `<span class="mini__notas ${nNuevas ? 'mini__notas--nueva' : ''}" title="${nNotas} ${nNotas === 1 ? 'nota privada' : 'notas privadas'}${nNuevas ? ', ' + nNuevas + ' sin leer' : ''}">🔒 ${nNotas}</span>` : ''}
            ${avatares}
          </span>
        </span>
        ${yaPasado(p)
          ? (estabaApuntado(p)
              ? `<button type="button" class="mini__vota ${v && v.mio ? 'mini__vota--hecho' : ''}" data-vota="${esc(p.id)}">${v && v.mio ? '★ ' + v.mio : 'VOTA'}</button>`
              : '')
          : (park ? `<a class="mini__park" href="${esc(urlMapa(park))}" target="_blank" rel="noopener noreferrer" title="Abrir el parking en el mapa" aria-label="Abrir el parking en el mapa">P</a>` : '')}
        <svg class="mini__chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
      </div>`;
  }

  function pintarSeccion(lista, gridSel, minisSel) {
    const llenas = [], plegadas = [];
    lista.forEach((p, i) => (i < PLEGADO_MAX || desplegados.has(p.id) ? llenas : plegadas).push(p));
    $(gridSel).innerHTML = llenas.map(p => tarjeta(p, desplegados.has(p.id) && lista.indexOf(p) >= PLEGADO_MAX)).join('');
    $(minisSel).innerHTML = plegadas.length
      ? `<p class="minis__label">${plegadas.length} ${plegadas.length === 1 ? 'plan' : 'planes'}${llenas.length ? ' más' : ''} · pulsa para desplegar</p>
         <div class="minis__grid">${plegadas.map(mini).join('')}</div>`
      : '';
  }

  function render() {
    const { prox, sin, pas } = ordenar(planes);
    pintarSeccion(prox, '#gridProximos', '#minisProximos');
    pintarSeccion(sin, '#gridSinFecha', '#minisSinFecha');
    pintarSeccion(pas, '#gridPasados', '#minisPasados');
    $('#secProximos').hidden = !prox.length;
    $('#secSinFecha').hidden = !sin.length;
    $('#secPasados').hidden = !pas.length;
    $('#secCalendario').hidden = !planes.length;
    $('#numPasados').textContent = pas.length;
    $('#empty').hidden = planes.length > 0;
    pintarCalendario();
    pintarYo();
    pintarAvisos();
    marcarVisibles();
    registrarAbiertas();
  }

  /* ---------- registro de tarjetas abiertas ---------- */
  const vistasEnviadas = new Map();   // id -> momento del último registro
  let colaVistas = new Set(), tVistas = null;
  function registrarAbiertas() {
    if (!store.get(LS_CLAVE)) return;
    const ahora = Date.now();
    document.querySelectorAll('.card[data-id]').forEach(c => {
      const id = c.dataset.id;
      if (ahora - (vistasEnviadas.get(id) || 0) < 600000) return;   // como mucho una vez cada 10 min por plan
      vistasEnviadas.set(id, ahora);
      colaVistas.add(id);
    });
    if (!colaVistas.size) return;
    clearTimeout(tVistas);
    tVistas = setTimeout(() => {
      const ids = [...colaVistas]; colaVistas = new Set();
      apiPost({ action: 'view', ids }).catch(() => {});
    }, 1500);
  }

  /* ---------- avisos de notas sin leer ---------- */
  // notas sin leer + avisos de gente que se apunta a tus planes
  function pendientes() {
    if (!yo) return [];
    return [...notas.filter(noLeida), ...avisos.filter(a => noLeida(a) && planes.some(p => p.id === a.planId))]
      .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
  }
  function pintarAvisos() {
    const pend = pendientes();
    $('#avisos').hidden = !pend.length;
    if (!pend.length) { $('#menuAvisos').hidden = true; return; }
    const nNotas = pend.filter(x => !x.tipo).length;
    const nApuntes = pend.length - nNotas;
    const partes = [];
    if (nNotas) partes.push(nNotas === 1 ? '1 nota sin leer' : nNotas + ' notas sin leer');
    if (nApuntes) partes.push(nApuntes === 1 ? '1 persona nueva en tus planes' : nApuntes + ' personas nuevas en tus planes');
    $('#avisosN').textContent = pend.length > 9 ? '9+' : pend.length;
    $('#btnAvisos').setAttribute('aria-label', 'Avisos: ' + partes.join(', '));
    $('#menuAvisos').innerHTML = `<p class="avisos__t">Tienes ${partes.join(' y ')}</p>`
      + pend.map(n => {
        const p = planes.find(x => x.id === n.planId);
        const titulo = esc(p ? (p.titulo || 'Plan sin título') : 'Plan');
        if (n.tipo === 'apunte') {
          return `<button type="button" class="aviso aviso--apunte" data-aviso="${esc(n.id)}">
            <span class="avatar" style="--h:${hue(n.quien)}">${esc(iniciales(n.quien))}</span>
            <span class="aviso__txt"><span>🙋 <b class="aviso__quien">${esc(n.quien)}</b> se ha apuntado a</span><b>${titulo}</b></span>
          </button>`;
        }
        return `<button type="button" class="aviso" data-aviso="${esc(n.id)}">
            <span class="avatar" style="--h:${hue(n.autor)}">${esc(iniciales(n.autor))}</span>
            <span class="aviso__txt"><b>${titulo}</b>
              <span>De ${esc(n.autor)}: ${esc(n.texto)}</span></span>
          </button>`;
      }).join('')
      + `<button type="button" class="avisos__todas" id="avisosTodas">Marcar todo como leído</button>`;
  }

  async function marcarLeidas(ids) {
    const todos = [...notas, ...avisos];
    ids = ids.filter(id => { const n = todos.find(x => x.id === id); return n && noLeida(n); });
    if (!ids.length) return;
    todos.forEach(n => { if (ids.includes(n.id)) n.leida = true; });
    guardarCache();
    pintarAvisos();
    try { await apiPost({ action: 'markRead', ids }); } catch (e) { /* se reintentará al volver a verla */ }
  }

  // una nota cuenta como leída cuando su tarjeta está desplegada en pantalla
  function marcarVisibles() {
    if (!yo) return;
    const ids = [...notas, ...avisos].filter(n => noLeida(n) && document.querySelector(`.card[data-id="${CSS.escape(n.planId)}"]`)).map(n => n.id);
    if (ids.length) marcarLeidas(ids);
  }

  $('#btnAvisos').addEventListener('click', e => {
    e.stopPropagation();
    const m = $('#menuAvisos');
    m.hidden = !m.hidden;
    $('#btnAvisos').setAttribute('aria-expanded', String(!m.hidden));
  });
  $('#menuAvisos').addEventListener('click', e => {
    e.stopPropagation();
    if (e.target.closest('#avisosTodas')) {
      $('#menuAvisos').hidden = true;
      marcarLeidas(pendientes().map(n => n.id)).then(render);
      return;
    }
    const a = e.target.closest('[data-aviso]');
    if (!a) return;
    const n = [...notas, ...avisos].find(x => x.id === a.dataset.aviso);
    $('#menuAvisos').hidden = true;
    if (!n) return;
    desplegados.add(n.planId);
    render();
    irA(n.planId);
  });
  document.addEventListener('click', e => {
    if (!$('#menuAvisos').hidden && !e.target.closest('#avisos')) { $('#menuAvisos').hidden = true; $('#btnAvisos').setAttribute('aria-expanded', 'false'); }
  });

  // al volver a la pestaña, recarga para ver notas nuevas
  let ultimaCarga = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && yo && Date.now() - ultimaCarga > 60000 && !document.querySelector('dialog[open]')) cargar();
  });

  /* ---------- calendario mensual ---------- */
  const isoDia = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  function pintarCalendario() {
    const porDia = {};
    planes.slice().sort((a, b) => nDias(b) - nDias(a) || String(a.fecha).localeCompare(String(b.fecha))).forEach(p => {
      const a = parseFecha(p.fecha); if (!a) return;
      const f = finDe(p);
      for (const x = new Date(a); x <= f; x.setDate(x.getDate() + 1)) (porDia[isoDia(x)] = porDia[isoDia(x)] || []).push(p);
    });
    const titulo = calMes.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
    $('#calMesTitulo').textContent = titulo.charAt(0).toUpperCase() + titulo.slice(1);
    const inicio = new Date(calMes);
    inicio.setDate(1 - ((calMes.getDay() + 6) % 7)); // lunes de la primera semana
    const hoyIso = isoDia(hoy());
    let html = '';
    for (let i = 0; i < 42; i++) {
      const d = new Date(inicio); d.setDate(inicio.getDate() + i);
      if (i === 35 && d.getMonth() !== calMes.getMonth()) break; // 5 semanas bastan
      const iso = isoDia(d);
      const evs = porDia[iso] || [];
      const fuera = d.getMonth() !== calMes.getMonth();
      const cls = ['dia', fuera && 'dia--fuera', iso === hoyIso && 'dia--hoy', evs.length && 'dia--plan', evs.length && evs.every(yaPasado) && 'dia--pasado'].filter(Boolean).join(' ');
      const tramo = e => { if (nDias(e) < 2) return ''; const ini = e.fecha === iso, fin = isoDia(finDe(e)) === iso; return (ini ? 'dia__ev--ini' : fin ? 'dia__ev--fin' : 'dia__ev--med') + (d.getDay() === 0 && !fin ? ' dia__ev--corteD' : '') + (d.getDay() === 1 && !ini ? ' dia__ev--corteI' : ''); };
      const etiqueta = e => (nDias(e) < 2 || e.fecha === iso || d.getDay() === 1) ? esc(e.titulo || 'Plan') : '&nbsp;';
      html += `<button type="button" class="${cls}" ${evs.length ? `data-dia="${iso}"` : 'tabindex="-1"'} title="${esc(evs.map(e => e.titulo || 'Plan').join(' · '))}">
          <span class="dia__n">${d.getDate()}</span>
          ${evs.slice(0, 2).map(e => `<span class="dia__ev ${tramo(e)} ${yaPasado(e) ? 'dia__ev--pas' : ''}" data-ir="${esc(e.id)}" title="${esc(e.titulo || 'Plan')}">${etiqueta(e)}</span>`).join('')}
          ${evs.length > 2 ? `<span class="dia__mas">+${evs.length - 2}</span>` : ''}
          ${evs.some(e => nDias(e) < 2) ? `<span class="dia__dots">${evs.filter(e => nDias(e) < 2).slice(0, 3).map(e => `<i class="${yaPasado(e) ? 'pas' : ''}"></i>`).join('')}</span>` : ''}
        </button>`;
    }
    $('#calGrid').innerHTML = html;
    $('#calLista').hidden = true;
  }

  document.addEventListener('click', e => {
    const mes = e.target.closest('[data-mes]');
    if (mes) { calMes = new Date(calMes.getFullYear(), calMes.getMonth() + Number(mes.dataset.mes), 1); pintarCalendario(); return; }
    if (e.target.closest('#calHoy')) { const d = new Date(); calMes = new Date(d.getFullYear(), d.getMonth(), 1); pintarCalendario(); return; }
    const irEv = e.target.closest('.dia__ev[data-ir]');
    if (irEv) { irA(irEv.dataset.ir); return; }   // clic en el nombre de un plan: lo abre directamente
    const dia = e.target.closest('[data-dia]');
    if (dia) {
      const evs = planes.filter(p => p.fecha && p.fecha <= dia.dataset.dia && isoDia(finDe(p)) >= dia.dataset.dia);
      if (evs.length === 1) { irA(evs[0].id); return; }
      let fecha = parseFecha(dia.dataset.dia).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
      fecha = fecha.charAt(0).toUpperCase() + fecha.slice(1);
      const l = $('#calLista');
      l.innerHTML = `<span class="calmes__lista-t">${esc(fecha)}</span>` +
        evs.map(p => `<button type="button" class="pick" data-ir="${esc(p.id)}">${esc(p.titulo || 'Plan')} →</button>`).join('');
      l.hidden = false;
      document.querySelectorAll('.dia--sel').forEach(x => x.classList.remove('dia--sel'));
      dia.classList.add('dia--sel');
      const r = l.getBoundingClientRect();
      if (r.bottom > innerHeight || r.top < 0) l.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      l.classList.remove('calmes__lista--flash'); void l.offsetWidth; l.classList.add('calmes__lista--flash');
      return;
    }
    const ir = e.target.closest('[data-ir]');
    if (ir) { irA(ir.dataset.ir); return; }
    if (e.target.closest('.mini__park')) return; // el parking abre el mapa sin desplegar
    const ap = e.target.closest('[data-apuntar]');
    if (ap) { apuntarme(ap.dataset.apuntar, true); return; }
    const desap = e.target.closest('[data-desapuntar]');
    if (desap) {
      if (desap.dataset.seguro) { apuntarme(desap.dataset.desapuntar, false); return; }
      desap.dataset.seguro = '1';
      desap.classList.add('apunte--seguro');
      desap.textContent = '¿Desapuntarte?';
      clearTimeout(desap._t);
      desap._t = setTimeout(() => {
        if (!desap.isConnected) return;
        delete desap.dataset.seguro; desap.classList.remove('apunte--seguro'); desap.textContent = '✓ Voy';
      }, 4000);
      return;
    }
    const vota = e.target.closest('[data-vota]');
    if (vota) {
      const id = vota.dataset.vota;
      desplegados.add(id); render(); irA(id);
      const est = document.querySelector(`.card[data-id="${CSS.escape(id)}"] .rating`);
      if (est) { est.classList.remove('rating--flash'); void est.offsetWidth; est.classList.add('rating--flash'); }
      return;
    }
    const des = e.target.closest('[data-desplegar]');
    if (des) { desplegados.add(des.dataset.desplegar); render(); irA(des.dataset.desplegar, true); return; }
    const pleg = e.target.closest('[data-plegar]');
    if (pleg) { desplegados.delete(pleg.dataset.plegar); render(); return; }
  });

  document.addEventListener('keydown', e => {
    const m = e.target.closest && e.target.closest('.mini[data-desplegar]');
    if (m && e.target === m && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); m.click(); }
  });

  /* ---------- apuntarse ---------- */
  const enCurso = new Set();
  async function apuntarme(id, voy) {
    const p = planes.find(x => x.id === id);
    if (!p || !yo || enCurso.has(id)) return;
    const antes = (p.participantes || []).slice();
    p.participantes = voy ? [...antes.filter(n => !esYo(n)), yo] : antes.filter(n => !esYo(n));
    enCurso.add(id);
    render();
    try {
      const r = await apiPost({ action: voy ? 'join' : 'leave', planId: id });
      if (!r.ok) throw new Error(r.error);
      const i = planes.findIndex(x => x.id === id);
      if (i >= 0 && r.plan) planes[i] = r.plan;
      guardarCache();
      toast(voy ? '¡Apuntado! 🙋' : 'Te has desapuntado');
    } catch (err) {
      p.participantes = antes;
      const m = String(err.message || err);
      toast(m === 'pasado' ? 'Este plan ya ha pasado' : m === 'plan' ? 'Este plan ya no existe' : m === 'sesion' ? 'Vuelve a identificarte' : 'No se ha podido guardar. Inténtalo de nuevo', true);
    } finally {
      enCurso.delete(id);
      render();
    }
  }

  function irA(id, sinScrollSiVisible) {
    const p = planes.find(x => x.id === id);
    if (!p) return;
    const d = parseFecha(p.fecha);
    if (yaPasado(p)) document.querySelector('.pasados').open = true;
    let el = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (!el) { desplegados.add(id); render(); el = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`); }
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!sinScrollSiVisible || r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('card--flash'); void el.offsetWidth; el.classList.add('card--flash');
  }

  function skeleton() {
    $('#secProximos').hidden = false;
    $('#gridProximos').innerHTML = '<div class="skeleton"></div>'.repeat(3);
    $('#secSinFecha').hidden = $('#secPasados').hidden = true;
    $('#empty').hidden = true;
  }

  function guardarCache() {
    store.set(LS_CACHE, JSON.stringify({ planes, usuarios, notas, valoraciones, avisos, yo }));
  }

  function aplicarDatos(r) {
    planes = r.planes || [];
    usuarios = r.usuarios || [];
    notas = r.notas || [];
    valoraciones = r.valoraciones || {};
    avisos = r.avisos || [];
    yo = r.yo || null;
  }

  async function cargar() {
    const cache = store.get(LS_CACHE);
    if (cache) {
      try {
        const c = JSON.parse(cache);
        if (Array.isArray(c)) aplicarDatos({ planes: c }); else aplicarDatos(c);
        if (!sesion()) { yo = null; notas = []; avisos = []; }
        render();
      } catch (e) { skeleton(); }
    } else skeleton();
    try {
      const r = await apiList();
      if (!r.ok) {
        if (r.error === 'clave') return pedirClave(true);
        throw new Error(r.error);
      }
      if (r.sesionInvalida) store.del(LS_YO);
      aplicarDatos(r);
      ultimaCarga = Date.now();
      guardarCache();
      status('');
      render();
      abrirPendiente();
      pintarAvisosMovil();
      refrescarAvisos();
      if (!yo) abrirQuien();
    } catch (e) {
      status('No se ha podido conectar con la hoja de cálculo. ' + (cache ? 'Mostrando la última copia guardada.' : 'Revisa la conexión y recarga.'), true);
      if (!cache) { planes = []; render(); $('#empty').hidden = true; }
    }
  }

  /* ---------- clave ---------- */
  function pedirClave(error) {
    $('#claveError').hidden = !error;
    const d = $('#dlgClave');
    if (!d.open) d.showModal();
    d.querySelector('input').focus();
  }
  $('#formClave').addEventListener('submit', e => {
    e.preventDefault();
    const v = e.target.clave.value.trim();
    if (!v) return;
    store.set(LS_CLAVE, v);
    store.del(LS_CACHE);
    $('#dlgClave').close();
    e.target.reset();
    cargar();
  });
  $('#dlgClave').addEventListener('cancel', e => e.preventDefault());
  $('#btnSalir').addEventListener('click', () => { store.del(LS_CLAVE); store.del(LS_CACHE); planes = []; notas = []; render(); pedirClave(false); });

  /* ---------- formulario ---------- */
  const form = $('#formPlan');
  const dlg = $('#dlgPlan');

  function filaLink(valor = '') {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<input type="text" inputmode="url" placeholder="https://…" value="${esc(valor)}">
      <button type="button" class="iconbtn" aria-label="Quitar enlace"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    row.querySelector('button').onclick = () => row.remove();
    $('#links').appendChild(row);
    return row;
  }

  function filaGasto(concepto = '', importe = '', libre = false) {
    const row = document.createElement('div');
    row.className = 'row gasto';
    row.innerHTML = `<input type="text" class="gasto__nombre" placeholder="Concepto" value="${esc(concepto)}" ${libre ? '' : 'readonly tabindex="-1"'}>
      <div class="importe"><input type="number" inputmode="decimal" step="0.01" min="0" placeholder="0" value="${importe === null ? '' : esc(importe)}"></div>
      <button type="button" class="iconbtn" aria-label="Quitar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    row.querySelector('button').onclick = () => { row.remove(); syncPicks(); calcTotal(); };
    row.querySelector('.importe input').addEventListener('input', calcTotal);
    $('#gastos').appendChild(row);
    syncPicks(); calcTotal();
    return row;
  }

  function leerGastos() {
    return [...$('#gastos').children].map(r => {
      const [n, v] = r.querySelectorAll('input');
      const imp = v.value === '' ? null : Number(String(v.value).replace(',', '.'));
      return { concepto: n.value.trim(), importe: isNaN(imp) ? null : imp };
    }).filter(g => g.concepto);
  }

  function calcTotal() {
    const g = leerGastos();
    const t = g.reduce((s, x) => s + (x.importe || 0), 0);
    $('#totalRow').hidden = !g.length;
    $('#totalForm').textContent = eur(t);
  }

  function syncPicks() {
    const usados = new Set(leerGastos().map(g => g.concepto.toLowerCase()));
    document.querySelectorAll('.pick[data-c]').forEach(b => b.classList.toggle('pick--on', usados.has(b.dataset.c.toLowerCase())));
  }

  $('#chipsPick').innerHTML = CONCEPTOS.map(c => `<button type="button" class="pick" data-c="${c.n}">${c.e} ${c.n}</button>`).join('')
    + `<button type="button" class="pick" data-otro>＋ Otro</button>`;
  $('#chipsPick').addEventListener('click', e => {
    const b = e.target.closest('.pick');
    if (!b) return;
    if (b.dataset.otro !== undefined) { filaGasto('', '', true).querySelector('input').focus(); return; }
    const c = b.dataset.c;
    const existente = [...$('#gastos').children].find(r => r.querySelector('input').value.toLowerCase() === c.toLowerCase());
    if (existente) { existente.remove(); syncPicks(); calcTotal(); }
    else filaGasto(c).querySelector('.importe input').focus();
  });

  /* participantes en el formulario */
  let personas = [];
  function pintarPersonas() {
    $('#people').innerHTML = personas.map((n, i) =>
      `<span class="person person--edit"><span class="avatar" style="--h:${hue(n)}">${esc(iniciales(n))}</span>${esc(n)}
         <button type="button" data-quitar-persona="${i}" aria-label="Quitar ${esc(n)}">×</button></span>`).join('');
    const usados = new Set(personas.map(n => n.toLowerCase()));
    const conocidos = new Map();
    usuarios.forEach(u => { if (!usados.has(u.nombre.toLowerCase())) conocidos.set(u.nombre.toLowerCase(), u.nombre); });
    planes.forEach(p => (p.participantes || []).forEach(n => { if (!usados.has(n.toLowerCase())) conocidos.set(n.toLowerCase(), n); }));
    $('#peopleSuggest').innerHTML = [...conocidos.values()].sort((a, b) => a.localeCompare(b, 'es'))
      .map(n => `<button type="button" class="pick" data-sugerida="${esc(n)}">＋ ${esc(n)}</button>`).join('');
  }
  function añadirPersona(texto) {
    String(texto || '').split(',').map(t => t.trim().replace(/\s+/g, ' ')).filter(Boolean).forEach(n => {
      if (!personas.some(x => x.toLowerCase() === n.toLowerCase())) personas.push(n.slice(0, 40));
    });
    $('#inPersona').value = '';
    pintarPersonas();
  }
  $('#inPersona').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); añadirPersona(e.target.value); }
  });
  $('#btnAddPersona').onclick = () => { añadirPersona($('#inPersona').value); $('#inPersona').focus(); };
  $('#people').addEventListener('click', e => {
    const b = e.target.closest('[data-quitar-persona]');
    if (b) { personas.splice(Number(b.dataset.quitarPersona), 1); pintarPersonas(); }
  });
  $('#peopleSuggest').addEventListener('click', e => {
    const b = e.target.closest('[data-sugerida]');
    if (b) añadirPersona(b.dataset.sugerida);
  });

  $('#btnMiUbicacion').onclick = () => {
    const b = $('#btnMiUbicacion');
    if (!navigator.geolocation) { toast('Este navegador no permite obtener la ubicación', true); return; }
    b.disabled = true;
    navigator.geolocation.getCurrentPosition(pos => {
      $('#inParking').value = pos.coords.latitude.toFixed(6) + ', ' + pos.coords.longitude.toFixed(6);
      b.disabled = false;
    }, () => {
      toast('No se pudo obtener tu ubicación', true);
      b.disabled = false;
    }, { enableHighAccuracy: true, timeout: 15000 });
  };

  $('#btnAddLink').onclick = () => filaLink().querySelector('input').focus();
  $('#btnSinFecha').onclick = () => { $('#inFecha').value = ''; $('#varios').checked = false; syncVarios(); };
  function syncVarios() {
    const on = $('#varios').checked;
    $('#finRow').hidden = !on;
    $('#inFechaFin').min = $('#inFecha').value || '';
    if (on && !$('#inFechaFin').value && $('#inFecha').value) {
      const d = parseFecha($('#inFecha').value); d.setDate(d.getDate() + 1); $('#inFechaFin').value = isoDia(d);
    }
    $('#durTxt').textContent = on && $('#inFecha').value && $('#inFechaFin').value > $('#inFecha').value
      ? (Math.round((parseFecha($('#inFechaFin').value) - parseFecha($('#inFecha').value)) / 86400000) + 1) + ' días' : '';
  }
  $('#varios').onchange = syncVarios;
  $('#inFecha').addEventListener('change', syncVarios);
  $('#inFechaFin').addEventListener('change', syncVarios);

  function abrir(plan) {
    editando = plan ? plan.id : null;
    form.reset();
    $('#links').innerHTML = '';
    $('#gastos').innerHTML = '';
    $('#dlgTitulo').textContent = plan ? 'Editar plan' : 'Nuevo plan';
    $('#btnBorrar').hidden = !plan;
    delete $('#btnBorrar').dataset.seguro;
    $('#btnBorrar').textContent = 'Borrar';
    if (plan) {
      form.titulo.value = plan.titulo || '';
      form.descripcion.value = plan.descripcion || '';
      form.fecha.value = plan.fecha || '';
      form.fechaFin.value = plan.fechaFin || '';
      form.parking.value = plan.parking || '';
      (plan.links || []).forEach(l => filaLink(l));
      (plan.presupuesto || []).forEach(g => filaGasto(g.concepto, g.importe, !CONCEPTOS.some(c => c.n.toLowerCase() === g.concepto.toLowerCase())));
    }
    personas = plan ? [...(plan.participantes || [])] : [];
    $('#varios').checked = !!(plan && plan.fechaFin);
    syncVarios();
    $('#inPersona').value = '';
    pintarPersonas();
    if (!$('#links').children.length) filaLink();
    syncPicks(); calcTotal();
    dlg.showModal();
    if (!plan) form.titulo.focus();
  }

  document.addEventListener('click', e => {
    if (e.target.closest('#btnNuevo, [data-nuevo]')) abrir(null);
    const ed = e.target.closest('[data-editar]');
    if (ed) abrir(planes.find(p => p.id === ed.dataset.editar));
    if (e.target.closest('[data-cerrar]')) dlg.close();
  });
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const plan = {
      id: editando || '',
      titulo: form.titulo.value.trim(),
      descripcion: form.descripcion.value.trim(),
      fecha: form.fecha.value,
      fechaFin: $('#varios').checked && form.fechaFin.value > form.fecha.value ? form.fechaFin.value : '',
      links: [...$('#links').querySelectorAll('input')].map(i => normalizaUrl(i.value)).filter(Boolean),
      presupuesto: leerGastos(),
      participantes: (añadirPersona($('#inPersona').value), [...personas]),
      parking: form.parking.value.trim()
    };
    if (!plan.titulo && !plan.descripcion && !plan.fecha && !plan.links.length && !plan.presupuesto.length && !plan.participantes.length && !plan.parking) {
      toast('Escribe al menos algo del plan', true);
      return;
    }
    const btn = $('#btnGuardar');
    btn.disabled = true; btn.textContent = 'Guardando…';
    try {
      const r = await apiPost({ action: 'save', plan });
      if (!r.ok) throw new Error(r.error);
      const i = planes.findIndex(p => p.id === r.plan.id);
      if (i >= 0) planes[i] = r.plan; else planes.push(r.plan);
      store.set(LS_CACHE, JSON.stringify(planes));
      render();
      dlg.close();
      toast(editando ? 'Plan actualizado' : 'Plan guardado');
    } catch (err) {
      toast(err.message === 'clave' ? 'La clave no es válida' : 'No se pudo guardar. Inténtalo de nuevo.', true);
    } finally {
      btn.disabled = false; btn.textContent = 'Guardar';
    }
  });

  $('#btnBorrar').addEventListener('click', async () => {
    if (!editando) return;
    const b = $('#btnBorrar');
    if (!b.dataset.seguro) {
      b.dataset.seguro = '1';
      b.textContent = '¿Seguro? Pulsa otra vez';
      clearTimeout(b._t);
      b._t = setTimeout(() => { delete b.dataset.seguro; b.textContent = 'Borrar'; }, 3500);
      return;
    }
    delete b.dataset.seguro; b.textContent = 'Borrar';
    b.disabled = true;
    try {
      const r = await apiPost({ action: 'delete', id: editando });
      if (!r.ok) throw new Error(r.error);
      planes = planes.filter(x => x.id !== editando);
      store.set(LS_CACHE, JSON.stringify(planes));
      render();
      dlg.close();
      toast('Plan borrado');
    } catch (err) {
      toast('No se pudo borrar', true);
    } finally { b.disabled = false; }
  });

  /* ---------- ¿quién eres? ---------- */
  const dlgQuien = $('#dlgQuien');
  let quienElegido = null;
  dlgQuien.addEventListener('cancel', e => e.preventDefault());

  function vistaQuien(v) {
    $('#quienElegir').hidden = v !== 'elegir';
    $('#quienConfirmar').hidden = v !== 'confirmar';
    $('#formLogin').hidden = v !== 'login';
  }

  function abrirQuien() {
    const lista = [...usuarios].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    $('#quienLista').innerHTML = lista.length
      ? lista.map(u => `<button type="button" class="quien-btn ${u.reclamado ? 'quien-btn--usado' : ''}" data-quien="${esc(u.nombre)}">
          <span class="avatar" style="--h:${hue(u.nombre)}">${esc(iniciales(u.nombre))}</span>
          <span>${esc(u.nombre)}</span>
          ${u.reclamado ? '<small>en uso</small>' : ''}
        </button>`).join('')
      : '<p class="muted">Todavía no hay nombres. Añádelos en la pestaña «Usuarios» de la hoja.</p>';
    vistaQuien('elegir');
    if (!dlgQuien.open) dlgQuien.showModal();
  }

  $('#quienLista').addEventListener('click', e => {
    const b = e.target.closest('[data-quien]');
    if (!b) return;
    quienElegido = b.dataset.quien;
    const u = usuarios.find(x => x.nombre === quienElegido);
    if (u && u.reclamado) {
      $('#loginNombre').textContent = quienElegido;
      $('#loginError').hidden = true;
      $('#formLogin').reset();
      vistaQuien('login');
      $('#formLogin').codigo.focus();
    } else {
      $('#confNombre').textContent = quienElegido;
      $('#confError').hidden = true;
      vistaQuien('confirmar');
    }
  });
  dlgQuien.addEventListener('click', e => { if (e.target.closest('[data-quien-volver]')) vistaQuien('elegir'); });

  $('#confOk').addEventListener('click', async () => {
    const b = $('#confOk');
    b.disabled = true;
    try {
      const r = await apiPost({ action: 'claim', nombre: quienElegido, usuario: '' });
      if (!r.ok) {
        const msg = r.error === 'ocupado' ? 'Otra persona acaba de elegir este nombre. Si eres tú, entra con tu código.' : 'No se pudo completar. Inténtalo de nuevo.';
        $('#confError').textContent = msg; $('#confError').hidden = false;
        if (r.error === 'ocupado') { const u = usuarios.find(x => x.nombre === quienElegido); if (u) u.reclamado = true; }
        return;
      }
      store.set(LS_YO, JSON.stringify({ nombre: r.yo, codigo: r.codigo }));
      dlgQuien.close();
      mostrarCodigo();
      cargar();
    } catch (err) {
      $('#confError').textContent = 'Sin conexión. Inténtalo de nuevo.'; $('#confError').hidden = false;
    } finally { b.disabled = false; }
  });

  $('#formLogin').addEventListener('submit', async e => {
    e.preventDefault();
    const codigo = e.target.codigo.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!codigo) return;
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const r = await apiPost({ action: 'login', usuario: quienElegido, codigo });
      if (!r.ok) { $('#loginError').hidden = false; return; }
      store.set(LS_YO, JSON.stringify({ nombre: r.yo, codigo }));
      dlgQuien.close();
      toast('¡Hola, ' + r.yo + '!');
      cargar();
    } catch (err) {
      $('#loginError').textContent = 'Sin conexión. Inténtalo de nuevo.'; $('#loginError').hidden = false;
    } finally { btn.disabled = false; }
  });

  /* ---------- menú de usuario ---------- */
  function pintarYo() {
    $('#yo').hidden = !yo;
    if (!yo) return;
    $('#yoNombre').textContent = yo;
    const av = $('#yoAvatar');
    av.textContent = iniciales(yo);
    av.style.setProperty('--h', hue(yo));
  }
  const menuYo = $('#menuYo');
  function cerrarMenuYo() { menuYo.hidden = true; $('#btnYo').setAttribute('aria-expanded', 'false'); resetSalir(); }
  $('#btnYo').addEventListener('click', e => {
    e.stopPropagation();
    menuYo.hidden = !menuYo.hidden;
    $('#btnYo').setAttribute('aria-expanded', String(!menuYo.hidden));
    if (menuYo.hidden) resetSalir();
  });
  document.addEventListener('click', e => { if (!menuYo.hidden && !e.target.closest('#yo')) cerrarMenuYo(); });

  function formatoCodigo(c) { c = String(c || ''); return c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c; }
  function mostrarCodigo() {
    const s = sesion();
    if (!s) return;
    $('#codigoTxt').textContent = formatoCodigo(s.codigo);
    $('#dlgCodigo').showModal();
  }
  $('#mnCodigo').addEventListener('click', () => { cerrarMenuYo(); mostrarCodigo(); });
  $('#btnCopiarCodigo').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#codigoTxt').textContent); toast('Código copiado'); }
    catch (e) { toast('No se pudo copiar; apúntalo a mano', true); }
  });
  document.addEventListener('click', e => { const b = e.target.closest('[data-cerrar-dlg]'); if (b) b.closest('dialog').close(); });

  $('#mnPersona').addEventListener('click', () => {
    cerrarMenuYo();
    $('#formPersona').reset();
    $('#personaError').hidden = true;
    $('#dlgPersona').showModal();
    $('#formPersona').nombre.focus();
  });
  $('#formPersona').addEventListener('submit', async e => {
    e.preventDefault();
    const nombre = e.target.nombre.value.trim();
    if (!nombre) return;
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const r = await apiPost({ action: 'addUser', nombre });
      if (!r.ok) {
        $('#personaError').textContent = r.error === 'existe' ? 'Ese nombre ya está en la lista.' : 'No se pudo añadir. Inténtalo de nuevo.';
        $('#personaError').hidden = false;
        return;
      }
      usuarios.push({ nombre: r.nombre, reclamado: false });
      guardarCache();
      $('#dlgPersona').close();
      toast(r.nombre + ' ya puede entrar con su nombre');
    } catch (err) {
      $('#personaError').textContent = 'Sin conexión.'; $('#personaError').hidden = false;
    } finally { btn.disabled = false; }
  });

  function resetSalir() { const b = $('#mnSalir'); delete b.dataset.seguro; b.textContent = '↩ Salir en este dispositivo'; }
  $('#mnSalir').addEventListener('click', e => {
    e.stopPropagation();
    const b = $('#mnSalir');
    if (!b.dataset.seguro) { b.dataset.seguro = '1'; b.textContent = '¿Seguro? Necesitarás tu código para volver'; return; }
    cerrarMenuYo();
    try { const g = JSON.parse(store.get('planes_push') || 'null'); if (g && g.token) apiPost({ action: 'unsubscribe', token: g.token }); } catch (err) {}
    store.del('planes_push');
    store.del(LS_YO);
    yo = null; notas = [];
    guardarCache();
    render();
    abrirQuien();
  });

  /* ---------- notas privadas ---------- */
  let notaPlan = null;
  document.addEventListener('click', async e => {
    const bn = e.target.closest('[data-nota]');
    if (bn) {
      notaPlan = bn.dataset.nota;
      const p = planes.find(x => x.id === notaPlan);
      $('#notaPlan').textContent = p ? (p.titulo || 'Plan sin título') : '';
      const otros = usuarios.map(u => u.nombre).filter(n => n.toLowerCase() !== (yo || '').toLowerCase()).sort((a, b) => a.localeCompare(b, 'es'));
      $('#notaPara').innerHTML = otros.length
        ? otros.map(n => `<label class="para-op"><input type="checkbox" value="${esc(n)}"><span class="avatar" style="--h:${hue(n)}">${esc(iniciales(n))}</span>${esc(n)}</label>`).join('')
        : '<p class="muted small">Todavía no hay más personas.</p>';
      $('#formNota').texto.value = '';
      $('#dlgNota').showModal();
      $('#formNota').texto.focus();
      return;
    }
    const bx = e.target.closest('[data-borrar-nota]');
    if (bx) {
      if (!bx.dataset.seguro) { bx.dataset.seguro = '1'; bx.textContent = '¿Borrar?'; bx.classList.add('nota__x--confirm'); return; }
      const id = bx.dataset.borrarNota;
      try {
        const r = await apiPost({ action: 'deleteNota', id });
        if (!r.ok) throw new Error(r.error);
        notas = notas.filter(n => n.id !== id);
        guardarCache(); render(); toast('Nota borrada');
      } catch (err) { toast('No se pudo borrar la nota', true); }
    }
  });
  $('#formNota').addEventListener('submit', async e => {
    e.preventDefault();
    const texto = e.target.texto.value.trim();
    if (!texto) return;
    const btn = $('#btnGuardarNota');
    btn.disabled = true;
    try {
      const para = [...document.querySelectorAll('#notaPara input:checked')].map(i => i.value);
      const r = await apiPost({ action: 'saveNota', planId: notaPlan, para, texto });
      if (!r.ok) throw new Error(r.error);
      notas.push(r.nota);
      guardarCache(); render();
      $('#dlgNota').close();
      toast(r.nota.para.length ? 'Nota guardada: la veréis tú y ' + r.nota.para.join(', ') : 'Nota guardada (solo tú la verás)');
    } catch (err) {
      toast(err.message === 'sesion' ? 'Tu sesión no es válida; vuelve a entrar' : 'No se pudo guardar la nota', true);
    } finally { btn.disabled = false; }
  });

  /* ---------- valoraciones ---------- */
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-rate] [data-pts]');
    if (!b) return;
    const planId = b.closest('[data-rate]').dataset.rate;
    const puntos = Number(b.dataset.pts);
    try {
      const r = await apiPost({ action: 'rate', planId, puntos });
      if (!r.ok) throw new Error(r.error);
      valoraciones[planId] = r.resumen;
      guardarCache(); render();
      toast('Has puntuado con ' + puntos + ' / 10');
    } catch (err) {
      toast(err.message === 'no_pasado' ? 'Solo se pueden valorar planes ya vividos'
        : err.message === 'no_apuntado' ? 'Solo pueden votar quienes estuvieron apuntados'
        : 'No se pudo guardar tu voto', true);
    }
  });
  document.addEventListener('mouseover', e => {
    const b = e.target.closest('[data-rate] [data-pts]');
    const cont = e.target.closest('[data-rate]');
    if (!cont) return;
    const n = b ? Number(b.dataset.pts) : 0;
    cont.querySelectorAll('[data-pts]').forEach(x => x.classList.toggle('hover', Number(x.dataset.pts) <= n));
  });
  document.addEventListener('mouseout', e => {
    const cont = e.target.closest('[data-rate]');
    if (cont && !cont.contains(e.relatedTarget)) cont.querySelectorAll('[data-pts]').forEach(x => x.classList.remove('hover'));
  });


  /* ---------- avisos en el móvil (Firebase Cloud Messaging) ---------- */
  const LS_PUSH = 'planes_push';          // {token, nombre, fecha}
  const LS_BANNER = 'planes_banner_avisos';
  const FB = window.PLANES_FIREBASE, VAPID = window.PLANES_VAPID;
  const esIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const instalada = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const pushSoportado = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function estadoPush() {
    if (!FB || !VAPID) return 'nofb';
    if (esIOS && !instalada()) return 'ios-navegador';
    if (!pushSoportado()) return 'no';
    if (Notification.permission === 'denied') return 'bloqueado';
    const g = (() => { try { return JSON.parse(store.get(LS_PUSH) || 'null'); } catch (e) { return null; } })();
    if (Notification.permission === 'granted' && g && g.token && yo && g.nombre === yo) return 'activo';
    return 'pendiente';
  }
  let fbListo = null;
  function cargarScript(src) {
    return new Promise((ok, ko) => { const sc = document.createElement('script'); sc.src = src; sc.onload = ok; sc.onerror = ko; document.head.appendChild(sc); });
  }
  function firebaseMsg() {
    if (!fbListo) fbListo = (async () => {
      await cargarScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
      await cargarScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
      if (!firebase.apps.length) firebase.initializeApp(FB);
      const reg = await navigator.serviceWorker.register('firebase-messaging-sw.js', { scope: './' });
      await navigator.serviceWorker.ready;
      const m = firebase.messaging();
      m.onMessage(pl => {   // con la app abierta: aviso dentro de la web y recarga
        const d = pl.data || {};
        toast((d.titulo || 'Aviso') + (d.cuerpo ? ' · ' + d.cuerpo : ''));
        cargar();
      });
      return { m, reg };
    })().catch(e => { fbListo = null; throw e; });
    return fbListo;
  }
  async function obtenerToken() {
    const { m, reg } = await firebaseMsg();
    return m.getToken({ vapidKey: VAPID, serviceWorkerRegistration: reg });
  }
  async function guardarToken(token) {
    const r = await apiPost({ action: 'subscribe', token, plataforma: esIOS ? 'ios' : /Android/i.test(navigator.userAgent) ? 'android' : 'otro' });
    if (!r.ok) throw new Error(r.error || 'api');
    store.set(LS_PUSH, JSON.stringify({ token, nombre: yo, fecha: Date.now() }));
  }
  async function activarAvisos() {
    const est = estadoPush();
    if (est !== 'pendiente' && est !== 'activo') { mostrarAyudaAvisos(est); return; }
    if (!yo) { toast('Primero elige quién eres', true); return; }
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { mostrarAyudaAvisos(perm === 'denied' ? 'bloqueado' : 'pendiente'); return; }
      toast('Activando avisos…');
      const token = await obtenerToken();
      if (!token) throw new Error('sin token');
      await guardarToken(token);
      pintarAvisosMovil();
      toast('🔔 ¡Avisos activados en este móvil!');
    } catch (e) {
      console.error('avisos', e);
      toast('No se pudieron activar los avisos. Inténtalo de nuevo', true);
    }
  }
  async function quitarAvisos() {
    const g = (() => { try { return JSON.parse(store.get(LS_PUSH) || 'null'); } catch (e) { return null; } })();
    try {
      if (g && g.token) await apiPost({ action: 'unsubscribe', token: g.token });
      const { m } = await firebaseMsg(); await m.deleteToken();
    } catch (e) { /* aunque falle, se olvida aquí */ }
    store.del(LS_PUSH);
    pintarAvisosMovil();
    toast('Avisos desactivados en este móvil');
  }
  function mostrarAyudaAvisos(est) {
    const c = $('#avisosCuerpo');
    $('#btnAvisosQuitar').hidden = est !== 'activo';
    if (est === 'ios-navegador') {
      c.innerHTML = `<h2>Añádela a tu pantalla de inicio</h2>
        <p class="muted">En iPhone, Apple solo permite avisos a las webs que se añaden como app. Es un momento:</p>
        <ol class="pasos">
          <li>Toca el botón <b>Compartir</b> <span class="ico-share" aria-hidden="true"></span> de Safari (abajo o arriba de la pantalla).</li>
          <li>Elige <b>«Añadir a pantalla de inicio»</b> y pulsa <b>Añadir</b>.</li>
          <li>Abre <b>Planes</b> desde el nuevo icono y toca <b>🔔 Activar avisos</b>.</li>
        </ol>`;
    } else if (est === 'bloqueado') {
      c.innerHTML = `<h2>Avisos bloqueados</h2>
        <p class="muted">Este móvil tiene bloqueadas las notificaciones de Planes. Para activarlas:</p>
        <ol class="pasos">
          <li><b>iPhone:</b> Ajustes → Notificaciones → Planes → Permitir notificaciones.</li>
          <li><b>Android:</b> mantén pulsado el icono de Planes → Información de la app → Notificaciones, o en Chrome: ⋮ → Configuración → Configuración de sitios → Notificaciones.</li>
        </ol>
        <p class="muted">Luego vuelve aquí y toca <b>🔔 Activar avisos</b>.</p>`;
    } else if (est === 'activo') {
      c.innerHTML = `<h2>🔔 Avisos activados</h2>
        <p class="muted">Este móvil recibirá avisos de planes nuevos, cambios de fecha, gente que se apunta, notas privadas para ti, el recordatorio la víspera y la petición de voto.</p>`;
    } else if (est === 'no' || est === 'nofb') {
      c.innerHTML = `<h2>Este navegador no admite avisos</h2>
        <p class="muted">Prueba desde Chrome en Android, o en iPhone añadiendo la web a la pantalla de inicio con Safari.</p>`;
    } else {
      c.innerHTML = `<h2>Activa los avisos</h2><p class="muted">Cuando el móvil pregunte, toca <b>Permitir</b>.</p>`;
    }
    $('#dlgAvisos').showModal();
  }
  function pintarAvisosMovil() {
    const est = estadoPush();
    const b = $('#mnAvisos');
    b.textContent = est === 'activo' ? '🔔 Avisos activados ✓' : est === 'ios-navegador' ? '🔔 Recibir avisos (instalar en iPhone)' : '🔔 Activar avisos en este móvil';
    const verBanner = !!yo && (est === 'pendiente' || est === 'ios-navegador') && store.get(LS_BANNER) !== 'no';
    $('#bannerAvisos').hidden = !verBanner;
    $('#mnInstalar').hidden = !instalarEvt;
  }
  $('#mnAvisos').addEventListener('click', () => {
    cerrarMenuYo();
    const est = estadoPush();
    if (est === 'activo') mostrarAyudaAvisos('activo'); else activarAvisos();
  });
  $('#btnAvisosQuitar').addEventListener('click', () => { $('#dlgAvisos').close(); quitarAvisos(); });
  $('#btnBannerAvisos').addEventListener('click', () => activarAvisos());
  $('#btnBannerCerrar').addEventListener('click', () => { store.set(LS_BANNER, 'no'); pintarAvisosMovil(); });

  // Android/ordenador: botón propio para instalar la app
  let instalarEvt = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); instalarEvt = e; pintarAvisosMovil(); });
  $('#mnInstalar').addEventListener('click', async () => {
    cerrarMenuYo();
    if (!instalarEvt) return;
    instalarEvt.prompt();
    try { await instalarEvt.userChoice; } catch (e) {}
    instalarEvt = null; pintarAvisosMovil();
  });
  window.addEventListener('appinstalled', () => { instalarEvt = null; pintarAvisosMovil(); toast('📲 App instalada'); });

  // si ya había permiso, renueva el token sin preguntar (una vez al día) y por si cambia de persona
  async function refrescarAvisos() {
    if (!yo || !pushSoportado() || Notification.permission !== 'granted' || (esIOS && !instalada())) return;
    const g = (() => { try { return JSON.parse(store.get(LS_PUSH) || 'null'); } catch (e) { return null; } })();
    if (g && g.nombre === yo && Date.now() - (g.fecha || 0) < 86400000) { firebaseMsg().catch(() => {}); return; }
    try { const t = await obtenerToken(); if (t) await guardarToken(t); pintarAvisosMovil(); } catch (e) { console.warn('avisos', e); }
  }

  // abrir un plan desde un aviso (?plan=ID) o desde el service worker
  let planPendiente = new URLSearchParams(location.search).get('plan');
  if (planPendiente || location.search.includes('app=1')) history.replaceState(null, '', location.pathname);
  function abrirPendiente() {
    if (!planPendiente || !planes.some(p => p.id === planPendiente)) return;
    const id = planPendiente; planPendiente = null;
    desplegados.add(id); render(); setTimeout(() => irA(id), 60);
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.tipo === 'abrir') {
      try { planPendiente = new URL(e.data.url).searchParams.get('plan'); } catch (err) {}
      cargar();
    }
  });

  /* ---------- inicio ---------- */
  if (!API || API.includes('PEGAR')) {
    status('Falta configurar la URL del Apps Script en config.js', true);
    render();
  } else if (!store.get(LS_CLAVE)) {
    render(); $('#empty').hidden = true; pedirClave(false);
  } else {
    cargar();
  }
})();
