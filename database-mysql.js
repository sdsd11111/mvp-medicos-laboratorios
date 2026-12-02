const mysql = require('mysql2/promise');
const { randomBytes } = require('node:crypto');

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
});

const sampleResults = new Map([
  ['Glucosa', ['92', 'mg/dL']],
  ['TSH', ['2.1', 'uUI/mL']],
  ['Perfil lipídico', ['178', 'mg/dL']],
  ['Hematología completa', ['14.2', 'g/dL']],
]);

async function createMysqlStore(config) {
  const pool = mysql.createPool({
    host: config.host,
    port: Number(config.port || 3306),
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 10,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pacientes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      cedula VARCHAR(20) NOT NULL UNIQUE,
      nombre VARCHAR(120) NOT NULL,
      telefono VARCHAR(30) NULL,
      acepto_datos TINYINT(1) NOT NULL DEFAULT 1,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS examenes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nombre VARCHAR(120) NOT NULL,
      precio INT NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS resultados (
      id INT AUTO_INCREMENT PRIMARY KEY,
      paciente_id INT NOT NULL,
      examen VARCHAR(120) NOT NULL,
      fecha VARCHAR(20) NOT NULL,
      enlace VARCHAR(120) NOT NULL UNIQUE,
      FOREIGN KEY (paciente_id) REFERENCES pacientes(id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      paciente_id INT NOT NULL,
      fecha VARCHAR(20) NOT NULL,
      numero INT NOT NULL,
      codigo VARCHAR(32) NOT NULL,
      tipo VARCHAR(20) NOT NULL,
      examenes TEXT NOT NULL,
      total INT NOT NULL DEFAULT 0,
      estado VARCHAR(20) NOT NULL DEFAULT 'esperando',
      ventanilla INT NULL,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      llamado_en TIMESTAMP NULL,
      UNIQUE KEY uniq_fecha_numero (fecha, numero),
      FOREIGN KEY (paciente_id) REFERENCES pacientes(id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pagos (
      turno_id INT PRIMARY KEY,
      monto INT NOT NULL,
      metodo VARCHAR(40) NOT NULL,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (turno_id) REFERENCES turnos(id)
    )
  `);

  try { await pool.query('ALTER TABLE turnos MODIFY COLUMN codigo VARCHAR(32) NOT NULL'); } catch {}
  try { await pool.query('ALTER TABLE turnos ADD COLUMN pdf_url VARCHAR(500) NULL'); } catch {}
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tv_media (
      id INT AUTO_INCREMENT PRIMARY KEY,
      url VARCHAR(500) NOT NULL,
      tipo VARCHAR(20) NOT NULL,
      nombre VARCHAR(200) NOT NULL,
      orden INT NOT NULL DEFAULT 0,
      activa TINYINT(1) NOT NULL DEFAULT 1,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  try { await pool.query('ALTER TABLE tv_media ADD COLUMN orden INT NOT NULL DEFAULT 0'); } catch {}
  try { await pool.query('ALTER TABLE tv_media ADD COLUMN activa TINYINT(1) NOT NULL DEFAULT 1'); } catch {}
  const [[{ count }]] = await pool.query('SELECT COUNT(*) AS count FROM examenes');
  if (count === 0) {
    for (const [nombre, precio] of [
      ['TSH', 15000], ['T4 libre', 18000], ['Glucosa', 8000], ['Perfil lipídico', 25000],
      ['Hemoglobina glicosilada', 20000], ['Creatinina', 10000], ['Urea', 10000],
      ['Ácido úrico', 12000], ['Hematología completa', 15000], ['Examen general de orina', 8000],
    ]) {
      await pool.query('INSERT INTO examenes (nombre, precio) VALUES (?, ?)', [nombre, precio]);
    }
    const seedPatients = [
      ['9000000001', 'Andrea Demo', '3000000001', 'Glucosa', '2026-04-10', 'glucosa_ejemplo.html'],
      ['9000000002', 'Carlos Demo', '3000000002', 'TSH', '2026-04-08', 'tsh_ejemplo.html'],
      ['9000000003', 'Lucía Demo', '3000000003', 'Perfil lipídico', '2026-04-05', 'lipidico_ejemplo.html'],
    ];
    for (const [cedula, nombre, telefono, examen, fecha, enlace] of seedPatients) {
      const [res] = await pool.query(
        'INSERT IGNORE INTO pacientes (cedula, nombre, telefono, acepto_datos) VALUES (?, ?, ?, 1)',
        [cedula, nombre, telefono],
      );
      if (res.insertId) {
        await pool.query(
          'INSERT IGNORE INTO resultados (paciente_id, examen, fecha, enlace) VALUES (?, ?, ?, ?)',
          [res.insertId, examen, fecha, enlace],
        );
      }
    }
  }

  const day = () => dayFormat.format(new Date());

  return {
    async getPatient(document) {
      const [rows] = await pool.query('SELECT * FROM pacientes WHERE cedula = ?', [document]);
      return rows[0] || null;
    },
    async register(document, name, phone, accepted = true) {
      await pool.query(
        'INSERT INTO pacientes (cedula, nombre, telefono, acepto_datos) VALUES (?, ?, ?, ?)',
        [document, name, phone, accepted ? 1 : 0],
      );
      const [rows] = await pool.query('SELECT * FROM pacientes WHERE cedula = ?', [document]);
      return rows[0];
    },
    async exams() {
      const [rows] = await pool.query('SELECT * FROM examenes ORDER BY id');
      return rows;
    },
    async results(patientId) {
      const [rows] = await pool.query('SELECT * FROM resultados WHERE paciente_id = ? ORDER BY fecha DESC', [patientId]);
      return rows;
    },
    async result(token) {
      const [rows] = await pool.query(
        `SELECT r.examen, r.fecha, r.enlace, p.nombre AS paciente
         FROM resultados r JOIN pacientes p ON p.id = r.paciente_id WHERE r.enlace = ?`,
        [token],
      );
      const result = rows[0];
      if (!result) return null;
      const [valor, unidad] = sampleResults.get(result.examen) || ['—', ''];
      return { ...result, valor, unidad };
    },
    async createTicket({ patientId, type, examIds = [], method = 'simulado' }) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        let selected = [];
        if (examIds.length) {
          const [rows] = await conn.query(
            `SELECT * FROM examenes WHERE id IN (${examIds.map(() => '?').join(',')}) ORDER BY id`,
            examIds,
          );
          selected = rows;
          if (selected.length !== examIds.length) throw new Error('EXAM_NOT_FOUND');
        }
        const total = selected.reduce((sum, exam) => sum + exam.precio, 0);
        const today = day();
        const [[{ next }]] = await conn.query(
          'SELECT COALESCE(MAX(numero), 0) + 1 AS next FROM turnos WHERE fecha = ? FOR UPDATE',
          [today],
        );
        const code = randomBytes(18).toString('base64url');
        const [ins] = await conn.query(
          'INSERT INTO turnos (paciente_id, fecha, numero, codigo, tipo, examenes, total) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [patientId, today, next, code, type, JSON.stringify(selected.map((e) => e.nombre)), total],
        );
        if (total > 0) {
          await conn.query('INSERT INTO pagos (turno_id, monto, metodo) VALUES (?, ?, ?)', [ins.insertId, total, method]);
        }
        await conn.commit();
        const ticket = await this.ticket(ins.insertId);
        return { ticket, tracking: ticket.seguimiento, reused: false };
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
    async claimNext(desk) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const today = day();
        await conn.query("UPDATE turnos SET estado = 'completado' WHERE fecha = ? AND ventanilla = ? AND estado = 'atendiendo'", [today, desk]);
        const [nextRows] = await conn.query(
          "SELECT id FROM turnos WHERE fecha = ? AND estado = 'esperando' ORDER BY numero LIMIT 1 FOR UPDATE",
          [today],
        );
        if (!nextRows[0]) {
          await conn.commit();
          return null;
        }
        await conn.query("UPDATE turnos SET estado = 'atendiendo', ventanilla = ?, llamado_en = CURRENT_TIMESTAMP WHERE id = ?", [desk, nextRows[0].id]);
        await conn.commit();
        const ticket = await this.ticket(nextRows[0].id);
        return { ticket, tracking: ticket.seguimiento, previous: null };
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
    async board() {
      const today = day();
      const [rows] = await pool.query(
        `SELECT t.id, t.numero AS numero_turno, t.codigo AS seguimiento, t.tipo, t.examenes, t.total, t.estado, t.ventanilla, t.creado_en, t.llamado_en,
                p.nombre AS paciente, p.cedula, p.acepto_datos
         FROM turnos t JOIN pacientes p ON p.id = t.paciente_id
         WHERE t.fecha = ? AND t.estado IN ('esperando', 'atendiendo')
         ORDER BY CASE t.estado WHEN 'atendiendo' THEN 0 ELSE 1 END, t.llamado_en DESC, t.numero`,
        [today],
      );
      return rows.map((row) => ({ ...row, examenes: JSON.parse(row.examenes) }));
    },
    async active() {
      const rows = await this.board();
      return rows.map(({ id, numero_turno, estado, ventanilla, paciente }) => ({ id, numero_turno, estado, ventanilla, paciente }));
    },
    deskActive() { return this.board(); },
    create(opts) { return this.createTicket(opts); },
    next(desk) { return this.claimNext(desk); },
    async track(token) {
      const [rows] = await pool.query(
        `SELECT t.id, t.numero AS numero_turno, t.codigo AS seguimiento, t.tipo, t.examenes, t.total, t.estado, t.ventanilla, t.creado_en, t.llamado_en,
                p.nombre AS paciente, p.cedula, p.acepto_datos
         FROM turnos t JOIN pacientes p ON p.id = t.paciente_id WHERE t.codigo = ?`,
        [token],
      );
      if (!rows[0]) return null;
      return { ...rows[0], examenes: JSON.parse(rows[0].examenes) };
    },
    async ticket(id) {
      const [rows] = await pool.query(
        `SELECT t.id, t.numero AS numero_turno, t.codigo AS seguimiento, t.tipo, t.examenes, t.total, t.estado, t.ventanilla, t.creado_en, t.llamado_en,
                p.nombre AS paciente, p.cedula, p.acepto_datos
         FROM turnos t JOIN pacientes p ON p.id = t.paciente_id WHERE t.id = ?`,
        [id],
      );
      if (!rows[0]) return null;
      return { ...rows[0], examenes: JSON.parse(rows[0].examenes) };
    },
    async listPatients() {
      const [patients] = await pool.query(
        "SELECT id, cedula, nombre, telefono, acepto_datos FROM pacientes WHERE cedula NOT IN ('9000000001', '9000000002', '9000000003') ORDER BY id DESC LIMIT 50",
      );
      if (!patients.length) return [];
      const ids = patients.map((p) => p.id);
      const [tickets] = await pool.query(
        `SELECT id, paciente_id, fecha, numero AS numero_turno, tipo, examenes, estado, pdf_url, creado_en
         FROM turnos WHERE paciente_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC`,
        ids,
      );
      const byPatient = new Map();
      for (const t of tickets) {
        if (!byPatient.has(t.paciente_id)) byPatient.set(t.paciente_id, []);
        byPatient.get(t.paciente_id).push({ ...t, examenes: JSON.parse(t.examenes || '[]') });
      }
      return patients.map((p) => ({ ...p, turnos: byPatient.get(p.id) || [] }));
    },
    async setTicketPdf(id, url) {
      await pool.query('UPDATE turnos SET pdf_url = ? WHERE id = ?', [url, id]);
    },
    async addTvMedia(url, tipo, nombre) {
      const [[{ nextOrd }]] = await pool.query('SELECT COALESCE(MAX(orden), 0) + 1 AS nextOrd FROM tv_media');
      const [res] = await pool.query('INSERT INTO tv_media (url, tipo, nombre, orden) VALUES (?, ?, ?, ?)', [url, tipo, nombre, nextOrd]);
      return { id: res.insertId, url, tipo, nombre, orden: nextOrd };
    },
    async listTvMedia() {
      const [rows] = await pool.query('SELECT id, url, tipo, nombre, orden, activa, creado_en FROM tv_media ORDER BY orden ASC, id ASC');
      return rows;
    },
    async setTvMediaActive(id, activa) {
      await pool.query('UPDATE tv_media SET activa = ? WHERE id = ?', [activa ? 1 : 0, Number(id)]);
    },
    async reorderTvMedia(ids) {
      if (!Array.isArray(ids)) return;
      for (let i = 0; i < ids.length; i += 1) {
        await pool.query('UPDATE tv_media SET orden = ? WHERE id = ?', [i + 1, Number(ids[i])]);
      }
    },
    async deleteTvMedia(id) {
      await pool.query('DELETE FROM tv_media WHERE id = ?', [id]);
    },
    async cancelTicket(id) {
      await pool.query("UPDATE turnos SET estado = 'cancelado' WHERE id = ?", [id]);
    },
    async close() {
      await pool.end();
    },
  };
}

module.exports = { createMysqlStore };
