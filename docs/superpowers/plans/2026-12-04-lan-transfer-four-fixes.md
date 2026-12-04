# LAN File Transfer 四项改进 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让队列可累加多文件、接收端有进度、窗口默认尺寸下界面完整、设备不再两分钟后消失。

**Architecture:** 保持现有单文件 `src/main.js` + 渲染端脚本结构，不重构。新增两处小接缝：`src/renderer/file-queue.js`（6 行纯函数，供浏览器与 node 双用）和 `test/` 下的 stub  harness（顶替 `electron` 与 `bonjour-service`，在 loopback 上跑两个真实 main.js 实例）。生产代码不为测试新增任何配置开关。

**Tech Stack:** Electron 42、Node 24 内置 `node:test`、busboy、bonjour-service（测试中被 stub）。

**Spec:** `docs/superpowers/specs/2026-12-04-lan-transfer-four-fixes-design.md`

## Global Constraints

- 工作副本：`C:\Users\MLTZ\Downloads\_lft_src\lan-file-transfer-main`，所有路径相对该目录。
- 只改 spec §2 列出的内容；spec §3 的三条既有缺陷**不动**。
- 去重口径：`path` 字符串完全相等，不做大小写归一、不做路径规范化。
- 探测参数：间隔 20000ms、超时 3000ms、连续失败 3 次移除；mDNS 重查询间隔 30000ms。
- 进度节流：150ms。
- 窗口：默认 1120×720，`minWidth: 820`、`minHeight: 560` 不变。
- 不给网格子项加 `overflow: hidden`。
- 每个 Task 结束提交一次 commit。

---

### Task 1: 测试脚手架 + 端口回退修复

**Files:**
- Create: `test/stubs.js`, `test/agent.js`, `test/support.js`, `test/smoke.test.js`
- Modify: `src/main.js:252-272`（startServer）, `package.json`（scripts）

**Interfaces:**
- Produces: `spawnAgent()` → `{ ready: Promise<{self, downloadsDir}>, events: Array<{channel, payload}>, invoke(channel, args), bonjourUp(service), updates(), stop() }`；`waitFor(predicate, timeoutMs?, stepMs?)`。后续所有测试依赖这两个。

- [ ] **Step 1: 写失败测试** `test/smoke.test.js`

```js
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
```

- [ ] **Step 2: 建 harness** `test/stubs.js`

```js
const Module = require('node:module');
const os = require('node:os');

function createElectronStub({ downloadsDir, send }) {
  const handlers = new Map();
  const app = {
    whenReady: () => Promise.resolve(),
    getPath: (name) => (name === 'downloads' ? downloadsDir : os.tmpdir()),
    on: () => {},
    quit: () => {}
  };
  class BrowserWindow {
    constructor() { this.webContents = { send }; }
    loadFile() {}
    isDestroyed() { return false; }
    static getAllWindows() { return []; }
  }
  return {
    handlers,
    electron: {
      app,
      BrowserWindow,
      dialog: {
        showMessageBox: async () => ({ response: 0 }),
        showOpenDialog: async () => ({ canceled: true, filePaths: [] })
      },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      shell: { openPath: async () => '' }
    }
  };
}

function createBonjourStub() {
  const listeners = { up: [], down: [] };
  const calls = { update: 0 };
  const browser = {
    on: (event, fn) => { (listeners[event] = listeners[event] || []).push(fn); },
    update: () => { calls.update += 1; },
    stop: () => {}
  };
  class Bonjour {
    publish() { return { stop() {} }; }
    find() { return browser; }
    destroy() {}
  }
  return {
    Bonjour,
    calls,
    emit: (event, service) => (listeners[event] || []).forEach((fn) => fn(service))
  };
}

function install({ electron, bonjourService }) {
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    if (request === 'bonjour-service') return bonjourService;
    return original.apply(this, arguments);
  };
}

module.exports = { createElectronStub, createBonjourStub, install };
```

- [ ] **Step 3: 建 agent** `test/agent.js`

```js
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
```

- [ ] **Step 4: 建 support** `test/support.js`

```js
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
  child.on('exit', (code) => { if (!info) settleReady.reject(new Error(`agent exited early: ${code}`)); });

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
      if (child.exitCode !== null) { resolve(); return; }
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
```

- [ ] **Step 5: 跑测试确认失败**

Run: `node --test test/smoke.test.js`
Expected: FAIL —— 第二个 agent `agent exited early` 或 `EADDRINUSE`（端口回退分支进不去）。

- [ ] **Step 6: 修端口回退** `src/main.js` startServer

