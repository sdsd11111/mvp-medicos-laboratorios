const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const moduleUrl = pathToFileURL(path.join(__dirname, '..', 'public', 'tv-announcer.mjs'));

const flush = async () => {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setImmediate(resolve));
};

function harness(options = {}) {
  let enabled = true;
  const events = [];
  const module = options.module;
  const announcer = module.createAnnouncer({
    speak: async (text) => { events.push(`speak:${text}`); },
    chime: async () => { events.push('chime'); },
    wait: async (ms) => { events.push(`wait:${ms}`); },
    cancel: () => { events.push('cancel'); },
    isEnabled: () => enabled,
    onState: (state) => { if (state.type === 'idle') events.push('idle'); },
    ...options.engine,
  });
  return {
    announcer,
    events,
    disable: () => { enabled = false; },
    enable: () => { enabled = true; },
  };
}

const calling = (numero_turno, ventanilla = 1, id = null) => ({ id, numero_turno, ventanilla, estado: 'atendiendo' });

test('numberToWords habla cifras naturales en español', async () => {
  const { numberToWords } = await import(moduleUrl);
  assert.equal(numberToWords(0), 'cero');
  assert.equal(numberToWords(6), 'seis');
  assert.equal(numberToWords(15), 'quince');
  assert.equal(numberToWords(21), 'veintiuno');
  assert.equal(numberToWords(30), 'treinta');
  assert.equal(numberToWords(31), 'treinta y uno');
  assert.equal(numberToWords(100), 'cien');
  assert.equal(numberToWords(101), 'ciento uno');
  assert.equal(numberToWords(110), 'ciento diez');
  assert.equal(numberToWords(500), 'quinientos');
  assert.equal(numberToWords(999), 'novecientos noventa y nueve');
});

test('announcementText dice turno, nombre y ventanilla sin datos extra', async () => {
  const { announcementText } = await import(moduleUrl);
  assert.equal(
    announcementText({ numero_turno: 6, ventanilla: 1, paciente: '  Camila   Demo ', cedula: '9000000090' }),
    'Turno número seis, Camila Demo. Por favor, acérquese a la ventanilla uno.',
  );
  assert.equal(
    announcementText({ numero_turno: 6, ventanilla: 1, paciente: 'Camila' }, { withName: false }),
    'Turno número seis. Por favor, acérquese a la ventanilla uno.',
  );
  assert.equal(announcementText({ numero_turno: 12 }), 'Turno número doce.');
  assert.equal(announcementText({}), '');
});

test('pickSpanishVoice prefiere voz local ecuatoriana y cae a cualquier español', async () => {
  const { pickSpanishVoice } = await import(moduleUrl);
  const chosen = pickSpanishVoice([
    { name: 'Helena', lang: 'es-ES', localService: true },
    { name: 'Sabina', lang: 'es-MX', localService: true },
    { name: 'Paulina', lang: 'es-US', localService: true },
    { name: 'Google español', lang: 'es-419', localService: false },
    { name: 'English', lang: 'en-US', localService: true },
  ]);
  assert.equal(chosen.name, 'Sabina');
  assert.equal(
    pickSpanishVoice([{ name: 'Paulina', lang: 'es-EC', localService: true }]).name,
    'Paulina',
  );
  assert.equal(pickSpanishVoice([{ name: 'English', lang: 'en-US' }]), null);
  assert.equal(pickSpanishVoice([]), null);
});

test('primer sync no anuncia lo que ya estaba en pantalla', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([calling(1), calling(2, 2)]);
  await flush();
  assert.deepEqual(h.events, []);
  h.announcer.sync([calling(1), calling(2, 2)]);
  await flush();
  assert.deepEqual(h.events, []);
});

test('un turno nuevo suena con timbre y se repite sin solaparse', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([calling(5)]);
  await flush();
  h.announcer.sync([calling(5), calling(6, 2)]);
  await flush();
  assert.deepEqual(h.events, [
    'chime',
    'wait:250',
    'speak:Turno número seis. Por favor, acérquese a la ventanilla dos.',
    'wait:900',
    'speak:Turno número seis. Por favor, acérquese a la ventanilla dos.',
    'idle',
  ]);
  h.announcer.sync([calling(5), calling(6, 2)]);
  await flush();
  assert.equal(h.events.filter((event) => event === 'chime').length, 1);
});

test('el anuncio incluye el nombre del paciente cuando viene en el turno', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([calling(1)]);
  await flush();
  h.announcer.sync([calling(1), { ...calling(2, 2), paciente: 'Camila Demo' }]);
  await flush();
  const spoken = h.events.filter((event) => event.startsWith('speak:')).join('\n');
  assert.match(spoken, /Turno número dos, Camila Demo\./);
  assert.match(spoken, /ventanilla dos/);
});

test('el mismo número en otra ventanilla sí se anuncia', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([calling(7, 1)]);
  await flush();
  h.announcer.sync([calling(7, 2)]);
  await flush();
  assert.equal(h.events.filter((event) => event.startsWith('speak:')).length, 2);
  assert.match(h.events.find((event) => event.startsWith('speak:')), /ventanilla dos/);
});

