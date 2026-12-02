import { api, element, formatTicket, stateLabel } from './common.js';

const status = document.getElementById('status');
const current = document.getElementById('current');
const view = document.body.dataset.view;
const socket = window.io?.(view === 'window' ? '/ventanilla' : '/');
const types = { hacerse: 'Toma de exámenes', retirar: 'Retiro de resultados', asesoria: 'Asesoría en caja' };
let pushConnected = false;

async function connectPush(handlers) {
  try {
    const cfg = await api('/api/realtime-config');
    if (cfg.provider !== 'pusher' || !cfg.key) return false;
    if (!window.Pusher) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://js.pusher.com/8.2.0/pusher.min.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    const pusher = new window.Pusher(cfg.key, { cluster: cfg.cluster });
    const channel = pusher.subscribe('medicos');
    for (const [ev, fn] of Object.entries(handlers)) channel.bind(ev, fn);
    pushConnected = true;
    return true;
  } catch {
    return false;
  }
}

function connectionError() {
  status.textContent = 'Conexión interrumpida. Reconectando…';
}

function showTicket(ticket, label, empty = '—') {
  current.replaceChildren(element('span', '', label));
  current.append(element(ticket ? 'strong' : 'span', ticket ? '' : 'state', ticket ? formatTicket(ticket.numero_turno) : empty));
  if (ticket) {
    const location = ticket.ventanilla ? ` · Ventanilla ${ticket.ventanilla}` : '';
    current.append(element('span', 'state', `${stateLabel[ticket.estado]}${location}`));
    if (ticket.tipo) current.append(element('span', 'state', types[ticket.tipo]));
    if (ticket.paciente) {
      const ci = ticket.cedula ? ` · C.I. ${ticket.cedula}` : '';
      current.append(element('span', 'state', `${ticket.paciente}${ci}`));
    }
    if (ticket.acepto_datos) current.append(element('span', 'state', '✓ Protección de datos aceptada'));
  }
}

