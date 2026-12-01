import { api, dateText, element, formatTicket, money, requestKey } from './common.js';
import { kioskRoutes } from './kiosco-rutas.mjs';

const screen = document.querySelector('#screen');
const message = document.querySelector('#message');
const restart = document.querySelector('#restart');
const steps = document.querySelector('#steps');
const methods = [['ahorrita', 'Ahorrita'], ['duna', 'Duna'], ['megonline', 'Megonline'], ['efectivo', 'Efectivo']];
const idleMs = 30000;
const storageKey = 'medcos-kiosco';
const requestedPage = Object.keys(kioskRoutes).find((key) => kioskRoutes[key] === location.pathname) || 'home';
const pageTitle = {
  home: 'Kiosco de atención', document: 'Identificación', register: 'Registro de paciente',
  menu: 'Servicios', exams: 'Selección de exámenes', pay: 'Pago simulado', results: 'Retiro de resultados', ticket: 'Turno asignado',
};
document.title = `MÉDICOS · ${pageTitle[requestedPage]}`;
let session, page, idle, pending;

function newSession() {
  return { cedula: '', name: '', selected: [], exams: [], payAttempts: {}, withdrawal: requestKey(), expires: Date.now() + idleMs };
}

function save() {
  sessionStorage.setItem(storageKey, JSON.stringify(session));
}

function navigate(next, replace = false) {
  save();
  pending?.abort();
  pending = null;
  clearTimeout(idle);
  if (replace) location.replace(kioskRoutes[next]);
  else location.assign(kioskRoutes[next]);
}

function announce(text, kind = 'error') {
  message.textContent = text;
  message.dataset.kind = kind;
  message.hidden = !text;
}

function touch(event) {
  clearTimeout(idle);
  if (!page || page === 'home') return;
  if (Date.now() >= session.expires) {
    event.preventDefault();
    event.stopImmediatePropagation();
    reset();
    return;
  }
  session.expires = Date.now() + idleMs;
  save();
  idle = setTimeout(reset, idleMs);
}

function reset() {
  pending?.abort();
  pending = null;
  clearTimeout(idle);
  page = 'home';
  sessionStorage.removeItem(storageKey);
  if (location.pathname === kioskRoutes.home) show('home');
  else location.replace(kioskRoutes.home);
}