把 error 回调改为：

```js
    let fellBack = false;
    state.server.on('error', (error) => {
      if (error.code === 'EADDRINUSE' && !fellBack) {
        fellBack = true;
        state.server.listen(0);
        return;
      }
      reject(error);
    });
```

- [ ] **Step 7: 跑测试确认通过**

Run: `node --test test/smoke.test.js`
Expected: PASS，1 test。

- [ ] **Step 8: 加 scripts** `package.json`

在 `"check"` 之后加：

```json
    "test": "node --test test/smoke.test.js test/file-queue.test.js test/transfer.test.js test/discovery.test.js",
    "test:slow": "node --test test/discovery-slow.test.js",
```

（此时后三个文件尚不存在，Task 2-4 逐个补齐；本步只加脚本，不跑 `npm test`。）

- [ ] **Step 9: Commit**

```bash
git add test src/main.js package.json
git commit -m "test: add electron/bonjour stub harness; fix port fallback never firing"
```

---

### Task 2: 队列累加（P1）

**Files:**
- Create: `src/renderer/file-queue.js`, `test/file-queue.test.js`
- Modify: `src/renderer/index.html`（引入脚本 + 队列标题 id）, `src/renderer/renderer.js:133-197`, `src/renderer/styles.css`（file-item 三列 + 移除按钮）

**Interfaces:**
- Produces: 全局 `mergeFiles(existing, incoming)` → 新数组；node 侧 `require('../src/renderer/file-queue.js').mergeFiles`。

- [ ] **Step 1: 写失败测试** `test/file-queue.test.js`

```js
const test = require('node:test');
const assert = require('node:assert');
const { mergeFiles } = require('../src/renderer/file-queue.js');

test('mergeFiles appends new files and keeps order', () => {
  const existing = [{ path: 'C:/a.txt', name: 'a.txt', size: 1 }];
  const incoming = [{ path: 'C:/b.txt', name: 'b.txt', size: 2 }];
  assert.deepEqual(mergeFiles(existing, incoming).map((f) => f.path), ['C:/a.txt', 'C:/b.txt']);
});

test('mergeFiles drops duplicates by exact path', () => {
  const existing = [{ path: 'C:/a.txt', name: 'a.txt', size: 1 }];
  const incoming = [
    { path: 'C:/a.txt', name: 'a.txt', size: 1 },
    { path: 'C:/A.txt', name: 'A.txt', size: 3 }
  ];
  assert.deepEqual(mergeFiles(existing, incoming).map((f) => f.path), ['C:/a.txt', 'C:/A.txt']);
});

test('mergeFiles does not mutate the existing array', () => {
  const existing = [{ path: 'C:/a.txt', name: 'a.txt', size: 1 }];
  mergeFiles(existing, [{ path: 'C:/b.txt', name: 'b.txt', size: 2 }]);
  assert.equal(existing.length, 1);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/file-queue.test.js`
Expected: FAIL —— `Cannot find module '../src/renderer/file-queue.js'`。

- [ ] **Step 3: 实现** `src/renderer/file-queue.js`

```js
function mergeFiles(existing, incoming) {
  const known = new Set(existing.map((file) => file.path));
  return existing.concat(incoming.filter((file) => !known.has(file.path)));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { mergeFiles };
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/file-queue.test.js`
Expected: PASS，3 tests。

- [ ] **Step 5: 接线渲染端** `src/renderer/index.html`

`<span>文件队列</span>` 改为 `<span id="queueSummary">文件队列</span>`；
`<script src="./renderer.js"></script>` 之前插入 `<script src="./file-queue.js"></script>`。

- [ ] **Step 6: 改 renderer.js**

elements 里加 `queueSummary: document.querySelector('#queueSummary'),`。

`renderFiles` 整体替换为：

```js
function renderFiles() {
  const totalSize = state.files.reduce((sum, file) => sum + file.size, 0);
  elements.queueSummary.textContent = state.files.length === 0
    ? '文件队列'
    : `文件队列 · ${state.files.length} 个 · ${formatBytes(totalSize)}`;

  if (state.files.length === 0) {
    elements.fileList.className = 'file-list empty';
    elements.fileList.innerHTML = '<p>还没有文件</p>';
    renderSendState();
    return;
  }

  elements.fileList.className = 'file-list';
  elements.fileList.replaceChildren();
  for (const file of state.files) {
    const item = document.createElement('div');
    item.className = 'file-item';
    item.innerHTML = '<span class="file-mark">文</span><span class="file-copy"><strong></strong><small></small></span><button class="file-remove" type="button" title="移除">×</button>';
    item.querySelector('strong').textContent = file.name;
    item.querySelector('small').textContent = formatBytes(file.size);
    item.querySelector('.file-remove').addEventListener('click', () => {
      state.files = state.files.filter((entry) => entry.path !== file.path);
      renderFiles();
    });
    elements.fileList.append(item);
  }
  renderSendState();
}
```