function tv() {
  const list = document.getElementById('turns');
  const emptyQueue = document.getElementById('tv-no-queue');
  const callEmpty = document.getElementById('tv-call-empty');
  const callDetail = document.getElementById('tv-call-detail');
  const callNumber = document.getElementById('tv-call-number');
  const callWindow = document.getElementById('tv-call-window');
  const other = document.getElementById('tv-other');
  const otherTicket = document.getElementById('tv-other-ticket');
  const video = document.getElementById('tv-video');
  const cover = document.getElementById('tv-cover');
  const audioBtn = document.getElementById('tv-audio-btn');
  let offset = 0;
  let audioEnabled = false;
  let audioCtx = null;
  let tvInitialized = false;
  const knownCalling = new Set();
  const speakQueue = [];
  let speaking = false;

  if (audioBtn) {
    audioBtn.addEventListener('click', async () => {
      audioEnabled = true;
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') await audioCtx.resume();
      } catch {}
      audioBtn.textContent = 'Audio activo';
      audioBtn.disabled = true;
    });
  }

  function chime() {
    if (!audioCtx) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        const now = audioCtx.currentTime;
        const playTone = (freq, start, dur) => {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.001, start);
          gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(start);
          osc.stop(start + dur);
        };
        playTone(880, now, 0.22);
        playTone(660, now + 0.2, 0.35);
        setTimeout(resolve, 550);
      } catch {
        resolve();
      }
    });
  }

  async function processSpeakQueue() {
    if (speaking || !speakQueue.length) return;
    speaking = true;
    while (speakQueue.length) {
      const text = speakQueue.shift();
      await chime();
      if ('speechSynthesis' in window) {
        await new Promise((resolve) => {
          const u = new SpeechSynthesisUtterance(text);
          const voices = window.speechSynthesis.getVoices();
          const esVoice = voices.find((v) => v.lang.startsWith('es'));
          if (esVoice) u.voice = esVoice;
          u.lang = esVoice?.lang || 'es-ES';
          u.rate = 0.95;
          u.onend = resolve;
          u.onerror = resolve;
          window.speechSynthesis.speak(u);
          setTimeout(resolve, 6000);
        });
      }
    }
    speaking = false;
  }

  function announceTicket(ticket) {
    if (!audioEnabled || !ticket) return;
    const num = formatTicket(ticket.numero_turno);
    speakQueue.push(`Turno ${num}, por favor acercarse a la ventanilla ${ticket.ventanilla}.`);
    processSpeakQueue();
  }

  function renderTv(tickets) {
    if (!Array.isArray(tickets)) return;
    const waiting = tickets.filter((ticket) => ticket.estado === 'esperando');
    const calling = tickets.filter((ticket) => ticket.estado === 'atendiendo')
      .sort((a, b) => b.numero_turno - a.numero_turno);
    const [latest, second] = calling;

    if (!tvInitialized) {
      calling.forEach((t) => knownCalling.add(`${t.id}-${t.ventanilla}`));
      tvInitialized = true;
    } else {
      calling.forEach((t) => {
        const key = `${t.id}-${t.ventanilla}`;
        if (!knownCalling.has(key)) {
          knownCalling.add(key);
          announceTicket(t);
        }
      });
    }
    list.replaceChildren(...waiting.map((ticket) => element('li', 'turn-card', formatTicket(ticket.numero_turno))));
    emptyQueue.hidden = waiting.length > 0;
    callDetail.hidden = !latest;
    callEmpty.hidden = !!latest;
    if (latest) {
      callNumber.textContent = formatTicket(latest.numero_turno);
      callWindow.textContent = latest.ventanilla;
    }
    other.hidden = !second;
    if (second) otherTicket.textContent = `${formatTicket(second.numero_turno)} · Ventanilla ${second.ventanilla}`;
    offset = 0;
    list.scrollTo({ left: 0, behavior: 'instant' });
  }
  socket?.on('turnos_activos_tv', renderTv);
  connectPush({
    turnos_actualizados: () => fetch('/api/turnos/activos-tv').then((r) => (r.ok ? r.json() : null)).then((d) => d && renderTv(d)).catch(() => { }),
    tv_media_actualizado: () => syncTvMedia(),
  });
  let tvPlaylist = [];
  let tvIndex = 0;
  async function syncTvMedia() {
    try {
      const res = await fetch('/api/tv/media');
      if (!res.ok) return;
      const items = await res.json();
      const videos = items.filter((i) => i.tipo === 'video' && Number(i.activa) !== 0);
      const videoEl = document.getElementById('tv-video');
      const coverEl = document.getElementById('tv-cover');
      if (!videoEl) return;
      if (!videos.length) {
        tvPlaylist = [];
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.hidden = true;
        if (coverEl) coverEl.hidden = false;
        return;
      }
      tvPlaylist = videos;
      if (tvIndex >= tvPlaylist.length) tvIndex = 0;
      const playAt = (idx) => {
        tvIndex = idx % tvPlaylist.length;
        const item = tvPlaylist[tvIndex];
        videoEl.loop = tvPlaylist.length === 1;
        videoEl.hidden = false;
        if (coverEl) coverEl.hidden = true;
        if (videoEl.getAttribute('src') !== item.url) {
          videoEl.src = item.url;
          videoEl.play().catch(() => { });
        }
      };
      videoEl.onended = () => {
        if (!tvPlaylist.length) return;
        if (tvPlaylist.length === 1) {
          videoEl.currentTime = 0;
          videoEl.play().catch(() => { });
        } else {
          playAt(tvIndex + 1);
        }
      };
      playAt(0);
    } catch { }
  }
  socket?.on('tv_media_actualizado', syncTvMedia);
  if (status) status.hidden = true;
  syncTvMedia();
  fetch('/api/turnos/activos-tv').then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (d) { status.hidden = true; renderTv(d); }
  }).catch(() => { });
  setInterval(async () => {
    if (pushConnected || document.hidden) return;
    try {
      const res = await fetch('/api/turnos/activos-tv');
      if (res.ok) {
        status.hidden = true;
        renderTv(await res.json());
      }
    } catch { }
  }, 3000);
  socket?.on('connect', () => { status.hidden = true; });
  socket?.on('disconnect', () => { status.hidden = false; });
  setInterval(() => {
    if (list.children.length <= 5) return;
    offset = offset + 5 < list.children.length ? offset + 5 : 0;
    const card = list.children[offset];
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    list.scrollTo({ left: card.offsetLeft, behavior: reduced ? 'instant' : 'smooth' });
  }, 5000);
}

