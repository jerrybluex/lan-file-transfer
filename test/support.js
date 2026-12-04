const { fork } = require('node:child_process');
const path = require('node:path');

function spawnAgent() {
  const child = fork(path.join(__dirname, 'agent.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const events = [];
  const pending = new Map();
  let seq = 0;
  let info = null;
  let settleReady;
  const ready = new Promise((resolve, reject) => { settleReady = { resolve, reject }; });

  child.on('message', (message) => {
    if (message.type === 'ready') { info = message; settleReady.resolve(message); return; }
    if (message.type === 'fatal') { settleReady.reject(new Error(message.message)); return; }
    if (message.type === 'event') { events.push(message); return; }
    if (message.type === 'result') {
      const waiter = pending.get(message.reqId);
      pending.delete(message.reqId);
      if (!waiter) return;
      if (message.ok) waiter.resolve(message.value);
      else waiter.reject(new Error(message.value));
    }
  });
  let exited = false;
  child.on('exit', (code) => {
    exited = true;
    if (!info) settleReady.reject(new Error(`agent exited early: ${code}`));
    for (const waiter of pending.values()) waiter.reject(new Error('agent exited'));
    pending.clear();
  });

  const request = (payload) => new Promise((resolve, reject) => {
    seq += 1;
    pending.set(seq, { resolve, reject });
    child.send({ ...payload, reqId: seq });
  });

  return {
    events,
    ready,
    get downloadsDir() { return info && info.downloadsDir; },
    invoke: (channel, args) => request({ cmd: 'invoke', channel, args }),
    bonjourUp: (service) => request({ cmd: 'bonjourUp', service }),
    updates: () => request({ cmd: 'updates' }),
    stop: () => new Promise((resolve) => {
      if (exited) { resolve(); return; }
      child.once('exit', resolve);
      child.kill();
    })
  };
}

async function waitFor(predicate, timeoutMs = 10000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  throw new Error('waitFor timed out');
}

module.exports = { spawnAgent, waitFor };
