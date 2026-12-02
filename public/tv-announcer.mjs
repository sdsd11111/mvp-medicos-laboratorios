// Lógica pura del anuncio por voz de la TV. Sin DOM ni Web APIs para poder probarla.
// El adaptador de voz/timbre se inyecta desde live.js.

const UNITS = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete',
  'dieciocho', 'diecinueve', 'veinte',
];
const TWENTIES = [
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco',
  'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve',
];
const TENS = ['', '', 'veinte', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const HUNDREDS = [
  '', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos',
  'seiscientos', 'setecientos', 'ochocientos', 'novecientos',
];

export function numberToWords(value) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 21) return UNITS[n];
  if (n < 30) return TWENTIES[n - 20];
  if (n < 100) {
    const rest = n % 10;
    return rest ? `${TENS[Math.floor(n / 10)]} y ${UNITS[rest]}` : TENS[Math.floor(n / 10)];
  }
  if (n === 100) return 'cien';
  if (n < 1000) {
    const rest = n % 100;
    const head = HUNDREDS[Math.floor(n / 100)];
    return rest ? `${head} ${numberToWords(rest)}` : head;
  }
  return String(n);
}

export function callKey(ticket, day = '') {
  const id = Number(ticket?.id);
  if (Number.isInteger(id) && id > 0) return `#${id}:${Number(ticket?.ventanilla)}`;
  const number = Number(ticket?.numero_turno);
  const desk = Number(ticket?.ventanilla);
  return `${day ? `${day}:` : ''}${number}:${desk}`;
}

const cleanName = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 60);

export function announcementText(ticket, { withName = true } = {}) {
  const number = Number(ticket?.numero_turno);
  if (!Number.isFinite(number) || number < 0) return '';
  const desk = Number(ticket?.ventanilla);
  const name = withName ? cleanName(ticket?.paciente) : '';
  const who = name ? `, ${name}` : '';
  const destination = Number.isInteger(desk) && desk > 0
    ? ` Por favor, acérquese a la ventanilla ${numberToWords(desk)}.`
    : '';
  return `Turno número ${numberToWords(number)}${who}.${destination}`;
}

// Prioriza voces en español local y de calidad conocida; nunca expone datos del paciente.
export function pickSpanishVoice(voices = []) {
  const scored = [];
  for (const voice of Array.isArray(voices) ? voices : []) {
    const lang = String(voice?.lang || '').toLowerCase().replace('_', '-');
    if (!lang.startsWith('es')) continue;
    let score = 10;
    if (lang === 'es-ec') score += 70;
    else if (lang.startsWith('es-419')) score += 60;
    else if (lang === 'es-co') score += 55;
    else if (lang === 'es-mx') score += 50;
    else if (lang === 'es-us') score += 45;
    else if (lang === 'es-es') score += 35;
    else if (lang.startsWith('es-')) score += 25;
    if (voice.localService) score += 25;
    if (/natural|neural|enhanced|premium/i.test(voice.name || '')) score += 12;
    scored.push({ score, name: voice.name || '', voice });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored[0]?.voice || null;
}

const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Bogota' });
const localDay = () => dayFormat.format(new Date());

/**
 * Motor de anuncios: recibe la foto completa de turnos y decide qué anunciar.
 * - No repite un turno ya anunciado (clave día:número:ventanilla; los números
 *   se reinician cada día y la TV puede quedar encendida varios días).
 * - El primer sync solo "ceba" el estado para no anunciar al encender la TV.
 * - Timbre antes de la voz, dos repeticiones y pausa entre ellas.
 */
export function createAnnouncer({
  speak,
  chime = async () => {},
  isEnabled = () => true,
  cancel = () => {},
  wait = defaultWait,
  today = localDay,
  repeat = 2,
  gapMs = 900,
  chimeLeadMs = 250,
  maxQueue = 8,
  withName = true,
  onState = () => {},
} = {}) {
  let known = new Set();
  let primed = false;
  let queue = [];
  let last = null;
  let running = false;

  function prune(keep = []) {
    if (known.size <= 1000) return;
    known = new Set([...[...known].slice(-500), ...keep]);
  }

  function finishQueue() {
    running = false;
    onState({ type: 'idle' });
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        if (!isEnabled()) {
          queue = [];
          break;
        }
        const item = queue.shift();
        last = { ticket: item.ticket, text: item.text };
        onState({ type: 'speaking', ticket: item.ticket, text: item.text });
        try {
          await chime();
        } catch { /* el timbre nunca bloquea la voz */ }
        if (chimeLeadMs) await wait(chimeLeadMs);
        for (let index = 0; index < item.repeats; index += 1) {
          if (!isEnabled()) break;
          try {
            await speak(item.text);
          } catch { /* una voz que falla no detiene la cola */ }
          if (index < item.repeats - 1) await wait(gapMs);
        }
      }
    } finally {
      finishQueue();
    }
  }

  function enqueue(ticket, repeats) {
    const text = announcementText(ticket, { withName });
    if (!text || !isEnabled() || queue.length >= maxQueue) return false;
    queue.push({ ticket, text, repeats });
    void drain();
    return true;
  }

  return {
    /** Marca lo que ya está en pantalla sin anunciarlo (encendido, reconexión). */
    prime(tickets) {
      const day = today();
      if (Array.isArray(tickets)) tickets.filter((t) => t?.estado === 'atendiendo').forEach((t) => known.add(callKey(t, day)));
      primed = true;
      return this;
    },
    sync(tickets) {
      if (!Array.isArray(tickets)) return { queued: 0 };
      const day = today();
      const calls = tickets
        .filter((ticket) => ticket?.estado === 'atendiendo' && Number.isFinite(Number(ticket.numero_turno)) && Number(ticket.ventanilla) > 0)
        .map((ticket) => ({
          id: Number(ticket.id) > 0 ? Number(ticket.id) : null,
          numero_turno: Number(ticket.numero_turno),
          ventanilla: Number(ticket.ventanilla),
          paciente: cleanName(ticket.paciente),
        }))
        .sort((a, b) => a.numero_turno - b.numero_turno);
      if (!primed) {
        calls.forEach((ticket) => known.add(callKey(ticket, day)));
        primed = true;
        return { queued: 0 };
      }
      const fresh = calls.filter((ticket) => !known.has(callKey(ticket, day)));
      if (!isEnabled()) {
        // Sonar apagado: se marcan para no reproducir llamadas viejas al activarlo.
        fresh.forEach((ticket) => known.add(callKey(ticket, day)));
        prune(calls.map((ticket) => callKey(ticket, day)));
        return { queued: 0 };
      }
      let queued = 0;
      for (const ticket of fresh) {
        // Si la cola está llena se deja sin marcar: el siguiente sync lo reintenta,
        // así nunca se pierde un turno por un pico de llamadas simultáneas.
        if (!enqueue(ticket, repeat)) continue;
        known.add(callKey(ticket, day));
        queued += 1;
      }
      prune(calls.map((ticket) => callKey(ticket, day)));
      return { queued };
    },
    repeatLast() {
      if (!last) return false;
      return enqueue(last.ticket, 1);
    },
    stop() {
      queue = [];
      try { cancel(); } catch { /* sin voz disponible */ }
    },
    get lastCall() {
      return last;
    },
  };
}
