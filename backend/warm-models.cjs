// Wakes the remote model servers (AGENT1_BASE_URL, AGENT2_BASE_URL and AGENT3_BASE_URL on Modal, which
// stop after a few idle minutes) when someone opens the app, and Agent 3 again when a project with open
// payments is opened, so the first request does not wait for a cold start. Fire and forget: the page
// never waits, and a failure only means the first reply is slower.
const lastWake = new Map();

function warmModels({ env = process.env, now = Date.now(), fetchImpl = fetch, prefixes = ['AGENT1', 'AGENT2', 'AGENT3'] } = {}) {
  const woken = [];
  for (const prefix of prefixes) {
    const base = String(env[`${prefix}_BASE_URL`] ?? '').trim().replace(/\/+$/, '');
    // Only remote servers: a loopback server is already running, and no base URL means the hosted API.
    if (!base.startsWith('https://') || base === 'https://api.openai.com/v1') continue;
    if (now - (lastWake.get(base) ?? -Infinity) < 60000) continue;
    lastWake.set(base, now);
    const key = String(env[`${prefix}_API_KEY`] ?? '').trim();
    fetchImpl(`${base}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(900000) })
      .then(response => response.body?.cancel?.()).catch(() => {});
    woken.push(prefix);
  }
  return woken;
}

module.exports = { warmModels };
