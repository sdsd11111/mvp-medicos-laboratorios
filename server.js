const express = require('express');
const { createServer } = require('node:http');
const { existsSync, mkdirSync } = require('node:fs');
const { readdir } = require('node:fs/promises');
const path = require('node:path');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { createMysqlStore } = require('./database-mysql');
const { uploadToBunny } = require('./bunny');
const realtime = require('./realtime');
const kioskRoutes = {
  home: '/',
  document: '/kiosco/cedula',
  register: '/kiosco/registro',
  menu: '/kiosco/servicios',
  exams: '/kiosco/examenes',
  pay: '/kiosco/pago',
  results: '/kiosco/retiro',
  ticket: '/kiosco/turno',
};
const { evolutionSettings, sendEvolutionMessage } = require('./evolution');

const documentPattern = /^[0-9]{10}$/;
const tokenPattern = /^[A-Za-z0-9_-]{24}$/;
const requestPattern = /^[A-Za-z0-9_-]{20,80}$/;
const paymentMethods = ['ahorrita', 'duna', 'megonline', 'efectivo'];

function createApp({
  filename = path.join(__dirname, 'data', 'medcos.sqlite'),
  demoBase = process.env.DEMO_BASE_URL,
  evolution = evolutionSettings(process.env),
  videoFolder = path.join(__dirname, 'public', 'video'),
  store: customStore = null,
} = {}) {
  if (!customStore && filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
  const store = customStore || require('./database').openDatabase(filename);
  const app = express();
  const server = createServer(app);
  const io = new Server(server);
  const desk = io.of('/ventanilla');
  const sending = new Set();
  const sentAt = new Map();
  desk.on('connection', async (socket) => socket.emit('turnos_activos_completos', await store.deskActive()));
  if (demoBase) {
    demoBase = new URL(demoBase);
    if (!['http:', 'https:'].includes(demoBase.protocol) || demoBase.username || demoBase.password) {
      throw new Error('DEMO_BASE_URL debe ser una dirección HTTP o HTTPS.');
    }
  }

  app.disable('x-powered-by');
  app.use(express.json({ limit: '12kb' }));
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  async function broadcast(...tokens) {
    const [active, deskActive] = await Promise.all([store.active(), store.deskActive()]);
    io.emit('turnos_activos_tv', active);
    desk.emit('turnos_activos_completos', deskActive);
    const cleanTokens = tokens.filter(Boolean);
    for (const token of cleanTokens) io.to(token).emit('turno_actualizado', await store.track(token));
    realtime.publish('turnos_actualizados', { tokens: cleanTokens });
  }

  function publicUrl(req, pathname) {
    const scheme = req.secure || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
    return new URL(pathname, demoBase || `${scheme}://${req.get('host')}`).href;
  }

  io.on('connection', async (socket) => {
    socket.emit('turnos_activos_tv', await store.active());
    socket.on('seguir_turno', async (token) => {
      if (typeof token !== 'string' || !tokenPattern.test(token)) return;
      const ticket = await store.track(token);
      if (!ticket) return;
      if (socket.data.tracking) socket.leave(socket.data.tracking);
      socket.join(token);
      socket.data.tracking = token;
      socket.emit('turno_actualizado', ticket);
    });
  });

  app.post('/api/paciente/registrar', async (req, res) => {
    const { cedula, nombre, telefono, acepto_datos } = req.body || {};
    if (typeof cedula !== 'string' || !documentPattern.test(cedula)) {
      return res.status(400).json({ error: 'Ingresa los 10 dígitos de una cédula de prueba.' });
    }
    const found = await store.getPatient(cedula);
    if (found) return res.json({ paciente: { nombre: found.nombre } });
    if (nombre === undefined) return res.json({ paciente: null });
    if (acepto_datos === false) {
      return res.status(400).json({ error: 'Debes aceptar la política de protección de datos.' });
    }
    if (typeof nombre !== 'string' || nombre.trim().length < 2 || nombre.trim().length > 80 ||
        (telefono && (typeof telefono !== 'string' || !/^[0-9]{7,15}$/.test(telefono)))) {
      return res.status(400).json({ error: 'Revisa el nombre y el teléfono de prueba.' });
    }
    const patient = await store.register(cedula, nombre.trim(), telefono || null, acepto_datos !== false);
    return res.status(201).json({ paciente: { nombre: patient.nombre } });
  });

  app.get('/api/pacientes', async (_req, res) => res.json(await store.listPatients()));
  app.post('/api/turno/:id/pdf', express.raw({ type: 'application/pdf', limit: '25mb' }), async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0 || !Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: 'PDF inválido.' });
    }
    const url = await uploadToBunny(req.body, `expedientes/turno-${id}-${Date.now()}.pdf`, 'application/pdf');
    await store.setTicketPdf(id, url);
    return res.json({ url });
  });
  app.post('/api/turno/:id/whatsapp', async (req, res) => {
    const id = Number(req.params.id);
    const ticket = Number.isSafeInteger(id) && id > 0 ? await store.ticket(id) : null;
    if (!ticket) return res.status(404).json({ error: 'Turno no encontrado.' });
    const patients = await store.listPatients();
    const patient = patients.find((p) => p.turnos?.some((t) => t.id === id));
    const phone = (patient?.telefono || '').replace(/\D/g, '');
    const turn = patient?.turnos?.find((t) => t.id === id);
    if (!phone) return res.status(400).json({ error: 'El paciente no tiene teléfono registrado.' });
    if (!turn?.pdf_url) return res.status(400).json({ error: 'Primero sube el PDF del expediente.' });
    const number = phone.startsWith('0') ? `593${phone.slice(1)}` : phone;
    const base = (process.env.EVOLUTION_API_URL || '').replace(/\/$/, '');
    const key = process.env.EVOLUTION_API_KEY;
    const inst = encodeURIComponent(process.env.EVOLUTION_INSTANCE || '');
    const evoRes = await fetch(`${base}/message/sendMedia/${inst}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key },
      body: JSON.stringify({
        number,
        mediatype: 'document',
        mimetype: 'application/pdf',
        fileName: `Resultado-MEDICOS-${ticket.numero_turno}.pdf`,
        media: turn.pdf_url,
        caption: `Hola ${patient.nombre}, adjuntamos el resultado de tu atención en MÉDICOS | Medicina de Laboratorio.`,
      }),
    });
    if (!evoRes.ok) {
      const errText = await evoRes.text().catch(() => '');
      return res.status(502).json({ error: `Evolution API error: ${errText}` });
    }
    return res.json({ ok: true });
  });
  app.get('/api/tv/media', async (_req, res) => res.json(await store.listTvMedia()));
  app.post('/api/tv/media/upload-url', (req, res) => {
    const rawName = String(req.body?.filename || 'media').replace(/[^a-zA-Z0-9._-]/g, '_');
    const contentType = String(req.body?.contentType || 'application/octet-stream');
    const tipo = contentType.startsWith('video/') ? 'video' : 'imagen';
    const host = (process.env.BUNNY_STORAGE_HOST || 'storage.bunnycdn.com').trim();
    const zone = (process.env.BUNNY_STORAGE_ZONE || '').trim();
    const key = (process.env.BUNNY_STORAGE_API_KEY || '').trim();
    const pull = (process.env.BUNNY_PULL_ZONE_URL || '').replace(/\/$/, '');
    if (!zone || !key || !pull) return res.status(500).json({ error: 'Bunny.net no configurado.' });
    const fullPath = `mvps/medicos/tv/${Date.now()}-${rawName}`;
    return res.json({
      uploadUrl: `https://${host}/${zone}/${fullPath}`,
      accessKey: key,
      publicUrl: `${pull}/${fullPath}`,
      nombre: rawName,
      tipo,
    });
  });
  app.post('/api/tv/media/register', async (req, res) => {
    const { url, tipo, nombre } = req.body || {};
    if (!url || !nombre) return res.status(400).json({ error: 'Datos incompletos.' });
    const item = await store.addTvMedia(url, tipo === 'video' ? 'video' : 'imagen', nombre);
    const media = await store.listTvMedia();
    io.emit('tv_media_actualizado', media);
    realtime.publish('tv_media_actualizado', {});
    return res.status(201).json({ item });
  });
  app.post('/api/tv/media/reorder', async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : [];
    if (!ids.length) return res.status(400).json({ error: 'Lista inválida.' });
    await store.reorderTvMedia(ids);
    const media = await store.listTvMedia();
    io.emit('tv_media_actualizado', media);
    realtime.publish('tv_media_actualizado', {});
    return res.json({ ok: true, media });
  });
  app.post('/api/tv/media/:id/toggle', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    await store.setTvMediaActive(id, Boolean(req.body?.activa));
    const media = await store.listTvMedia();
    io.emit('tv_media_actualizado', media);
    realtime.publish('tv_media_actualizado', {});
    return res.json({ ok: true, media });
  });
  app.post('/api/tv/media', express.raw({ type: ['video/mp4', 'image/*'], limit: '80mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Archivo vacío.' });
    const contentType = req.headers['content-type'] || 'application/octet-stream';
    const rawName = String(req.headers['x-file-name'] || 'media').replace(/[^a-zA-Z0-9._-]/g, '_');
    const tipo = contentType.startsWith('video/') ? 'video' : 'imagen';
    const url = await uploadToBunny(req.body, `tv/${Date.now()}-${rawName}`, contentType);
    const item = await store.addTvMedia(url, tipo, rawName);
    const media = await store.listTvMedia();
    io.emit('tv_media_actualizado', media);
    realtime.publish('tv_media_actualizado', {});
    return res.status(201).json({ item });
  });
  app.delete('/api/tv/media/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    await store.deleteTvMedia(id);
    const media = await store.listTvMedia();
    io.emit('tv_media_actualizado', media);
    realtime.publish('tv_media_actualizado', {});
    return res.json({ ok: true });
  });
  app.post('/api/turno/cancelar', async (req, res) => {
    const id = Number(req.body?.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Turno inválido.' });
    await store.cancelTicket(id);
    await broadcast();
    return res.json({ ok: true });
  });
  app.get('/api/realtime-config', (_req, res) => res.json(realtime.getPublicConfig()));
  app.get('/api/qr-kiosco', async (req, res) => {
    const png = await QRCode.toBuffer(publicUrl(req, '/'), { width: 512, margin: 2 });
    res.type('image/png').send(png);
  });
  app.get('/api/examenes', async (_req, res) => res.json(await store.exams()));
  async function results(req, res) {
    const cedula = req.params.cedula ?? req.body?.cedula;
    const patient = typeof cedula === 'string' && documentPattern.test(cedula) && await store.getPatient(cedula);
    if (!patient) return res.status(404).json({ error: 'Paciente de prueba no encontrado.' });
    return res.json((await store.results(patient.id)).map((result) => ({
      ...result, compartir: publicUrl(req, `/resultados/${result.enlace}`),
    })));
  }
  app.get('/api/resultados/:cedula', results);
  app.post('/api/resultados', results);

  app.post('/api/resultados/whatsapp', async (req, res) => {
    const { cedula, enlace } = req.body || {};
    const patient = typeof cedula === 'string' && documentPattern.test(cedula) && store.getPatient(cedula);
    const result = patient && store.results(patient.id).find((item) => item.enlace === enlace);
    if (!result) return res.status(404).json({ error: 'Resultado de prueba no encontrado.' });
    if (!evolution || !demoBase) return res.status(503).json({ error: 'El envío por WhatsApp aún no está configurado.' });

    const now = Date.now();
    for (const [key, timestamp] of sentAt) {
      if (now - timestamp >= 60000) sentAt.delete(key);
    }
    if (sending.has(enlace) || sentAt.has(enlace) || sending.size + sentAt.size >= 8) {
      return res.status(429).json({ error: 'Ya hay un envío en curso o reciente. Espera un minuto para reintentar.' });
    }
    sending.add(enlace);
    try {
      const link = new URL(`/resultados/${result.enlace}`, demoBase).href;
      await sendEvolutionMessage(evolution, `MÉDCOS · Resultado ficticio de ${result.examen}\n${link}`);
      sentAt.set(enlace, Date.now());
      return res.json({ aceptado: true });
    } catch {
      return res.status(502).json({ error: 'No se pudo confirmar el envío con Evolution API.' });
    } finally {
      sending.delete(enlace);
    }
  });

  app.get('/api/tv/video', async (_req, res) => {
    const entries = await readdir(videoFolder, { withFileTypes: true });
    const names = entries.filter((entry) => entry.isFile() && /\.mp4$/i.test(entry.name) && !entry.name.startsWith('.'))
      .map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'es'));
    const selected = names.find((name) => name.toLowerCase() === 'tv.mp4') || names[0];
    return res.json({ video: selected ? `/video/${encodeURIComponent(selected)}` : null });
  });

  async function issueTicket(type, req, res) {
    const { cedula, clave, examenes, metodo_pago: method } = req.body || {};
    if (typeof cedula !== 'string' || !documentPattern.test(cedula) ||
        typeof clave !== 'string' || !requestPattern.test(clave)) {
      return res.status(400).json({ error: 'No se pudo identificar la solicitud.' });
    }
    const patient = await store.getPatient(cedula);
    if (!patient) return res.status(404).json({ error: 'Paciente de prueba no encontrado.' });
    const paid = type === 'hacerse';
    if (paid && (!Array.isArray(examenes) || !examenes.length || examenes.length > 10 ||
        examenes.some((id) => !Number.isSafeInteger(id) || id <= 0) || !paymentMethods.includes(method))) {
      return res.status(400).json({ error: 'Elige los exámenes y un método de pago simulado.' });
    }
    const ids = paid ? [...new Set(examenes)].sort((a, b) => a - b) : [];
    const result = await store.create({ patientId: patient.id, type, key: clave, examIds: ids, method: paid ? method : null });
    if (result.conflict) return res.status(409).json({ error: 'La clave corresponde a una solicitud anterior.' });
    if (result.invalidExams) return res.status(400).json({ error: 'Hay un examen fuera del catálogo.' });
    if (!result.reused) await broadcast();
    return res.status(result.reused ? 200 : 201).json(result);
  }

  app.post('/api/turno/crear-con-pago', (req, res) => issueTicket('hacerse', req, res));
  app.post('/api/turno/retiro', (req, res) => issueTicket(req.body?.tipo === 'asesoria' ? 'asesoria' : 'retirar', req, res));
  app.post('/api/turno/atender', async (req, res) => {
    const { ventanilla } = req.body || {};
    if (![1, 2].includes(ventanilla)) return res.status(400).json({ error: 'Selecciona una ventanilla válida.' });
    const result = await store.next(ventanilla);
    if (!result) return res.status(404).json({ error: 'No hay pacientes en espera.' });
    await broadcast(result.tracking, result.previous);
    return res.json(result.ticket);
  });
  app.get('/api/turnos/activos-tv', async (_req, res) => res.json(await store.active()));
  app.get('/api/turnos/ventanilla', async (_req, res) => res.json(await store.deskActive()));
  app.get('/api/turno/:token', async (req, res) => {
    const ticket = tokenPattern.test(req.params.token) && await store.track(req.params.token);
    if (!ticket) return res.status(404).json({ error: 'Turno no encontrado.' });
    return res.json(ticket);
  });

  app.get('/qr/:token', async (req, res) => {
    const { token } = req.params;
    if (!tokenPattern.test(token) || !(await store.track(token))) return res.sendStatus(404);
    const link = publicUrl(req, `/movil.html?turnoId=${token}`);
    return res.type('svg').send(await QRCode.toString(link, { type: 'svg', margin: 3 }));
  });
  app.use('/resultados', express.static(path.join(__dirname, 'public', 'resultados'), { index: false }));
  app.get('/resultados/:token', async (req, res) => {
    if (!(await store.result(req.params.token))) return res.sendStatus(404);
    return res.sendFile(path.join(__dirname, 'public', 'resultado.html'));
  });
  app.get('/api/resultado/:token', async (req, res) => {
    const result = await store.result(req.params.token);
    return result ? res.json(result) : res.status(404).json({ error: 'Resultado de prueba no encontrado.' });
  });
  app.get(Object.values(kioskRoutes).filter((route) => route !== kioskRoutes.home), (_req, res) =>
    res.sendFile(path.join(__dirname, 'public', 'index.html'), { headers: { 'Cache-Control': 'no-store' } }));
  app.use('/video', express.static(videoFolder, { index: false }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no disponible.' }));
  app.use((error, _req, res, _next) => {
    if (!error.status || error.status >= 500) console.error(error);
    res.status(error.status || 500).json({ error: 'No se pudo procesar la solicitud.' });
  });
  return { app, server, io, store };
}

if (require.main === module) {
  const envFile = path.join(__dirname, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const port = Number(process.env.PORT || 3000);
  (async () => {
    let store = null;
    if (process.env.MYSQL_HOST) {
      store = await createMysqlStore({
        host: process.env.MYSQL_HOST,
        port: process.env.MYSQL_PORT,
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
        database: process.env.MYSQL_DATABASE,
      });
      console.log('Conectado a MySQL en', process.env.MYSQL_HOST);
    }
    createApp({ store }).server.listen(port, '0.0.0.0', () => console.log(`MÉDICOS en http://localhost:${port}`));
  })();
}

module.exports = { createApp };