test('una llamada nueva a la misma ventanilla sí se anuncia (el API no manda id)', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([]);
  await flush();
  h.announcer.sync([calling(1, 1)]);
  await flush();
  h.announcer.sync([calling(2, 1)]);
  await flush();
  const spoken = h.events.filter((event) => event.startsWith('speak:'));
  assert.equal(spoken.length, 4);
  assert.match(spoken[0], /número uno/);
  assert.match(spoken[2], /número dos/);
});

test('los números que se reinician al día siguiente se vuelven a anunciar', async () => {
  const module = await import(moduleUrl);
  let day = '2026-12-02';
  const h = harness({ module, engine: { today: () => day } });
  h.announcer.sync([calling(1)]);
  await flush();
  h.announcer.sync([calling(1), calling(2)]);
  await flush();
  day = '2026-12-03';
  h.announcer.sync([calling(1)]);
  await flush();
  const spoken = h.events.filter((event) => event.startsWith('speak:'));
  assert.equal(spoken.length, 4);
  assert.match(spoken[2], /número uno/);
  assert.match(spoken[3], /número uno/);
});

test('repetir el último anuncio no vuelve a encolar el turno completo', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([calling(8)]);
  h.announcer.sync([calling(8), calling(9)]);
  await flush();
  h.events.length = 0;
  assert.equal(h.announcer.repeatLast(), true);
  await flush();
  assert.deepEqual(h.events, [
    'chime',
    'wait:250',
    'speak:Turno número nueve. Por favor, acérquese a la ventanilla uno.',
    'idle',
  ]);
  assert.equal(h.announcer.repeatLast(), true);
});

test('sin audio activo no habla y no reproduce llamadas viejas al activarlo', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.disable();
  h.announcer.sync([calling(1)]);
  await flush();
  h.announcer.sync([calling(1), calling(2)]);
  await flush();
  assert.deepEqual(h.events, []);
  h.enable();
  h.announcer.sync([calling(1), calling(2)]);
  await flush();
  assert.deepEqual(h.events, []);
});

test('varias llamadas simultáneas se anuncian todas y en orden', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module });
  h.announcer.sync([calling(1)]);
  await flush();
  h.announcer.sync([calling(1), calling(2), calling(3), calling(4), calling(5)]);
  await flush();
  const spoken = h.events.filter((event) => event.startsWith('speak:'));
  assert.equal(spoken.length, 8);
  assert.match(spoken[0], /número dos/);
  assert.match(spoken[2], /número tres/);
  assert.match(spoken[4], /número cuatro/);
  assert.match(spoken[6], /número cinco/);
});

test('si la cola se llena, el turno no se pierde: se reintenta en el siguiente sync', async () => {
  const module = await import(moduleUrl);
  const h = harness({ module, engine: { maxQueue: 1 } });
  h.announcer.sync([calling(1)]);
  await flush();
  h.announcer.sync([calling(1), calling(2), calling(3), calling(4)]);
  await flush();
  const firstCount = h.events.filter((event) => event.startsWith('speak:')).length;
  assert.equal(firstCount, 4, 'primero suenan dos turnos completos');
  h.announcer.sync([calling(1), calling(2), calling(3), calling(4)]);
  await flush();
  const all = h.events.filter((event) => event.startsWith('speak:')).join('\n');
  assert.match(all, /número dos/);
  assert.match(all, /número tres/);
  assert.match(all, /número cuatro/);
  assert.equal(h.events.filter((event) => event.startsWith('speak:')).length, 6);
});

test('con id del turno, el mismo turno no se reanuncia al cambiar de día', async () => {
  const module = await import(moduleUrl);
  let day = '2026-12-02';
  const h = harness({ module, engine: { today: () => day } });
  h.announcer.sync([calling(1, 1, 101)]);
  await flush();
  day = '2026-12-03';
  h.announcer.sync([calling(1, 1, 101)]);
  await flush();
  assert.equal(h.events.filter((event) => event.startsWith('speak:')).length, 0);
  h.announcer.sync([calling(1, 1, 102)]);
  await flush();
  assert.equal(h.events.filter((event) => event.startsWith('speak:')).length, 2);
});

test('una voz que falla no detiene la cola y stop limpia lo pendiente', async () => {
  const module = await import(moduleUrl);
  let calls = 0;
  const events = [];
  const announcer = module.createAnnouncer({
    speak: async () => { calls += 1; if (calls === 1) throw new Error('voz rota'); events.push('speak'); },
    chime: async () => { events.push('chime'); },
    wait: async () => {},
    cancel: () => { events.push('cancel'); },
  });
  announcer.sync([calling(1)]);
  await flush();
  announcer.sync([calling(1), calling(2)]);
  await flush();
  assert.ok(calls >= 2);
  assert.ok(events.includes('speak'));
  announcer.stop();
  assert.ok(events.includes('cancel'));
});
