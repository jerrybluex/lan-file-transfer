const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const { spawnAgent } = require('./support');

function localIPv4() {
  return Object.values(os.networkInterfaces()).flat()
    .find((item) => item && item.family === 'IPv4' && !item.internal).address;
}

test('rescan re-queries mDNS and keeps a live peer', async (t) => {
  const a = spawnAgent();
  const b = spawnAgent();
  t.after(async () => { await a.stop(); await b.stop(); });
  const [, right] = await Promise.all([a.ready, b.ready]);
  await a.invoke('devices:connect', { address: `127.0.0.1:${right.self.port}` });

  const before = await a.updates();
  const devices = await a.invoke('devices:rescan');
  const after = await a.updates();
  assert.ok(after > before, 'rescan must trigger a new mDNS query');
  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, right.self.id);
});

test('a dead peer is dropped after three probe rounds', async (t) => {
  const a = spawnAgent();
  const b = spawnAgent();
  t.after(async () => { await a.stop(); await b.stop(); });
  const [, right] = await Promise.all([a.ready, b.ready]);
  await a.invoke('devices:connect', { address: `127.0.0.1:${right.self.port}` });
  await b.stop();

  await a.invoke('devices:rescan');
  await a.invoke('devices:rescan');
  assert.equal((await a.invoke('devices:list')).length, 1, 'must survive two failures');
  await a.invoke('devices:rescan');
  assert.equal((await a.invoke('devices:list')).length, 0, 'must be dropped on the third failure');
});

test('mDNS address on the local subnet wins over a foreign one', async (t) => {
  const a = spawnAgent();
  t.after(async () => { await a.stop(); });
  const [left] = await Promise.all([a.ready]);
  const mine = localIPv4();

  await a.bonjourUp({
    name: 'peer',
    host: 'peer.local',
    port: 47821,
    addresses: ['203.0.113.9', mine],
    txt: { deviceId: 'peer-device-id', deviceName: 'Peer', platform: 'linux' }
  });

  const devices = await a.invoke('devices:list');
  assert.equal(devices.length, 1);
  assert.equal(devices[0].address, mine);
  assert.notEqual(devices[0].id, left.self.id);
});
