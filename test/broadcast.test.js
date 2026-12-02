const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApp } = require('../server');

test('con un store asíncrono (MySQL) broadcast emite datos resueltos', async (t) => {
  const activeRows = [{ numero_turno: 7, estado: 'atendiendo', ventanilla: 1 }];
  const trackedTicket = { numero_turno: 7, estado: 'atendiendo', ventanilla: 1 };
  const store = {
    active: async () => activeRows,
    deskActive: async () => [{ ...activeRows[0], paciente: 'Camila', cedula: '9000000090' }],
    next: async () => ({ ticket: trackedTicket, tracking: 'token-de-prueba', previous: null }),
    track: async () => trackedTicket,
  };
  const { server, io } = createApp({ store });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => io.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const emitted = [];
  io.emit = (event, payload) => { emitted.push({ event, payload, room: null }); return true; };
  io.to = (room) => ({ emit: (event, payload) => { emitted.push({ event, payload, room }); } });

  const publicRes = await fetch(`${base}/api/turnos/activos-tv`);
  assert.deepEqual(await publicRes.json(), activeRows);

  const callRes = await fetch(`${base}/api/turno/atender`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ventanilla: 1 }),
  });
  assert.equal(callRes.status, 200);

  const tv = emitted.find((entry) => entry.event === 'turnos_activos_tv');
  assert.ok(Array.isArray(tv.payload), 'el evento de TV debe llevar el arreglo, no una Promesa');
  assert.deepEqual(tv.payload, activeRows);
  const tracked = emitted.find((entry) => entry.event === 'turno_actualizado');
  assert.deepEqual(tracked.payload, trackedTicket, 'el seguimiento debe esperar la promesa del store');
});