`pickFiles` 里 `setSelectedFiles(files)` 改为 `addFiles(files)`；`setSelectedFiles` 整体替换为：

```js
function addFiles(files) {
  const merged = mergeFiles(state.files, files);
  const addedCount = merged.length - state.files.length;
  if (addedCount === 0) return;
  state.files = merged;
  renderFiles();
  const totalSize = state.files.reduce((sum, file) => sum + file.size, 0);
  log(`已添加 ${addedCount} 个文件，队列共 ${state.files.length} 个，${formatBytes(totalSize)}。`);
}
```

`init()` 里 `onDroppedFiles` 回调中的 `setSelectedFiles(files)` 改为 `addFiles(files)`。

- [ ] **Step 7: 样式** `src/renderer/styles.css`

`.file-item` 的 `grid-template-columns: 36px 1fr;` 改为 `36px minmax(0, 1fr) 28px;`；
`.file-item strong, .file-item small` 选择器改为 `.file-copy strong, .file-copy small`；
新增：

```css
.file-remove {
  width: 28px;
  height: 28px;
  color: var(--muted);
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 16px;
}

.file-remove:hover {
  color: #823024;
  background: #ffd2ca;
}
```

- [ ] **Step 8: 语法检查 + 单测**

Run: `npm run check && node --test test/file-queue.test.js`
Expected: `Syntax check passed.` + 3 tests PASS。

- [ ] **Step 9: Commit**

```bash
git add src/renderer test/file-queue.test.js
git commit -m "feat: accumulate picked and dropped files instead of replacing the queue"
```

---

### Task 3: 接收端进度（P2）

**Files:**
- Modify: `src/main.js:173-224`（handleUpload）, `src/renderer/renderer.js:233-237`（progress 分支）
- Test: `test/transfer.test.js`

**Interfaces:**
- Produces: `transfer:event` 载荷 `{ direction: 'incoming', status: 'progress', deviceName, receivedBytes, totalSize }`。

- [ ] **Step 1: 写失败测试** `test/transfer.test.js`

```js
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/transfer.test.js`
Expected: FAIL —— `expected >=2 incoming progress events, got 0`（文件本身应已正确落盘）。

- [ ] **Step 3: 实现** `src/main.js` handleUpload

在 `const writes = [];` 之后、`const busboy = Busboy({...})` 之前插入：

```js
  const totalSize = Number(pending.request.totalSize) || 0;
  let receivedBytes = 0;
  let lastProgressAt = 0;
  const emitProgress = (force) => {
    const now = Date.now();
    if (!force && now - lastProgressAt < 150) return;
    lastProgressAt = now;
    sendToRenderer('transfer:event', {
      direction: 'incoming',
      status: 'progress',
      deviceName: pending.request.senderName,
      receivedBytes,
      totalSize
    });
  };
```

`busboy.on('file', ...)` 回调里，在 `const writeStream = ...` 之前插入：

```js
    file.on('data', (chunk) => {
      receivedBytes += chunk.length;
      emitProgress(false);
    });
```

`busboy.on('finish', ...)` 里 `await Promise.all(writes);` 之后、`if (failed)` 之前插入 `emitProgress(true);`（失败分支也会发，但渲染端随后收到错误状态；成功路径保证终值等于 totalSize）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/transfer.test.js`
Expected: PASS，1 test。

- [ ] **Step 5: 渲染端区分方向** `src/renderer/renderer.js`

progress 分支替换为：

```js
  if (event.status === 'progress') {
    const incoming = event.direction === 'incoming';
    const bytes = incoming ? event.receivedBytes : event.uploadedBytes;
    const percent = event.totalSize ? (bytes / event.totalSize) * 100 : 0;
    setProgress(percent);
    const label = incoming ? '正在接收' : '正在发送';
    setStatus(`${label} ${Math.round(percent)}%`, 'busy', `${Math.round(percent)}%`);
  }
