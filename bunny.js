async function uploadToBunny(buffer, remotePath, contentType = 'application/octet-stream') {
  const zone = process.env.BUNNY_STORAGE_ZONE;
  const key = process.env.BUNNY_STORAGE_API_KEY;
  const host = process.env.BUNNY_STORAGE_HOST || 'storage.bunnycdn.com';
  const pull = (process.env.BUNNY_PULL_ZONE_URL || '').replace(/\/$/, '');
  if (!zone || !key || !pull) throw new Error('Faltan credenciales de Bunny.net en .env');

  const cleanPath = remotePath.replace(/^\/+/, '');
  const res = await fetch(`https://${host}/${zone}/medicos/${cleanPath}`, {
    method: 'PUT',
    headers: { AccessKey: key, 'Content-Type': contentType },
    body: buffer,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Bunny.net error ${res.status}: ${text}`);
  }
  return `${pull}/medicos/${cleanPath}`;
}

module.exports = { uploadToBunny };
