function privateTransport(url) {
  return url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}

function evolutionSettings(env) {
  const { EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE, EVOLUTION_INTERNAL_NUMBER } = env;
  if (![EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE, EVOLUTION_INTERNAL_NUMBER].every((value) => value?.trim())) return null;
  const url = URL.parse(EVOLUTION_API_URL.trim());
  const number = EVOLUTION_INTERNAL_NUMBER.trim();
  if (!url || !privateTransport(url) || url.username || url.password ||
      url.search || url.hash || !/^[1-9]\d{7,14}$/.test(number)) return null;
  return {
    endpoint: `${url.href.replace(/\/+$/, '')}/message/sendText/${encodeURIComponent(EVOLUTION_INSTANCE.trim())}`,
    key: EVOLUTION_API_KEY.trim(),
    number,
  };
}

async function sendEvolutionMessage(settings, text) {
  const response = await fetch(settings.endpoint, {
    method: 'POST',
    headers: { apikey: settings.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: settings.number, text }),
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Evolution API respondió HTTP ${response.status}`);
}

module.exports = { evolutionSettings, sendEvolutionMessage };
