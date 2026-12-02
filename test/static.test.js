const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync, readFileSync, statSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (file) => readFileSync(path.join(PUBLIC, file), 'utf8');
const checkSyntax = (file) => {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: read(file),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${file} no compila:\n${result.stderr}`);
};

test('todo el JavaScript de public/ compila (incluido live.js)', () => {
  for (const file of ['live.js', 'common.js', 'movil.js', 'resultado.js', 'kiosco.js', 'tv-announcer.mjs']) {
    if (existsSync(path.join(PUBLIC, file))) checkSyntax(file);
  }
});

test('el service worker ya no es un fetch handler vacío', () => {
  const source = read('sw-ventanilla.js');
  assert.match(source, /respondWith/);
  assert.doesNotMatch(source, /addEventListener\('fetch',\s*\(\)\s*=>\s*\{\s*\}\s*\)/);
  checkSyntax('sw-ventanilla.js');
});

test('el cliente de Socket.IO se sirve localmente y ninguna página apunta al 404', () => {
  assert.ok(existsSync(path.join(PUBLIC, 'vendor', 'socket.io.min.js')));
  assert.ok(statSync(path.join(PUBLIC, 'vendor', 'socket.io.min.js')).size > 30000, 'cliente socket.io incompleto');
  for (const file of ['tv.html', 'ventanilla.html', 'movil.html']) {
    const source = read(file);
    assert.doesNotMatch(source, /\/socket\.io\/socket\.io\.js/, `${file} sigue pidiendo la ruta 404`);
    assert.match(source, /\/vendor\/socket\.io\.min\.js/, `${file} no carga el cliente local`);
  }
});

test('tv.html expone el turno con nombre y los contenedores de medios', () => {
  const source = read('tv.html');
  for (const id of ['tv-image', 'tv-video', 'tv-cover', 'tv-call-name']) {
    assert.match(source, new RegExp(`id="${id}"`), `falta #${id}`);
  }
  assert.doesNotMatch(source, /tv-audio-btn|tv-repeat/, 'los botones manuales ya no deben estar');
});

test('el bug de la línea duplicada del tab no vuelve a aparecer', () => {
  const source = read('live.js');
  assert.equal((source.match(/\['atencion', 'clientes', 'tv'\]/g) || []).length, 0);
  assert.equal((source.match(/\['atencion', 'clientes', 'tv', 'qr'\]/g) || []).length, 1);
});
