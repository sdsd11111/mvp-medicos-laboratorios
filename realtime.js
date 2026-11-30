const Pusher = require('pusher');

let client = null;

function getClient() {
  if (client) return client;
  const { PUSHER_APP_ID, PUSHER_KEY, PUSHER_SECRET, PUSHER_CLUSTER } = process.env;
  if (!PUSHER_APP_ID || !PUSHER_KEY || !PUSHER_SECRET || !PUSHER_CLUSTER) return null;
  client = new Pusher({
    appId: PUSHER_APP_ID,
    key: PUSHER_KEY,
    secret: PUSHER_SECRET,
    cluster: PUSHER_CLUSTER,
    useTLS: true,
  });
  return client;
}

function getPublicConfig() {
  const { PUSHER_KEY, PUSHER_CLUSTER } = process.env;
  if (!getClient()) return { provider: 'polling' };
  return { provider: 'pusher', key: PUSHER_KEY, cluster: PUSHER_CLUSTER };
}

async function publish(event, data) {
  const pusher = getClient();
  if (!pusher) return;
  try {
    await pusher.trigger('medicos', event, data);
  } catch (err) {
    console.error('Pusher error:', err.message);
  }
}

module.exports = { getPublicConfig, publish };