function desk() {
  const next = document.getElementById('next');
  const selectors = [...document.querySelectorAll('[name=window]')];
  const query = Number(new URLSearchParams(location.search).get('v'));
  if ([1, 2].includes(query)) selectors[query - 1].checked = true;
  const selected = () => Number(selectors.find((input) => input.checked).value);
  let active = [];
  let busy = false;
  let loaded = false;
  function draw() {
    const waiting = active.filter((ticket) => ticket.estado === 'esperando').length;
    const ticket = active.find((item) => item.ventanilla === selected() && item.estado === 'atendiendo');
    showTicket(ticket, 'Turno actual', 'Sin paciente');
    next.disabled = busy || !loaded || !waiting;
    selectors.forEach((input) => { input.disabled = busy; });
    if (!socket?.connected && !loaded) return connectionError();
    status.textContent = waiting ? `${waiting} ${waiting === 1 ? 'turno en espera' : 'turnos en espera'}` : 'No hay pacientes en espera.';
    if (finishBtn) finishBtn.hidden = !active.some((t) => t.estado === 'atendiendo' && t.ventanilla === selected());
  }
  showTicket(null, 'Turno actual', 'Sin paciente');
  selectors.forEach((input) => input.addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('v', selected());
    history.replaceState(null, '', url);
    draw();
  }));
  const queueEl = document.getElementById('desk-queue');
  const patientsEl = document.getElementById('desk-patients');
  const finishBtn = document.getElementById('finish');
  const tvVideoStatus = document.getElementById('tv-video-status');
  const tvMediaList = document.getElementById('tv-media-list');
  const tvUploadInput = document.getElementById('tv-upload');
  const tvUploadBtn = document.getElementById('tv-upload-btn');
  async function loadTvMedia() {
    if (!tvMediaList) return;
    try {
      const mediaRes = await fetch('/api/tv/media');
      const items = await mediaRes.json();
      const activeList = items.filter((i) => Number(i.activa) !== 0);
      const activeItem = activeList.find((i) => i.tipo === 'video') || activeList[0];
      if (tvVideoStatus) {
        tvVideoStatus.textContent = activeItem
          ? `Reproduciendo ahora: ${activeItem.nombre}`
          : 'TV en portada de bienvenida (sin videos en reproducción).';
      }
      if (!items.length) {
        tvMediaList.replaceChildren(element('p', 'state', 'No hay videos ni imágenes en la biblioteca.'));
        return;
      }
      let dragIndex = -1;
      async function saveOrder(newItems) {
        await fetch('/api/tv/media/reorder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: newItems.map((x) => x.id) }),
        });
        loadTvMedia();
      }
      async function toggleActive(id, activa) {
        await fetch(`/api/tv/media/${id}/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ activa }),
        });
        loadTvMedia();
      }

      const nodes = [];
      const hActive = element('h3', '', 'En reproducción en TV');
      hActive.style.marginTop = '1rem';
      nodes.push(hActive);

      if (!activeList.length) {
        nodes.push(element('p', 'state', 'Ningún archivo en reproducción. Elige uno de la biblioteca abajo.'));
      } else {
        activeList.forEach((item, index) => {
          const row = element('div', 'queue-row');
          row.draggable = true;
          row.style.cursor = 'grab';
          row.addEventListener('dragstart', () => { dragIndex = index; row.style.opacity = '0.5'; });
          row.addEventListener('dragend', () => { row.style.opacity = ''; });
          row.addEventListener('dragover', (e) => e.preventDefault());
          row.addEventListener('drop', (e) => {
            e.preventDefault();
            if (dragIndex < 0 || dragIndex === index) return;
            const next = [...activeList];
            const [moved] = next.splice(dragIndex, 1);
            next.splice(index, 0, moved);
            saveOrder(next);
          });

          const info = element('div', '');
          info.append(
            element('strong', '', `${index + 1}. ${item.nombre}`),
            element('div', 'state', `${item.tipo === 'video' ? 'Video' : 'Imagen'}${activeItem?.id === item.id ? ' · En reproducción' : ''}`),
          );

          const actions = element('div', '');
          actions.style.display = 'flex';
          actions.style.gap = '.4rem';
          actions.style.alignItems = 'center';

          const upBtn = element('button', 'button secondary', '↑');
          upBtn.type = 'button';
          upBtn.disabled = index === 0;
          upBtn.addEventListener('click', () => {
            const next = [...activeList];
            [next[index - 1], next[index]] = [next[index], next[index - 1]];
            saveOrder(next);
          });

          const downBtn = element('button', 'button secondary', '↓');
          downBtn.type = 'button';
          downBtn.disabled = index === activeList.length - 1;
          downBtn.addEventListener('click', () => {
            const next = [...activeList];
            [next[index], next[index + 1]] = [next[index + 1], next[index]];
            saveOrder(next);
          });

          const stopBtn = element('button', 'button secondary', 'Quitar');
          stopBtn.type = 'button';
          stopBtn.addEventListener('click', () => toggleActive(item.id, false));

          actions.append(upBtn, downBtn, stopBtn);
          row.append(info, actions);
          nodes.push(row);
        });
      }

      const hLib = element('h3', '', 'Biblioteca de archivos');
      hLib.style.marginTop = '1.25rem';
      nodes.push(hLib);

      items.forEach((item) => {
        const isActive = Number(item.activa) !== 0;
        const row = element('div', 'queue-row');
        const info = element('div', '');
        info.append(
          element('strong', '', item.nombre),
          element('div', 'state', `${item.tipo === 'video' ? 'Video' : 'Imagen'}${isActive ? ' · Activo en TV' : ''}`),
        );
        const actions = element('div', '');
        actions.style.display = 'flex';
        actions.style.gap = '.4rem';
        actions.style.alignItems = 'center';

        if (!isActive) {
          const playBtn = element('button', 'button primary', 'Reproducir en TV');
          playBtn.type = 'button';
          playBtn.addEventListener('click', () => toggleActive(item.id, true));
          actions.append(playBtn);
        }

        const delBtn = element('button', 'button secondary', 'Eliminar');
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          delBtn.disabled = true;
          await fetch(`/api/tv/media/${item.id}`, { method: 'DELETE' });
          loadTvMedia();
        });
        actions.append(delBtn);
        row.append(info, actions);
        nodes.push(row);
      });

      tvMediaList.replaceChildren(...nodes);
    } catch { }
  }
  if (tvUploadBtn && tvUploadInput) {
    tvUploadBtn.addEventListener('click', async () => {
      const file = tvUploadInput.files?.[0];
      if (!file) return alert('Selecciona un video MP4 o una imagen.');
      tvUploadBtn.disabled = true;
      tvUploadBtn.textContent = 'Subiendo…';
      try {
        const cfgRes = await fetch('/api/tv/media/upload-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, contentType: file.type || 'application/octet-stream' }),
        });
        if (!cfgRes.ok) throw new Error('No se pudo preparar la subida.');
        const { uploadUrl, accessKey, publicUrl, nombre, tipo } = await cfgRes.json();
        const putRes = await fetch(uploadUrl, {
          method: 'PUT',
          headers: { AccessKey: accessKey, 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (!putRes.ok) throw new Error('Error subiendo a Bunny.net.');
        const regRes = await fetch('/api/tv/media/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: publicUrl, tipo, nombre }),
        });
        if (!regRes.ok) throw new Error('Error registrando en base de datos.');
        tvUploadInput.value = '';
        loadTvMedia();
      } catch (err) {
        if (tvVideoStatus) tvVideoStatus.textContent = err.message || 'Error al subir el archivo.';
      } finally {
        tvUploadBtn.disabled = false;
        tvUploadBtn.textContent = 'Subir a TV';
      }
    });
  }
  document.querySelectorAll('.desk-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      document.querySelectorAll('.desk-tab').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      ['atencion', 'clientes', 'tv'].forEach((id) => {
      ['atencion', 'clientes', 'tv', 'qr'].forEach((id) => {
        const panel = document.getElementById(`tab-${id}`);
        if (panel) panel.hidden = id !== target;
      });
      if (target === 'clientes') loadPatients();
      if (target === 'tv') loadTvMedia();
    });
  });
  async function refreshDesk() {
    try {
      const res = await fetch('/api/turnos/ventanilla');
      if (!res.ok) return;
      const tickets = await res.json();
      active = Array.isArray(tickets) ? tickets : [];
      loaded = true;
      draw();
      drawQueue();
      loadPatients();
    } catch { }
  }
  refreshDesk();
  connectPush({ turnos_actualizados: () => refreshDesk() });
  setInterval(() => { if (!pushConnected && !document.hidden) refreshDesk(); }, 3000);
  if (finishBtn) {
    finishBtn.addEventListener('click', async () => {
      const desk = selected();
      const mine = active.find((t) => t.estado === 'atendiendo' && t.ventanilla === desk);
      if (!mine) return;
      finishBtn.disabled = true;
      await fetch('/api/turno/cancelar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: mine.id }),
      });
      finishBtn.disabled = false;
      refreshDesk();
    });
  }
  async function loadPatients() {
    if (!patientsEl) return;
    try {
      const res = await fetch('/api/pacientes');
      const list = await res.json();
      patientsEl.replaceChildren(...list.map((p) => {
        const card = element('details', 'desk-panel');
        card.style.padding = '1rem';
        const summary = document.createElement('summary');
        summary.style.cssText = 'cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:1rem';
        const left = element('div', '');
        left.append(
          element('strong', '', `${p.nombre} · C.I. ${p.cedula}`),
          element('div', 'state', `${p.telefono || 'Sin teléfono'}${p.acepto_datos ? ' · ✓ Datos aceptados' : ''}`),
        );
        summary.append(left, element('span', 'state', `${p.turnos?.length || 0} atenciones ▾`));
        card.append(summary);

        const turnsWrap = element('div', 'form-stack');
        turnsWrap.style.marginTop = '.75rem';
        const allTurns = p.turnos || [];
        let limit = 5;
        function renderTurns() {
          const slice = allTurns.slice(0, limit);
          const rows = slice.map((t) => {
            const tRow = element('div', 'queue-row');
            tRow.style.cursor = 'pointer';
            tRow.title = 'Clic para subir PDF';
            const tInfo = element('div', '');
            tInfo.append(
              element('strong', '', `Turno ${formatTicket(t.numero_turno)} · ${t.fecha}`),
              element('div', 'state', `${types[t.tipo] || t.tipo} · ${t.estado}${t.pdf_url ? ' · PDF cargado ✓' : ' · Clic para subir PDF'}`),
            );
            const fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = 'application/pdf';
            fileInput.hidden = true;
            fileInput.addEventListener('change', async () => {
              const file = fileInput.files?.[0];
              if (!file) return;
              tInfo.lastChild.textContent = 'Subiendo PDF a Bunny.net…';
              const r = await fetch(`/api/turno/${t.id}/pdf`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/pdf' },
                body: file,
              });
              if (r.ok) loadPatients();
              else tInfo.lastChild.textContent = 'Error al subir PDF';
            });
            tRow.addEventListener('click', (e) => {
              if (e.target.closest('a, button')) return;
              fileInput.click();
            });
            const tActions = element('div', '');
            tActions.style.cssText = 'display:flex;gap:.5rem;flex-wrap:wrap;align-items:center';
            if (t.pdf_url) {
              const viewLink = element('a', 'button secondary', 'Ver PDF');
              viewLink.href = t.pdf_url;
              viewLink.target = '_blank';
              const waBtn = element('button', 'button primary', 'Enviar WhatsApp');
              waBtn.type = 'button';
              waBtn.addEventListener('click', async () => {
                waBtn.disabled = true;
                waBtn.textContent = 'Enviando…';
                const r = await fetch(`/api/turno/${t.id}/whatsapp`, { method: 'POST' });
                const data = await r.json().catch(() => ({}));
                waBtn.disabled = false;
                waBtn.textContent = r.ok ? 'Enviado ✓' : (data.error || 'Error');
              });
              tActions.append(viewLink, waBtn);
            }
            tRow.append(fileInput, tInfo, tActions);
            return tRow;
          });
          if (allTurns.length > limit) {
            const moreBtn = element('button', 'button secondary', `Ver más (${allTurns.length - limit} restantes)`);
            moreBtn.type = 'button';
            moreBtn.addEventListener('click', () => { limit += 5; renderTurns(); });
            rows.push(moreBtn);
          }
          if (!allTurns.length) rows.push(element('p', 'state', 'Sin atenciones registradas aún.'));
          turnsWrap.replaceChildren(...rows);
        }
        renderTurns();
        card.append(turnsWrap);
        return card;
      }));
    } catch { }
  }
  function drawQueue() {
    if (!queueEl) return;
    if (!active.length) {
      queueEl.replaceChildren(element('p', 'state', 'No hay turnos en cola.'));
      return;
    }
    queueEl.replaceChildren(...active.map((t) => {
      const row = element('div', 'queue-row');
      const info = element('div', '');
      info.append(
        element('strong', '', `${formatTicket(t.numero_turno)} · ${t.paciente || 'Paciente'}`),
        element('div', 'state', `${types[t.tipo] || t.tipo}${t.ventanilla ? ` · Ventanilla ${t.ventanilla}` : ''}${t.acepto_datos ? ' · ✓ Datos aceptados' : ''}`),
      );
      const copyBar = element('div', '');
      copyBar.style.cssText = 'display:flex;flex-wrap:wrap;gap:.35rem;margin-top:.4rem';
      const addCopy = (label, val) => {
        if (!val) return;
        const b = element('button', 'chip', `Copiar ${label}`);
        b.type = 'button';
        b.style.cssText = 'font-size:.75rem;padding:.2rem .55rem;cursor:pointer';
        b.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(String(val)); } catch {}
          b.textContent = `✓ ${label}`;
          setTimeout(() => { b.textContent = `Copiar ${label}`; }, 1400);
        });
        copyBar.append(b);
      };
      addCopy('Nombre', t.paciente);
      addCopy('Cédula', t.cedula);
      addCopy('Teléfono', t.telefono);
      if (copyBar.children.length) info.append(copyBar);
      const actions = element('div', '');
      actions.style.cssText = 'display:flex;gap:.5rem;flex-shrink:0';
      if (t.estado === 'esperando') {
        const callBtn = element('button', 'button primary', 'Llamar');
        callBtn.type = 'button';
        callBtn.addEventListener('click', async () => {
          callBtn.disabled = true;
          await fetch('/api/turno/atender', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ventanilla: selected() }),
          });
          refreshDesk();
        });
        actions.append(callBtn);
      }
      const cancelBtn = element('button', 'button secondary', 'Cancelar');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', async () => {
        cancelBtn.disabled = true;
        await fetch('/api/turno/cancelar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: t.id }),
        });
        refreshDesk();
      });
      actions.append(cancelBtn);
      row.append(info, actions);
      return row;
    }));
  }
  socket?.on('turnos_activos_completos', (tickets) => {
    active = Array.isArray(tickets) ? tickets : [];
    loaded = true;
    draw();
    if (finishBtn) {
      const desk = selected();
      finishBtn.hidden = !active.some((t) => t.estado === 'atendiendo' && t.ventanilla === desk);
    }
    drawQueue();
    loadPatients();
  });
  socket?.on('disconnect', () => { loaded = false; draw(); });
  next.addEventListener('click', async () => {
    if (busy) return;
    const releaseAt = Date.now() + 2000;
    busy = true;
    draw();
    let errorMessage;
    try {
      await api('/api/turno/atender', { ventanilla: selected() });
    } catch (error) {
      errorMessage = error.message;
      status.textContent = errorMessage;
    }
    setTimeout(() => {
      busy = false;
      draw();
      if (errorMessage) status.textContent = errorMessage;
    }, Math.max(0, releaseAt - Date.now()));
  });
}

function mobile() {
  const query = new URLSearchParams(location.search);
  const token = query.get('turnoId') || query.get('t') || '';
  const instruction = document.getElementById('instruction');
  const valid = /^[A-Za-z0-9_-]{24}$/.test(token);
  let version = 0;
  let polling = false;
  let notFound = false;
  function draw(ticket) {
    showTicket(ticket, 'Tu número');
    const instructions = {
      esperando: 'Permanece en la sala de espera hasta que llamen tu turno.',
      atendiendo: `Acércate a la ventanilla ${ticket.ventanilla}.`,
      completado: 'Ya fue atendido.',
    };
    instruction.textContent = instructions[ticket.estado] || '';
    if (ticket.estado === 'atendiendo') {
      instruction.style.fontSize = '1.65rem';
      instruction.style.fontWeight = '750';
      instruction.style.color = '#163a2e';
      instruction.style.background = '#e6f4ef';
      instruction.style.padding = '1rem 1.25rem';
      instruction.style.borderRadius = '14px';
      instruction.style.border = '2px solid #298264';
    } else {
      instruction.style.cssText = '';
    }
    status.textContent = 'Seguimiento en vivo';
  }
  showTicket(null, 'Tu número');
  if (!valid) {
    socket?.disconnect();
    status.textContent = token ? 'Turno no encontrado.' : 'Escanea el QR del kiosco para consultar tu turno.';
    return;
  }
  socket?.on('turno_actualizado', (ticket) => {
    version += 1;
    draw(ticket);
  });
  socket?.on('connect', () => socket.emit('seguir_turno', token));
  async function refresh() {
    if (polling || notFound) return;
    polling = true;
    const requestVersion = version;
    try {
      const ticket = await api(`/api/turno/${token}`);
      if (requestVersion === version) draw(ticket);
    } catch (error) {
      if (requestVersion === version) {
        notFound = error.status === 404;
        status.textContent = error.message;
      }
    } finally {
      polling = false;
    }
  }
  connectPush({ turnos_actualizados: () => refresh() });
  setInterval(() => { if (!pushConnected && !document.hidden) refresh(); }, 2500);
  refresh();
}

socket?.on('disconnect', connectionError);
socket?.on('connect_error', connectionError);
({ tv, window: desk, mobile })[view]?.();
if (socket || view !== 'window') ({ tv, window: desk, mobile })[view]();
else connectionError();
