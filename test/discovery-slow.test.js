const test = require('node:test');
const assert = require('node:assert');
const { spawnAgent } = require('./support');

test('a live peer stays listed well past the old 120s purge', async (t) => {
  const a = spawnAgent();
  const b = spawnAgent();
  t.after(async () => { await a.stop(); await b.stop(); });
  const [, right] = await Promise.all([a.ready, b.ready]);
  await a.invoke('devices:connect', { address: `127.0.0.1:${right.self.port}` });

  await new Promise((resolve) => setTimeout(resolve, 150_000));
  const devices = await a.invoke('devices:list');
  assert.equal(devices.length, 1, 'live peer must not be purged');
  assert.equal(devices[0].id, right.self.id);
}, { timeout: 200_000 });
