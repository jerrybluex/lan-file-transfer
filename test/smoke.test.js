const test = require('node:test');
const assert = require('node:assert');
const { spawnAgent } = require('./support');

test('two instances start on one machine and see each other', async (t) => {
  const a = spawnAgent();
  const b = spawnAgent();
  t.after(async () => { await a.stop(); await b.stop(); });
  const [left, right] = await Promise.all([a.ready, b.ready]);
  assert.ok(left.self.port > 0);
  assert.ok(right.self.port > 0);
  assert.notEqual(left.self.port, right.self.port);
  const device = await a.invoke('devices:connect', { address: `127.0.0.1:${right.self.port}` });
  assert.equal(device.id, right.self.id);
});
