const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Bogota' });
const sampleResults = new Map([
  ['TSH', ['2,5', 'mUI/L']],
  ['Glucosa', ['95', 'mg/dL']],
  ['Perfil lipídico', ['180', 'mg/dL · Colesterol total']],
  ['Creatinina', ['0,9', 'mg/dL']],
  ['Hematología completa', ['14,5', 'g/dL · Hemoglobina']],
  ['Urea', ['28', 'mg/dL']],
]);

function openDatabase(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS pacientes (
      id INTEGER PRIMARY KEY, cedula TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, telefono TEXT,
      acepto_datos INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS examenes (
      id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, precio INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS resultados (
      id INTEGER PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id),
      examen TEXT NOT NULL, fecha TEXT NOT NULL, enlace TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS turnos (
      id INTEGER PRIMARY KEY, paciente_id INTEGER NOT NULL REFERENCES pacientes(id),
      numero_turno INTEGER NOT NULL, fecha TEXT NOT NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('hacerse', 'retirar', 'asesoria')),
      estado TEXT NOT NULL DEFAULT 'esperando' CHECK (estado IN ('esperando', 'atendiendo', 'completado')),
      ventanilla INTEGER CHECK (ventanilla IN (1, 2)), clave TEXT NOT NULL UNIQUE,
      seguimiento TEXT NOT NULL UNIQUE, solicitud TEXT NOT NULL, examenes TEXT,
      pdf_url TEXT,
      UNIQUE (fecha, numero_turno)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS turno_actual ON turnos(fecha, ventanilla) WHERE estado = 'atendiendo';
    CREATE TABLE IF NOT EXISTS pagos (
      turno_id INTEGER PRIMARY KEY REFERENCES turnos(id), monto INTEGER NOT NULL CHECK (monto > 0),
      metodo TEXT NOT NULL, creado_en TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS tv_media (
      id INTEGER PRIMARY KEY, url TEXT NOT NULL, tipo TEXT NOT NULL,
      nombre TEXT NOT NULL, orden INTEGER NOT NULL DEFAULT 0,
      activa INTEGER NOT NULL DEFAULT 1, creado_en TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  try { db.exec('ALTER TABLE pacientes ADD COLUMN acepto_datos INTEGER NOT NULL DEFAULT 1'); } catch {}
  try { db.exec('ALTER TABLE turnos ADD COLUMN pdf_url TEXT'); } catch {}

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  transaction(() => {
    const exam = db.prepare('INSERT OR IGNORE INTO examenes VALUES (?, ?, ?)');
    [
      ['TSH', 15000], ['T4 libre', 18000], ['Glucosa', 8000], ['Perfil lipídico', 25000],
      ['Hemoglobina glicosilada', 20000], ['Creatinina', 10000], ['Urea', 10000],
      ['Ácido úrico', 12000], ['Hematología completa', 15000], ['Examen general de orina', 8000],
    ].forEach(([name, price], index) => exam.run(index + 1, name, price));
    const patient = db.prepare('INSERT OR IGNORE INTO pacientes (cedula, nombre) VALUES (?, ?)');
    const findPatient = db.prepare('SELECT id FROM pacientes WHERE cedula = ?');
    const findResult = db.prepare('SELECT id, enlace FROM resultados WHERE paciente_id = ? AND examen = ? AND fecha = ?');
    const result = db.prepare('INSERT INTO resultados (paciente_id, examen, fecha, enlace) VALUES (?, ?, ?, ?)');
    const updateLink = db.prepare('UPDATE resultados SET enlace = ? WHERE id = ?');
    [
      ['9000000001', 'Andrea Demo', [['TSH', '2026-08-05'], ['Glucosa', '2026-08-05']]],
      ['9000000002', 'Mateo Demo', [['Perfil lipídico', '2026-09-10'], ['Creatinina', '2026-09-10']]],
      ['9000000003', 'Valeria Demo', [['Hematología completa', '2026-10-16'], ['Urea', '2026-10-16']]],
    ].forEach(([document, name, results]) => {
      patient.run(document, name);
      const { id } = findPatient.get(document);
      results.forEach(([label, date]) => {
        const previousResult = findResult.get(id, label, date);
        if (!previousResult) result.run(id, label, date, randomBytes(18).toString('base64url'));
        else if (previousResult.enlace.startsWith(`${document}-`)) {
          updateLink.run(randomBytes(18).toString('base64url'), previousResult.id);
        }
      });
    });
  });

  const publicFields = 'id, numero_turno, estado, ventanilla';
  const detailFields = `${publicFields}, tipo`;
  const getTicket = db.prepare(`SELECT ${detailFields} FROM turnos WHERE seguimiento = ?`);
  const getByKey = db.prepare('SELECT * FROM turnos WHERE clave = ?');
  const exams = db.prepare('SELECT * FROM examenes ORDER BY nombre');
  const findExam = db.prepare('SELECT * FROM examenes WHERE id = ?');
  const getPatient = db.prepare('SELECT id, nombre FROM pacientes WHERE cedula = ?');
  const newPatient = db.prepare('INSERT OR IGNORE INTO pacientes (cedula, nombre, telefono) VALUES (?, ?, ?)');
  const getResults = db.prepare('SELECT examen, fecha, enlace FROM resultados WHERE paciente_id = ? ORDER BY fecha DESC, id');
  const resultByLink = db.prepare('SELECT examen, fecha FROM resultados WHERE enlace = ?');
  const getActive = db.prepare(`
    SELECT t.id, t.numero_turno, t.estado, t.ventanilla, p.nombre AS paciente
    FROM turnos t JOIN pacientes p ON p.id = t.paciente_id
    WHERE t.fecha = ? AND t.estado <> 'completado' ORDER BY t.numero_turno
  `);
  const getDeskActive = db.prepare(`
    SELECT t.id, t.numero_turno, t.tipo, t.examenes, t.estado, t.ventanilla, t.seguimiento,
           p.nombre AS paciente, p.cedula, p.acepto_datos
    FROM turnos t JOIN pacientes p ON p.id = t.paciente_id
    WHERE t.fecha = ? AND t.estado <> 'completado' ORDER BY t.numero_turno
  `);
  const nextNumber = db.prepare('SELECT COALESCE(MAX(numero_turno), 0) + 1 AS numero FROM turnos WHERE fecha = ?');
  const nextWaiting = db.prepare("SELECT id, seguimiento FROM turnos WHERE fecha = ? AND estado = 'esperando' ORDER BY numero_turno LIMIT 1");
  const previous = db.prepare("SELECT seguimiento FROM turnos WHERE fecha = ? AND ventanilla = ? AND estado = 'atendiendo'");
  const closePrevious = db.prepare("UPDATE turnos SET estado = 'completado' WHERE seguimiento = ?");
  const assign = db.prepare("UPDATE turnos SET estado = 'atendiendo', ventanilla = ? WHERE id = ?");
  const insertTurn = db.prepare('INSERT INTO turnos (paciente_id, numero_turno, fecha, tipo, clave, seguimiento, solicitud, examenes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const insertPayment = db.prepare('INSERT INTO pagos (turno_id, monto, metodo) VALUES (?, ?, ?)');
  const listPatientsQuery = db.prepare("SELECT id, cedula, nombre, telefono, acepto_datos FROM pacientes WHERE cedula NOT IN ('9000000001', '9000000002', '9000000003') ORDER BY id DESC LIMIT 50");
  const patientTickets = db.prepare('SELECT id, fecha, numero_turno, tipo, examenes, estado, pdf_url FROM turnos WHERE paciente_id = ? ORDER BY id DESC');
  const getTicketById = db.prepare(`
    SELECT t.id, t.numero_turno, t.tipo, t.examenes, t.estado, t.ventanilla, t.seguimiento, t.pdf_url,
           p.nombre AS paciente, p.cedula, p.acepto_datos
    FROM turnos t JOIN pacientes p ON p.id = t.paciente_id WHERE t.id = ?
  `);
  const cancelTurn = db.prepare("UPDATE turnos SET estado = 'completado' WHERE id = ?");
  const setPdf = db.prepare('UPDATE turnos SET pdf_url = ? WHERE id = ?');
  const listMedia = db.prepare('SELECT id, url, tipo, nombre, orden, activa, creado_en FROM tv_media ORDER BY orden, id');
  const nextMediaOrder = db.prepare('SELECT COALESCE(MAX(orden), 0) + 1 AS next FROM tv_media');
  const insertMedia = db.prepare('INSERT INTO tv_media (url, tipo, nombre, orden) VALUES (?, ?, ?, ?)');
  const activateMedia = db.prepare('UPDATE tv_media SET activa = ? WHERE id = ?');
  const orderMedia = db.prepare('UPDATE tv_media SET orden = ? WHERE id = ?');
  const removeMedia = db.prepare('DELETE FROM tv_media WHERE id = ?');
  const day = () => dayFormat.format(new Date());

  return {
    db,
    getPatient: (document) => getPatient.get(document),
    register(document, name, phone, accepted = true) {
      newPatient.run(document, name, phone);
      if (!accepted) db.prepare('UPDATE pacientes SET acepto_datos = 0 WHERE cedula = ?').run(document);
      return getPatient.get(document);
    },
    exams: () => exams.all(),
    results: (patientId) => getResults.all(patientId),
    result(token) {
      const result = resultByLink.get(token);
      if (!result) return null;
      const [valor, unidad] = sampleResults.get(result.examen);
      return { ...result, valor, unidad };
    },
    active: () => getActive.all(day()),
    deskActive: () => getDeskActive.all(day()),
    listPatients() {
      return listPatientsQuery.all().map((patient) => ({
        ...patient,
        turnos: patientTickets.all(patient.id).map((ticket) => ({
          ...ticket,
          examenes: JSON.parse(ticket.examenes || '[]'),
        })),
      }));
    },
    setTicketPdf(id, url) {
      setPdf.run(url, id);
    },
    listTvMedia: () => listMedia.all(),
    addTvMedia(url, tipo, nombre) {
      const { next } = nextMediaOrder.get();
      const entry = insertMedia.run(url, tipo, nombre, next);
      return { id: Number(entry.lastInsertRowid), url, tipo, nombre, orden: next, activa: 1 };
    },
    setTvMediaActive(id, activa) {
      activateMedia.run(activa ? 1 : 0, id);
    },
    reorderTvMedia(ids) {
      transaction(() => ids.forEach((id, index) => orderMedia.run(index + 1, id)));
    },
    deleteTvMedia(id) {
      removeMedia.run(id);
    },
    ticket(id) {
      const row = getTicketById.get(id);
      return row ? { ...row, examenes: JSON.parse(row.examenes || '[]') } : null;
    },
    cancelTicket(id) {
      cancelTurn.run(id);
    },
    track: (token) => getTicket.get(token),
    create({ patientId, type, key, examIds, method }) {
      return transaction(() => {
        const details = JSON.stringify([patientId, type, examIds, method]);
        const existing = getByKey.get(key);
        if (existing) {
          if (existing.solicitud !== details) return { conflict: true };
          return { ticket: getTicket.get(existing.seguimiento), tracking: existing.seguimiento, reused: true };
        }
        const selected = examIds.map((id) => findExam.get(id));
        if (selected.some((item) => !item)) return { invalidExams: true };
        const date = day();
        const tracking = randomBytes(18).toString('base64url');
        const entry = insertTurn.run(patientId, nextNumber.get(date).numero, date, type, key, tracking, details, JSON.stringify(selected));
        if (type === 'hacerse') {
          const amount = selected.reduce((total, item) => total + item.precio, 0);
          insertPayment.run(entry.lastInsertRowid, amount, method);
        }
        return { ticket: getTicket.get(tracking), tracking, reused: false };
      });
    },
    next(windowNumber) {
      return transaction(() => {
        const date = day();
        const waiting = nextWaiting.get(date);
        if (!waiting) return null;
        const current = previous.get(date, windowNumber);
        if (current) closePrevious.run(current.seguimiento);
        assign.run(windowNumber, waiting.id);
        return { ticket: getTicket.get(waiting.seguimiento), tracking: waiting.seguimiento, previous: current?.seguimiento };
      });
    },
  };
}

module.exports = { openDatabase };
