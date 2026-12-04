const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createElectronStub, createBonjourStub, install } = require('./stubs');

const downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lft-downloads-'));
const stubs = createElectronStub({
  downloadsDir,
  send: (channel, payload) => process.send({ type: 'event', channel, payload })
});
const bonjour = createBonjourStub();
install({ electron: stubs.electron, bonjourService: { Bonjour: bonjour.Bonjour } });

require('../src/main.js');

async function waitReady() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const handler = stubs.handlers.get('self:get');
    if (handler) {
      const self = handler();
      if (self.port) return self;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('agent did not start');
}

process.on('message', async (message) => {
  const reply = (ok, value) => process.send({ type: 'result', reqId: message.reqId, ok, value });
  try {
    if (message.cmd === 'invoke') {
      reply(true, await stubs.handlers.get(message.channel)(undefined, message.args));
    } else if (message.cmd === 'bonjourUp') {
      bonjour.emit('up', message.service);
      reply(true, null);
    } else if (message.cmd === 'updates') {
      reply(true, bonjour.calls.update);
    } else if (message.cmd === 'exit') {
      process.exit(0);
    }
  } catch (error) {
    process.send({ type: 'result', reqId: message.reqId, ok: false, value: error.message });
  }
});

waitReady().then(
  (self) => process.send({ type: 'ready', self, downloadsDir }),
  (error) => { process.send({ type: 'fatal', message: error.message }); process.exit(1); }
);