```

- [ ] **Step 6: 语法检查**

Run: `npm run check`
Expected: `Syntax check passed.`

- [ ] **Step 7: Commit**

```bash
git add src/main.js src/renderer/renderer.js test/transfer.test.js
git commit -m "feat: report receive-side transfer progress"
```

---

### Task 4: 存活探测、真刷新、地址优选（P4）

**Files:**
- Modify: `src/main.js`（fetchIdentity 超时参数、normalizeService 地址优选、addDevice、startDiscovery 定时器、新增 probeDevices 与 devices:rescan）, `src/preload.js`, `src/renderer/renderer.js:158-164`
- Test: `test/discovery.test.js`, `test/discovery-slow.test.js`

**Interfaces:**
- Consumes: Task 1 的 `spawnAgent().bonjourUp(service)` / `.updates()` / `.invoke()`。
- Produces: IPC `devices:rescan` → `getDevices()`；preload `rescanDevices()`。

- [ ] **Step 1: 写失败测试** `test/discovery.test.js`

```js
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const { spawnAgent, waitFor } = require('./support');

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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/discovery.test.js`
Expected: FAIL —— `devices:rescan` handler 不存在（`Cannot read properties of undefined`），地址优选用例选到 `203.0.113.9`。

- [ ] **Step 3: 实现 main.js**

`fetchIdentity` 签名加超时参数：

```js
async function fetchIdentity(address, port, timeoutMs = 5000) {
  const response = await fetch(`http://${address}:${port}/identity`, {
    signal: AbortSignal.timeout(timeoutMs)
  });
```

`normalizeService` 上方新增，并把 `const address = addresses.find(...) || addresses[0] || service.host;` 换成 `const address = pickReachableAddress(addresses) || service.host;`：

```js
function pickReachableAddress(addresses) {
  const ipv4 = addresses.filter((item) => item && !item.includes(':'));
  if (ipv4.length === 0) return addresses[0];
  const prefixOf = (address) => address.split('.').slice(0, 3).join('.');
  const localPrefixes = getLocalIPv4Addresses().map(prefixOf);
  return ipv4.find((address) => localPrefixes.includes(prefixOf(address))) || ipv4[0];
}
```

`addDevice` 的 `state.devices.set(...)` 对象里加 `probeFailures: 0,`。

`startDiscovery` 的 `up` 回调改为走 addDevice（顺带重置失败计数）：

```js
  state.browser.on('up', (service) => {
    const device = normalizeService(service);
    if (device) addDevice(device);
  });
```

把结尾那段 120 秒清理 `setInterval` 整体替换为：

```js
  setInterval(() => { probeDevices().catch(() => {}); }, PROBE_INTERVAL_MS).unref();
  setInterval(() => { if (state.browser) state.browser.update(); }, RESCAN_INTERVAL_MS).unref();
```

文件顶部常量区（`MAX_CONFIRM_FILE_NAMES` 之后）加：

```js
const PROBE_INTERVAL_MS = 20_000;
const PROBE_TIMEOUT_MS = 3_000;
const MAX_PROBE_FAILURES = 3;
const RESCAN_INTERVAL_MS = 30_000;
```

`emitDevices` 上方新增：

```js
async function probeDevice(device) {
  try {
    const identity = await fetchIdentity(device.address, device.port, PROBE_TIMEOUT_MS);
    if (identity.id !== device.id) {
      device.probeFailures = MAX_PROBE_FAILURES;
      return;
    }
    device.lastSeen = Date.now();
    device.probeFailures = 0;
  } catch {
    device.probeFailures = (device.probeFailures || 0) + 1;
  }
}

async function probeDevices() {
  await Promise.all(Array.from(state.devices.values()).map(probeDevice));
  for (const [id, device] of state.devices) {
    if ((device.probeFailures || 0) >= MAX_PROBE_FAILURES) state.devices.delete(id);
  }
  emitDevices();
}
```

IPC 区加：

```js
ipcMain.handle('devices:rescan', async () => {
  if (state.browser) state.browser.update();
  await probeDevices();
  return getDevices();
});
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/discovery.test.js`
Expected: PASS，3 tests。

- [ ] **Step 5: 慢测试** `test/discovery-slow.test.js`

```js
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
```

注意：`node --test` 的文件级并发默认开启，但本文件只有一个用例；150 秒内探测定时器会跑 7 轮。

Run: `node --test test/discovery-slow.test.js`
Expected: PASS（约 150 秒）。修复前此用例必失败（设备在 120 秒被删）。

- [ ] **Step 6: preload + 刷新按钮**

`src/preload.js` 在 `getDevices` 之后加：

```js
  rescanDevices: () => ipcRenderer.invoke('devices:rescan'),
```

`src/renderer/renderer.js` 的 `refreshDevices` 改为：

```js
async function refreshDevices() {
  state.devices = await window.lanTransfer.rescanDevices();
  if (!state.devices.some((device) => device.id === state.selectedDeviceId)) {
    state.selectedDeviceId = null;
  }
  renderDevices();
  renderSendState();
}
```

刷新按钮监听改为带忙态、防重入：

```js
elements.refreshButton.addEventListener('click', async () => {
  elements.refreshButton.disabled = true;
  try {
    await refreshDevices();
  } finally {
    elements.refreshButton.disabled = false;
  }
});
```

- [ ] **Step 7: 全量快测 + 语法检查**

Run: `npm run check && npm test`
Expected: `Syntax check passed.` + 8 tests PASS（smoke 1 + file-queue 3 + transfer 1 + discovery 3）。

- [ ] **Step 8: Commit**

```bash
git add src/main.js src/preload.js src/renderer/renderer.js test/discovery.test.js test/discovery-slow.test.js
git commit -m "fix: keep discovered devices alive by probing, make refresh actually rescan"
```

---

### Task 5: 布局自适应、窗口尺寸、README（P3）

**Files:**
- Modify: `src/renderer/styles.css`, `src/main.js:28-41`, `README.md`

**Interfaces:**
- Consumes: Task 2 引入的 `.file-copy` / `.file-remove` 类名。

- [ ] **Step 1: 改 styles.css**

逐处替换：

| 位置 | 原值 | 新值 |
|---|---|---|
| `.app-shell` | `min-height: 100vh;` | `height: 100vh;` |
| `.rail` | `min-height: 100vh;` | `min-height: 0;` |
| `.workspace` | `min-width: 0;` | `min-width: 0;\n  min-height: 0;` |
| `.transfer-grid` | `grid-template-columns: minmax(320px, 1fr) 360px;` | `grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);` |
| `.drop-zone` | `min-height: 360px;` | `min-height: 0;` |
| `.queue-panel` | `min-height: 360px;` | `min-height: 0;` |
| `.file-list` | `flex: 1;` | `flex: 1;\n  min-height: 0;` |
| `.device-item` | `grid-template-columns: 38px 1fr;` | `grid-template-columns: 38px minmax(0, 1fr);` |

`@media (max-width: 900px)` 里的 `.app-shell` 块改为：

```css
  .app-shell {
    grid-template-columns: 1fr;
    height: auto;
    min-height: 100vh;
  }
