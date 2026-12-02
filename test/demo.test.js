const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { mkdtemp, rm, rmdir, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');
const { createApp } = require('../server');
const { kioskRoutes } = require('../public/kiosco-rutas.mjs');
const { evolutionSettings } = require('../evolution');

test('registro, pago idempotente, retiro, cola, consulta pública y QR', async (t) => {
  const { server, io, store } = createApp({ filename: ':memory:', demoBase: 'https://example.test' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await io.close();
    store.db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, payload, status = 200) {
    const res = await fetch(base + path, payload === undefined ? undefined : {
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body));
    return body;
  }
  const queue = () => request('/api/turnos/activos-tv');
  for (const route of Object.values(kioskRoutes)) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route);
    assert.match(await response.text(), /id="screen"/);
  }
  for (const exam of ['tsh', 'glucosa', 'lipidico', 'hematologia']) {
    const response = await fetch(`${base}/resultados/${exam}_ejemplo.html`);
    assert.equal(response.status, 200, exam);
    assert.match(await response.text(), /Documento ficticio/);
  }

  const cedula = '9000000090';
  assert.equal((await request('/api/paciente/registrar', { cedula })).paciente, null);
  await request('/api/paciente/registrar', { cedula, nombre: 'Camila Demo' }, 201);
  assert.deepEqual(await queue(), []);

  const [exam] = await request('/api/examenes');
  const payment = { cedula, clave: randomUUID(), examenes: [exam.id], metodo_pago: 'efectivo', total: 1 };
  await request('/api/turno/crear-con-pago', { ...payment, examenes: [9999] }, 400);
  assert.deepEqual(await queue(), []);
  const doubleClick = await Promise.all([payment, payment].map((payload) => fetch(base + '/api/turno/crear-con-pago', {
    headers: { 'Content-Type': 'application/json' }, method: 'POST', body: JSON.stringify(payload),
  })));
  assert.deepEqual(doubleClick.map((response) => response.status).sort(), [200, 201]);
  const [first, repeat] = await Promise.all(doubleClick.map((response) => response.json()));
  assert.equal(first.tracking, repeat.tracking);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM pagos').get().total, 1);
  assert.equal(store.db.prepare('SELECT monto FROM pagos').get().monto, exam.precio);
  await request('/api/turno/crear-con-pago', { ...payment, metodo_pago: 'duna' }, 409);

  const known = '9000000001';
  const [report] = await request(`/api/resultados/${known}`);
  assert.equal(report.compartir, `https://example.test/resultados/${report.enlace}`);
  assert.ok((await request(`/api/resultado/${report.enlace}`)).valor);
  const html = await fetch(base + `/resultados/${report.enlace}`);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Documento ficticio/);
  assert.equal((await queue()).length, 1);
  const withdrawal = { cedula, clave: randomUUID() };
  const second = await request('/api/turno/retiro', withdrawal, 201);
  assert.equal((await request('/api/turno/retiro', withdrawal)).tracking, second.tracking);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM pagos').get().total, 1);
  const active = await queue();
  assert.deepEqual(Object.keys(active[0]).sort(), ['estado', 'id', 'numero_turno', 'paciente', 'ventanilla']);
  assert.deepEqual(active.map((item) => item.numero_turno), [1, 2]);
  assert.ok(active.every((item) => item.paciente === 'Camila Demo'));

  const calls = await Promise.all([1, 2].map((ventanilla) => request('/api/turno/atender', { ventanilla })));
  assert.deepEqual(calls.map((item) => item.numero_turno).sort(), [1, 2]);
  assert.deepEqual(calls.map((item) => item.ventanilla), [1, 2]);
  await request('/api/turno/atender', { ventanilla: 1 }, 404);
  assert.deepEqual(
    (await queue()).map(({ paciente, ...ticket }) => ticket),
    [...calls].sort((a, b) => a.numero_turno - b.numero_turno).map(({ tipo, ...ticket }) => ticket),
  );
  const tracked = await request(`/api/turno/${first.tracking}`);
  assert.equal(tracked.estado, 'atendiendo');
  assert.equal(tracked.tipo, 'hacerse');
  await request('/api/turno/retiro', { cedula: known, clave: randomUUID() }, 201);
  await request('/api/turno/atender', { ventanilla: tracked.ventanilla });
  assert.equal((await request(`/api/turno/${first.tracking}`)).estado, 'completado');
  assert.equal((await request('/api/turno/crear-con-pago', payment)).tracking, first.tracking);
  await request('/api/turno/1', undefined, 404);
  const qr = await fetch(`${base}/qr/${first.tracking}`);
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
  const expectedQR = await QRCode.toString(`https://example.test/movil.html?turnoId=${first.tracking}`, { type: 'svg', margin: 3 });
  assert.equal(await qr.text(), expectedQR);
});

test('envío interno hacia Evolution y selección automática del MP4', async (t) => {
  const credentials = {
    EVOLUTION_API_KEY: 'demo-key',
    EVOLUTION_INSTANCE: 'Mi instancia',
    EVOLUTION_INTERNAL_NUMBER: '573000000000',
  };
  assert.equal(evolutionSettings({ ...credentials, EVOLUTION_API_URL: 'http://example.test' }), null);
  assert.ok(evolutionSettings({ ...credentials, EVOLUTION_API_URL: 'https://example.test' }));
  const requests = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, key: req.headers.apikey, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(201).end('{}');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const videoFolder = await mkdtemp(path.join(tmpdir(), 'medcos-test-'));
  t.after(async () => {
    await rm(path.join(videoFolder, 'Sala principal.MP4'), { force: true });
    await rm(path.join(videoFolder, 'tv.mp4'), { force: true });
    await rmdir(videoFolder);
  });
  const { server, io, store } = createApp({
    filename: ':memory:',
    demoBase: 'https://example.test',
    evolution: evolutionSettings({
      ...credentials,
      EVOLUTION_API_URL: `http://127.0.0.1:${upstream.address().port}/`,
    }),
    videoFolder,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await io.close();
    store.db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const [result] = await (await fetch(`${base}/api/resultados/9000000001`)).json();
  const send = (cedula) => fetch(`${base}/api/resultados/whatsapp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cedula, enlace: result.enlace, number: '573999999999' }),
  });
  assert.equal((await send('9000000002')).status, 404);
  assert.equal((await send('9000000001')).status, 200);
  assert.equal((await send('9000000001')).status, 429);
  assert.deepEqual(requests, [{
    url: '/message/sendText/Mi%20instancia',
    key: 'demo-key',
    body: { number: '573000000000', text: `MÉDCOS · Resultado ficticio de ${result.examen}\nhttps://example.test/resultados/${result.enlace}` },
  }]);

  const video = async () => (await (await fetch(`${base}/api/tv/video`)).json()).video;
  assert.equal(await video(), null);
  await writeFile(path.join(videoFolder, 'Sala principal.MP4'), 'test video');
  assert.equal(await video(), '/video/Sala%20principal.MP4');
  await writeFile(path.join(videoFolder, 'tv.mp4'), 'preferred video');
  assert.equal(await video(), '/video/tv.mp4');
  const range = await fetch(`${base}/video/tv.mp4`, { headers: { Range: 'bytes=0-3' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'pref');
});
