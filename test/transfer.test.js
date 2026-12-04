const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnAgent } = require('./support');

test('two files arrive intact and the receiver reports increasing progress', async (t) => {
  const sender = spawnAgent();
  const receiver = spawnAgent();
  t.after(async () => { await sender.stop(); await receiver.stop(); });
  const [, right] = await Promise.all([sender.ready, receiver.ready]);

  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lft-source-'));
  const first = path.join(sourceDir, '中文文件名.txt');
  const second = path.join(sourceDir, `${'a-very-long-file-name-'.repeat(4)}.bin`);
  const firstBytes = Buffer.from('你好，局域网');
  const secondBytes = crypto.randomBytes(400000);
  fs.writeFileSync(first, firstBytes);
  fs.writeFileSync(second, secondBytes);

  const device = await sender.invoke('devices:connect', { address: `127.0.0.1:${right.self.port}` });
  const result = await sender.invoke('files:send', { deviceId: device.id, filePaths: [first, second] });
  assert.equal(result.ok, true);

  assert.deepEqual(
    fs.readdirSync(receiver.downloadsDir).sort(),
    [path.basename(first), path.basename(second)].sort()
  );
  assert.deepEqual(fs.readFileSync(path.join(receiver.downloadsDir, path.basename(first))), firstBytes);
  assert.deepEqual(fs.readFileSync(path.join(receiver.downloadsDir, path.basename(second))), secondBytes);

  const progress = receiver.events
    .filter((e) => e.channel === 'transfer:event' && e.payload.direction === 'incoming' && e.payload.status === 'progress')
    .map((e) => e.payload);
  assert.ok(progress.length >= 2, `expected >=2 incoming progress events, got ${progress.length}`);
  for (let i = 1; i < progress.length; i += 1) {
    assert.ok(progress[i].receivedBytes >= progress[i - 1].receivedBytes, 'progress must not go backwards');
  }
  const totalSize = firstBytes.length + secondBytes.length;
  assert.equal(progress[progress.length - 1].receivedBytes, totalSize);
  assert.equal(progress[progress.length - 1].totalSize, totalSize);
});
