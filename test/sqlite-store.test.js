const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openDatabase } = require('../database');

test('el almacén SQLite cubre pacientes, PDF y biblioteca de TV', (t) => {
  const store = openDatabase(':memory:');
  t.after(() => store.db.close());

  assert.deepEqual(store.listTvMedia(), []);
  const video = store.addTvMedia('https://cdn.test/a.mp4', 'video', 'A.mp4');
  const image = store.addTvMedia('https://cdn.test/b.jpg', 'imagen', 'B.jpg');
  assert.deepEqual(store.listTvMedia().map((item) => item.nombre), ['A.mp4', 'B.jpg']);
  store.setTvMediaActive(video.id, false);
  assert.equal(store.listTvMedia()[0].activa, 0);
  store.reorderTvMedia([image.id, video.id]);
  assert.deepEqual(store.listTvMedia().map((item) => item.nombre), ['B.jpg', 'A.mp4']);
  store.deleteTvMedia(video.id);
  assert.deepEqual(store.listTvMedia().map((item) => item.nombre), ['B.jpg']);

  const patient = store.register('9000000099', 'Prueba Local', '0999999999', true);
  const created = store.create({ patientId: patient.id, type: 'retirar', key: 'k'.repeat(24), examIds: [], method: null });
  assert.ok(created.tracking);
  const asesoria = store.create({ patientId: patient.id, type: 'asesoria', key: 'a'.repeat(24), examIds: [], method: null });
  assert.ok(asesoria.tracking);

  const ticketId = store.db.prepare('SELECT id FROM turnos WHERE seguimiento = ?').get(created.tracking).id;
  store.setTicketPdf(ticketId, 'https://cdn.test/expediente.pdf');
  const [saved] = store.listPatients();
  assert.equal(saved.nombre, 'Prueba Local');
  const savedTicket = saved.turnos.find((ticket) => ticket.id === ticketId);
  assert.equal(savedTicket.pdf_url, 'https://cdn.test/expediente.pdf');
  assert.deepEqual(savedTicket.examenes, []);

  assert.equal(store.ticket(ticketId).numero_turno, created.ticket.numero_turno);
  store.cancelTicket(ticketId);
  assert.equal(store.ticket(ticketId).estado, 'completado');
  assert.ok(store.active().every((ticket) => ticket.numero_turno !== created.ticket.numero_turno));
});