function render(title, description, body) {
  screen.innerHTML = `<h1 tabindex="-1"></h1><p class="intro"></p>${body}`;
  screen.querySelector('h1').textContent = title;
  screen.querySelector('.intro').textContent = description;
  screen.querySelector('h1').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function show(next, data) {
  page = next;
  const phase = { document: 1, register: 1, menu: 2, exams: 2, pay: 2, results: 2, ticket: 3 }[page];
  restart.hidden = steps.hidden = !phase;
  steps.querySelectorAll('li').forEach((item) => {
    if (Number(item.dataset.step) === phase) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  screen.dataset.page = page;
  screen.setAttribute('aria-busy', 'false');
  announce('');
  views[page](data);
  if (page !== 'home') idle = setTimeout(reset, Math.max(0, session.expires - Date.now()));
}

function button(id, label, style = 'primary') {
  return `<button id="${id}" class="button ${style}" type="button">${label}</button>`;
}

function on(id, handler) {
  document.getElementById(id).addEventListener('click', handler);
}

async function run(job, done) {
  if (pending) return;
  const controller = new AbortController();
  pending = controller;
  const controls = [...screen.querySelectorAll('button:not(:disabled), input:not(:disabled)')];
  controls.forEach((control) => { control.disabled = true; });
  screen.setAttribute('aria-busy', 'true');
  announce('');
  try {
    const data = await job(controller.signal);
    if (pending === controller) done(data);
  } catch (error) {
    if (pending === controller) announce(error.message);
  } finally {
    if (pending === controller) {
      pending = null;
      controls.forEach((control) => { control.disabled = false; });
      screen.setAttribute('aria-busy', 'false');
    }
  }
}

const views = {
  home() {
    render('Bienvenido a MÉDICOS', 'Pulsa Comenzar para iniciar.', `
      <div class="home-services"><span>Exámenes de laboratorio</span><span>Retiro de resultados</span></div>
      ${button('start', 'Comenzar <span aria-hidden="true">→</span>')}`);
    on('start', () => {
      session = newSession();
      navigate('document');
    });
  },
  document() {
    render('Ingresa tu cédula', 'Usa una cédula ficticia de 10 dígitos para continuar.', `
      <form id="identify" class="form-stack">
        <label for="document">Número de cédula</label>
        <input id="document" name="document" inputmode="numeric" maxlength="10" pattern="[0-9]{10}" required autocomplete="off" placeholder="0000000000">
        <button class="button primary">Continuar <span aria-hidden="true">→</span></button>
      </form>
      <button id="example" class="text-button" type="button">Usar cédula de ejemplo</button>`);
    const input = document.getElementById('document');
    input.value = session.cedula;
    on('example', () => { input.value = '9000000001'; input.focus(); });
    document.getElementById('identify').addEventListener('submit', (event) => {
      event.preventDefault();
      if (session.cedula !== input.value) session = newSession();
      session.cedula = input.value;
      run((signal) => api('/api/paciente/registrar', { cedula: session.cedula }, signal), ({ paciente }) => {
        session.name = paciente?.nombre || '';
        navigate(paciente ? 'menu' : 'register');
      });
    });
  },
  register() {
    render('Completa tu registro', 'Ingresa un nombre ficticio para esta demostración.', `
      <form id="register" class="form-stack">
        <label for="name">Nombre completo</label>
        <input id="name" name="name" minlength="2" maxlength="80" required autocomplete="off" placeholder="Nombre de prueba">
        <label for="phone">Teléfono de prueba <span>(opcional)</span></label>
        <input id="phone" type="tel" inputmode="numeric" pattern="[0-9]{7,15}" maxlength="15" autocomplete="off">
        <label class="consent-check"><input id="consent" type="checkbox" required> Acepto la política de protección de datos personales de MÉDICOS.</label>
        <button class="button primary">Registrarme</button>
      </form>${button('back', 'Cambiar cédula', 'secondary')}`);
    on('back', () => navigate('document'));
    document.getElementById('register').addEventListener('submit', (event) => {
      event.preventDefault();
      const nombre = document.getElementById('name').value;
      const telefono = document.getElementById('phone').value;
      const acepto_datos = document.getElementById('consent').checked;
      run((signal) => api('/api/paciente/registrar', { cedula: session.cedula, nombre, telefono, acepto_datos }, signal), ({ paciente }) => {
        session.name = paciente.nombre;
        navigate('menu');
      });
    });
  },
  menu() {
    render('¿Qué deseas hacer?', `Hola, ${session.name}. Selecciona el servicio que necesitas.`, `
      <div class="service-grid">
        <button id="choose-exams" class="service" type="button"><span aria-hidden="true">＋</span><strong>Hacerme exámenes</strong><small>Selecciona exámenes y solicita un turno.</small></button>
        <button id="choose-results" class="service" type="button"><span aria-hidden="true">▤</span><strong>Retirar resultados</strong><small>Consulta resultados anteriores o pide un turno de retiro.</small></button>
        <button id="choose-caja" class="service" type="button"><span aria-hidden="true">💬</span><strong>Atención y asesoría en caja</strong><small>Si no sabes qué examen hacerte o necesitas orientación.</small></button>
      </div>`);
    on('choose-exams', () => navigate('exams'));
    on('choose-results', () => navigate('results'));
    on('choose-caja', () => run((signal) => api('/api/turno/retiro', { cedula: session.cedula, clave: session.withdrawal, tipo: 'asesoria' }, signal), openTicket));
  },
  exams() {
    render('Selecciona tus exámenes', 'Elige los exámenes indicados en tu orden.', `
      <div class="exam-list" id="exam-list"></div>
      <div class="summary-footer"><div><span>Total simulado</span><strong id="total"></strong></div>
        ${button('pay', 'Continuar al pago <span aria-hidden="true">→</span>')}</div>
      ${button('back', 'Volver a servicios', 'secondary')}`);
    const total = document.getElementById('total');
    const pay = document.getElementById('pay');
    const update = () => {
      const amount = money.format(selectedExams().reduce((sum, exam) => sum + exam.precio, 0));
      total.textContent = amount;
      pay.textContent = session.selected.length ? `Pagar ${amount}` : 'Pagar';
      pay.disabled = !session.selected.length;
    };
    for (const exam of session.exams) {
      const row = element('label', 'exam-row');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = session.selected.includes(exam.id);
      input.addEventListener('change', () => {
        if (input.checked) session.selected.push(exam.id);
        else session.selected = session.selected.filter((id) => id !== exam.id);
        save();
        update();
      });
      row.append(input, element('span', '', exam.nombre), element('strong', '', money.format(exam.precio)));
      document.getElementById('exam-list').append(row);
    }
    update();
    on('pay', () => navigate('pay'));
    on('back', () => navigate('menu'));
  },
  pay() {
    const selected = selectedExams();
    const total = selected.reduce((sum, exam) => sum + exam.precio, 0);
    render('Confirma el pago', 'Este pago es simulado. Elige un método de prueba para recibir tu turno.', `
      <ul class="receipt" id="receipt"></ul>
      <div class="summary-footer"><span>Total simulado</span><strong id="total"></strong></div>
      <form id="payment" class="form-stack">
        <fieldset><legend>Método de pago</legend><div class="payment-grid">
          ${methods.map(([key, name]) => `<label><input type="radio" name="method" value="${key}" required> ${name}</label>`).join('')}
        </div></fieldset>
        <button class="button primary">Confirmar pago simulado</button>
      </form>${button('back', 'Cambiar exámenes', 'secondary')}`);
    document.getElementById('total').textContent = money.format(total);
    const list = document.getElementById('receipt');
    for (const { nombre, precio } of selected) {
      const row = element('li', '');
      row.append(element('span', '', nombre), element('strong', '', money.format(precio)));
      list.append(row);
    }
    on('back', () => navigate('exams'));
    document.getElementById('payment').addEventListener('submit', (event) => {
      event.preventDefault();
      if (pending) return;
      const method = new FormData(event.currentTarget).get('method');
      const examenes = selected.map((exam) => exam.id).sort((a, b) => a - b);
      const selection = JSON.stringify([examenes, method]);
      session.payAttempts[selection] ||= requestKey();
      save();
      const payload = { cedula: session.cedula, examenes, metodo_pago: method, clave: session.payAttempts[selection] };
      run((signal) => api('/api/turno/crear-con-pago', payload, signal), openTicket);
    });
  },
  results(results) {
    render('Retirar resultados', 'Consulta los resultados ficticios disponibles o solicita atención en ventanilla.', `
      <ul class="results-list" id="results"></ul>
      ${button('withdraw', 'Solicitar turno de retiro')}
      ${button('back', 'Volver a servicios', 'secondary')}`);
    const list = document.getElementById('results');
    if (!results.length) list.append(element('li', 'empty', 'No hay resultados anteriores para esta cédula de prueba.'));
    for (const result of results) {
      const href = `/resultados/${encodeURIComponent(result.enlace)}`;
      const row = element('li', 'result-row');
      const text = element('div', '');
      text.append(element('strong', '', result.examen), element('span', '', dateText.format(new Date(result.fecha))));
      const actions = element('div', 'result-actions');
      for (const [label, target] of [
        ['Ver', href],
        ['Imprimir', `${href}?imprimir=1`],
      ]) {
        const link = element('a', 'chip', label);
        link.href = target;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', `${label} · ${result.examen}`);
        actions.append(link);
      }
      const send = element('button', 'chip', 'Enviar por WhatsApp');
      send.type = 'button';
      send.setAttribute('aria-label', `Enviar por WhatsApp · ${result.examen}`);
      send.addEventListener('click', () => {
        const payload = { cedula: session.cedula, enlace: result.enlace };
        run((signal) => api('/api/resultados/whatsapp', payload, signal), () => {
          announce('Evolution API aceptó el aviso para el WhatsApp interno.', 'success');
        });
      });
      actions.append(send);
      row.append(text, actions);
      list.append(row);
    }
    on('back', () => navigate('menu'));
    on('withdraw', () => {
      const payload = { cedula: session.cedula, clave: session.withdrawal };
      run((signal) => api('/api/turno/retiro', payload, signal), openTicket);
    });
  },
  ticket({ ticket, tracking }) {
    render('Tu turno está listo', 'Espera a que tu número aparezca en la TV de la sala.', `
      <div class="ticket-panel"><div><span>Tu número</span><strong id="ticket-number"></strong></div>
        <div><a id="tracking" target="_blank" rel="noopener noreferrer"><img id="qr" width="120" height="120" alt="Abrir el seguimiento de tu turno"></a>
        <span>Escanea para seguir tu turno</span></div></div>${button('finish', 'Finalizar')}`);
    document.getElementById('ticket-number').textContent = formatTicket(ticket.numero_turno);
    document.getElementById('qr').src = `/qr/${tracking}`;
    document.getElementById('tracking').href = `/movil.html?turnoId=${tracking}`;
    on('finish', reset);
  },
};

function selectedExams() {
  return session.exams.filter(({ id }) => session.selected.includes(id));
}

function openTicket(data) {
  session.ticket = data;
  navigate('ticket', true);
}

function start() {
  const preview = new URLSearchParams(location.search).has('demo');
  if (requestedPage === 'home') return reset();
  session = JSON.parse(sessionStorage.getItem(storageKey));
  if (preview) {
    session = newSession();
    session.preview = true;
    session.cedula = requestedPage === 'register' ? '9000000099' : '9000000001';
    session.name = 'Andrea Demo';
    save();
    history.replaceState(null, '', location.pathname);
  }
  if (requestedPage === 'document' && !session) {
    session = newSession();
    save();
  }
  if (!session || Date.now() >= session.expires) return reset();
  if (requestedPage === 'register' && !session.cedula) return navigate('document', true);
  if (['menu', 'exams', 'pay', 'results'].includes(requestedPage) && !session.name) return navigate('document', true);
  if (requestedPage === 'ticket' && !session.ticket) {
    if (!session.preview) return navigate('document', true);
    page = 'ticket';
    idle = setTimeout(reset, Math.max(0, session.expires - Date.now()));
    return render('Turno asignado', 'Confirma un pago simulado o solicita un turno de retiro para ver aquí su número y QR.', `
      <div class="page-links"><a href="${kioskRoutes.pay}?demo=1">Abrir pago simulado</a>
      <a href="${kioskRoutes.results}?demo=1">Abrir retiro de resultados</a></div>`);
  }
  const loadExams = ['exams', 'pay'].includes(requestedPage) && !session.exams.length;
  if (loadExams || requestedPage === 'results') {
    page = requestedPage;
    idle = setTimeout(reset, Math.max(0, session.expires - Date.now()));
    const load = () => run((signal) => loadExams ? api('/api/examenes', undefined, signal) :
      api(`/api/resultados/${encodeURIComponent(session.cedula)}`, undefined, signal), (data) => {
      clearTimeout(idle);
      if (loadExams) {
        session.exams = data;
        if (requestedPage === 'pay' && session.preview) session.selected = data.filter((exam) => ['TSH', 'Glucosa'].includes(exam.nombre)).map((exam) => exam.id);
        if (requestedPage === 'pay' && !session.selected.length) return navigate('exams', true);
        save();
        return show(requestedPage);
      }
      show('results', data);
    });
    render('Cargando…', 'Estamos consultando el servicio.', button('retry', 'Volver a intentar', 'secondary'));
    on('retry', load);
    return load();
  }
  if (requestedPage === 'pay' && !session.selected.length) return navigate('exams', true);
  show(requestedPage, session.ticket);
}

restart.addEventListener('click', reset);
for (const event of ['pointerdown', 'keydown', 'input', 'click']) document.addEventListener(event, touch, { capture: true });
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
start();