```

- [ ] **Step 2: 改窗口尺寸** `src/main.js`

`width: 980,` → `width: 1120,`；`height: 680,` → `height: 720,`。`minWidth`/`minHeight` 不动。

- [ ] **Step 3: 静态核对**

Run: `grep -n "min-height\|grid-template-columns\|height: 100vh" src/renderer/styles.css`
Expected: `.transfer-grid` 不再出现 `360px`/`320px` 固定轨道；`.app-shell` 为 `height: 100vh`；`.drop-zone`/`.queue-panel` 为 `min-height: 0`。

- [ ] **Step 4: 更新 README**

「主要功能」里：
- `- 支持拖入文件或手动选择文件` → `- 支持拖入文件或手动选择文件，多次选择累加进队列，可单项移除`
- `- 显示传输进度和操作日志` → `- 发送端和接收端都显示传输进度和操作日志`
- `- 自动发现同一局域网内的设备` → `- 自动发现同一局域网内的设备，并定期探测保活（设备不会几分钟后凭空消失）`

「故障排查 › 看不到设备」段落改为：

```markdown
先点设备栏的刷新按钮，它会重新发起一次局域网扫描并探测已知设备。仍然看不到时，使用手动连接，填写对方应用左侧显示的 `IP:端口`。

设备出现在列表里但发送失败，通常是防火墙拦住了 TCP 端口，见下一节。
```

- [ ] **Step 5: 全量检查**

Run: `npm run check && npm test`
Expected: `Syntax check passed.` + 8 tests PASS。

- [ ] **Step 6: Commit**

```bash
git add src/renderer/styles.css src/main.js README.md
git commit -m "fix: make the layout fit the window; enlarge default window; update README"
```

---

## 用户验收（无法自动化的部分）

1. `npm install`（若尚未装）。
2. `npm start` 打开应用：默认窗口下队列面板右侧完整、底部状态面板完整。
3. 选一批文件再选另一批 → 队列累加；点"×"移除单项。
4. 两台机器互传：接收端能看到"正在接收 X%"。
5. 两台都开着放置 3 分钟以上 → 设备仍在列表；点刷新能重新扫到。