const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const Busboy = require('busboy');
const { Bonjour } = require('bonjour-service');

const SERVICE_TYPE = 'lanxfer';
const PREFERRED_PORT = 47821;
const MAX_CONFIRM_FILE_NAMES = 8;
const PROBE_INTERVAL_MS = 20_000;
const PROBE_TIMEOUT_MS = 3_000;
const MAX_PROBE_FAILURES = 3;
const RESCAN_INTERVAL_MS = 30_000;

const state = {
  mainWindow: null,
  server: null,
  bonjour: null,
  browser: null,
  publication: null,
  deviceId: crypto.randomUUID(),
  deviceName: os.hostname(),
  port: 0,
  devices: new Map(),
  pendingIncoming: new Map(),
  primaryAddress: null
};

let discoveryReady = Promise.resolve();

function createWindow() {
  state.mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 820,
    minHeight: 560,
    title: 'LAN File Transfer',
    backgroundColor: '#f6f8fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  state.mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function sendToRenderer(channel, payload) {
  if (state.mainWindow && !state.mainWindow.isDestroyed()) {
    state.mainWindow.webContents.send(channel, payload);
  }
}

function jsonResponse(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function sanitizeFileName(fileName) {
  return path.basename(String(fileName || 'file')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
}

function encodeRFC5987Value(value) {
  return encodeURIComponent(value)
    .replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function asciiFileNameFallback(fileName) {
  const parsed = path.parse(sanitizeFileName(fileName));
  const safeName = parsed.name.replace(/[^\x20-\x7e]/g, '_') || 'file';
  const safeExt = parsed.ext.replace(/[^\x20-\x7e]/g, '');
  return `${safeName}${safeExt}`.replace(/"/g, '%22');
}

function uniqueDestination(directory, fileName) {
  const parsed = path.parse(sanitizeFileName(fileName));
  let candidate = path.join(directory, `${parsed.name}${parsed.ext}`);
  let index = 1;

  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${parsed.name} (${index})${parsed.ext}`);
    index += 1;
  }

  return candidate;
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

async function askIncomingConfirmation(request) {
  const files = Array.isArray(request.files) ? request.files : [];
  const visibleNames = files.slice(0, MAX_CONFIRM_FILE_NAMES).map((file) => `- ${file.name}`).join('\n');
  const extraCount = files.length > MAX_CONFIRM_FILE_NAMES ? `\n...and ${files.length - MAX_CONFIRM_FILE_NAMES} more` : '';
  const message = `${request.senderName || 'Unknown device'} wants to send ${files.length} file(s), ${formatBytes(request.totalSize)}.`;
  const detail = `${visibleNames}${extraCount}\n\nFiles will be saved to Downloads.`;

  const options = {
    type: 'question',
    buttons: ['Receive', 'Reject'],
    defaultId: 0,
    cancelId: 1,
    title: 'Incoming file transfer',
    message,
    detail,
    noLink: true
  };
  const result = state.mainWindow && !state.mainWindow.isDestroyed()
    ? await dialog.showMessageBox(state.mainWindow, options)
    : await dialog.showMessageBox(options);

  return result.response === 0;
}

async function handleReceiveRequest(req, res) {
  try {
    const request = await readJson(req);
    if (!request.transferId || !Array.isArray(request.files)) {
      jsonResponse(res, 400, { accepted: false, error: 'Invalid transfer request.' });
      return;
    }

    const accepted = await askIncomingConfirmation(request);
    if (accepted) {
      state.pendingIncoming.set(request.transferId, {
        request,
        createdAt: Date.now()
      });
    }

    sendToRenderer('transfer:event', {
      direction: 'incoming',
      status: accepted ? 'accepted' : 'rejected',
      deviceName: request.senderName,
      fileCount: request.files.length,
      totalSize: request.totalSize
    });

    jsonResponse(res, 200, { accepted });
  } catch (error) {
    jsonResponse(res, 500, { accepted: false, error: error.message });
  }
}

async function handleUpload(req, res, url) {
  const transferId = url.searchParams.get('transferId');
  const pending = state.pendingIncoming.get(transferId);

  if (!pending) {
    jsonResponse(res, 403, { ok: false, error: 'Transfer was not accepted or has expired.' });
    req.resume();
    return;
  }

  const downloads = app.getPath('downloads');
  const savedFiles = [];
  const writes = [];
  let failed = false;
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
  const busboy = Busboy({
    headers: req.headers,
    defParamCharset: 'utf8'
  });

  busboy.on('file', (_fieldName, file, info) => {
    const destination = uniqueDestination(downloads, info.filename);
    savedFiles.push(destination);
    file.on('data', (chunk) => {
      receivedBytes += chunk.length;
      emitProgress(false);
    });
    const writeStream = fs.createWriteStream(destination);
    writes.push(pipeline(file, writeStream).catch(() => {
      failed = true;
    }));
  });

  busboy.on('error', () => {
    failed = true;
  });

  busboy.on('finish', async () => {
    await Promise.all(writes);
    emitProgress(true);
    state.pendingIncoming.delete(transferId);
    if (failed) {
      jsonResponse(res, 500, { ok: false, error: 'Failed to save one or more files.' });
      return;
    }

    sendToRenderer('transfer:event', {
      direction: 'incoming',
      status: 'completed',
      deviceName: pending.request.senderName,
      fileCount: savedFiles.length,
      savedFiles
    });
    jsonResponse(res, 200, { ok: true, savedFiles: savedFiles.map((file) => path.basename(file)) });
  });

  req.pipe(busboy);
}

async function handleHttpRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/identity') {
    jsonResponse(res, 200, getSelf());
    return;
  }

  if (req.method === 'POST' && url.pathname === '/receive-request') {
    await handleReceiveRequest(req, res);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/register-peer') {
    await handleRegisterPeer(req, res);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/upload') {
    await handleUpload(req, res, url);
    return;
  }

  jsonResponse(res, 404, { error: 'Not found.' });
}

function startServer() {
  return new Promise((resolve, reject) => {
    state.server = http.createServer((req, res) => {
      handleHttpRequest(req, res).catch((error) => {
        jsonResponse(res, 500, { error: error.message });
      });
    });

    let fellBack = false;
    state.server.on('error', (error) => {
      if (error.code === 'EADDRINUSE' && !fellBack) {
        fellBack = true;
        state.server.listen(0);
        return;
      }
      reject(error);
    });
    state.server.listen(PREFERRED_PORT, () => {
      state.port = state.server.address().port;
      resolve();
    });
  });
}

function pickReachableAddress(addresses) {
  const ipv4 = addresses.filter((item) => item && !item.includes(':'));
  if (ipv4.length === 0) return addresses[0];
  const prefixOf = (address) => address.split('.').slice(0, 3).join('.');
  const localPrefixes = getLocalIPv4Addresses().map(prefixOf);
  return ipv4.find((address) => localPrefixes.includes(prefixOf(address))) || ipv4[0];
}

function isIPv4Address(value) {
  return typeof value === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) && value !== '0.0.0.0';
}

function normalizeService(service) {
  const txt = service.txt || {};
  const deviceId = txt.deviceId;
  if (!deviceId || deviceId === state.deviceId) return null;

  const addresses = Array.isArray(service.addresses) ? service.addresses : [];
  // 报文来源地址就是对方此刻真实可用的地址，优先于 mDNS 里可能过期的 A 记录。
  const referer = service.referer && service.referer.address;
  const address = (isIPv4Address(referer) ? referer : null) || pickReachableAddress(addresses) || service.host;
  if (!address) return null;

  return {
    id: deviceId,
    name: txt.deviceName || service.name || 'Unknown device',
    host: service.host,
    address,
    port: service.port,
    platform: txt.platform || 'unknown',
    lastSeen: Date.now()
  };
}

function getLocalIPv4Addresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && item.family === 'IPv4' && !item.internal)
    .map((item) => item.address);
}

// 系统默认路由未必走真实局域网：VPN（OpenVPN 的 0/1 + 128/1 路由）、WSL、
// Hyper-V 等虚拟网卡常常优先级更高。这里按网卡名与掩码挑一个像局域网的口。
const VIRTUAL_INTERFACE_PATTERN = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Loopback|Bluetooth|TAP|VPN|utun|awdl|llw|ipsec|teredo|isatap|虚拟|蓝牙/i;

function maskToPrefixLength(netmask) {
  return String(netmask || '')
    .split('.')
    .map((part) => Number(part))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 255)
    .map((value) => (value >>> 0).toString(2).replace(/0/g, '').length)
    .reduce((sum, count) => sum + count, 0);
}

function pickDiscoveryAddress() {
  const candidates = [];
  for (const [name, items] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL_INTERFACE_PATTERN.test(name)) continue;
    for (const item of items || []) {
      if (!item || item.family !== 'IPv4' || item.internal) continue;
      if (item.address.startsWith('169.254.')) continue;
      const prefix = maskToPrefixLength(item.netmask);
      // 点对点 VPN / 隧道一般是 /30、/31、/32，不作为局域网发现网卡
      if (!prefix || prefix >= 30) continue;
      candidates.push({ address: item.address, prefix });
    }
  }

  if (candidates.length === 0) {
    return getLocalIPv4Addresses().find((address) => !address.startsWith('169.254.')) || null;
  }

  // 常见家用 / 办公局域网是 /24，优先选最接近 /24 的网段
  candidates.sort((left, right) => Math.abs(left.prefix - 24) - Math.abs(right.prefix - 24));
  return candidates[0].address;
}

function orderAddresses(addresses) {
  if (!state.primaryAddress) return addresses;
  return addresses.slice().sort((left, right) => {
    if (left === state.primaryAddress) return -1;
    if (right === state.primaryAddress) return 1;
    return 0;
  });
}

function normalizeRemoteAddress(address) {
  return String(address || '')
    .replace(/^::ffff:/, '')
    .replace(/^::1$/, '127.0.0.1');
}

function addDevice(device) {
  if (!device.id || device.id === state.deviceId || !device.address || !device.port) {
    return false;
  }

  state.devices.set(device.id, {
    id: device.id,
    name: device.name || device.address,
    host: device.host || device.address,
    address: device.address,
    port: device.port,
    platform: device.platform || 'unknown',
    lastSeen: Date.now(),
    probeFailures: 0
  });
  emitDevices();
  return true;
}

async function handleRegisterPeer(req, res) {
  try {
    const peer = await readJson(req);
    const remoteAddress = normalizeRemoteAddress(req.socket.remoteAddress);
    const address = peer.address || remoteAddress;
    const added = addDevice({
      id: peer.id,
      name: peer.name,
      address,
      host: address,
      port: Number(peer.port),
      platform: peer.platform
    });

    if (!added) {
      jsonResponse(res, 400, { ok: false, error: 'Invalid peer registration.' });
      return;
    }

    jsonResponse(res, 200, { ok: true });
  } catch (error) {
    jsonResponse(res, 500, { ok: false, error: error.message });
  }
}

function normalizeManualAddress(input) {
  const value = String(input || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!value.includes(':')) {
    throw new Error('请输入 IP:端口，例如 192.168.1.103:59065');
  }
  const [address, portText] = value.split(':');
  const port = Number(portText);
  if (!address || !Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('地址格式不正确，请输入 IP:端口');
  }
  return { address, port };
}

async function fetchIdentity(address, port, timeoutMs = 5000) {
  const response = await fetch(`http://${address}:${port}/identity`, {
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    throw new Error('这个地址没有响应 LAN File Transfer 服务');
  }
  return data;
}

async function connectDevice(_event, { address }) {
  const target = normalizeManualAddress(address);
  const identity = await fetchIdentity(target.address, target.port);
  if (identity.id === state.deviceId) {
    throw new Error('不能连接到本机自己');
  }

  const device = {
    id: identity.id,
    name: identity.name || target.address,
    address: target.address,
    host: target.address,
    port: target.port,
    platform: identity.platform || 'unknown',
    lastSeen: Date.now()
  };
  addDevice(device);

  let reverseRegistered = false;
  try {
    await postJson(device, '/register-peer', {
      id: state.deviceId,
      name: state.deviceName,
      port: state.port,
      platform: process.platform
    });
    reverseRegistered = true;
  } catch {
    reverseRegistered = false;
  }

  return {
    ...device,
    reverseRegistered
  };
}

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

function emitDevices() {
  sendToRenderer('devices:changed', getDevices());
}

async function startDiscovery() {
  state.primaryAddress = pickDiscoveryAddress();

  state.bonjour = new Bonjour(state.primaryAddress ? { interface: state.primaryAddress } : {});
  state.publication = state.bonjour.publish({
    name: `${state.deviceName}-${state.deviceId.slice(0, 8)}`,
    type: SERVICE_TYPE,
    port: state.port,
    txt: {
      deviceId: state.deviceId,
      deviceName: state.deviceName,
      platform: process.platform
    }
  });

  state.browser = state.bonjour.find({ type: SERVICE_TYPE });
  state.browser.on('up', (service) => {
    const device = normalizeService(service);
    if (device) addDevice(device);
  });

  state.browser.on('down', (service) => {
    const device = normalizeService(service);
    if (!device) return;
    state.devices.delete(device.id);
    emitDevices();
  });

  setInterval(() => { probeDevices().catch(() => {}); }, PROBE_INTERVAL_MS).unref();
  setInterval(() => { if (state.browser) state.browser.update(); }, RESCAN_INTERVAL_MS).unref();
}

function getSelf() {
  return {
    id: state.deviceId,
    name: state.deviceName,
    port: state.port,
    platform: process.platform,
    addresses: orderAddresses(getLocalIPv4Addresses())
  };
}

function getDevices() {
  return Array.from(state.devices.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((device) => ({
      id: device.id,
      name: device.name,
      address: device.address,
      port: device.port,
      platform: device.platform
    }));
}

async function postJson(device, pathname, body) {
  const response = await fetch(`http://${device.address}:${device.port}${pathname}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed with HTTP ${response.status}`);
  }
  return data;
}

function createMultipartHeader(boundary, filePath) {
  const fileName = path.basename(filePath);
  const fallbackName = asciiFileNameFallback(fileName);
  const encodedFileName = encodeRFC5987Value(fileName);
  return Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="files"; filename="${fallbackName}"; filename*=UTF-8''${encodedFileName}\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8'
  );
}

async function uploadFiles(device, transferId, filePaths, totalSize) {
  const boundary = `----lan-transfer-${crypto.randomBytes(12).toString('hex')}`;
  const footer = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const separators = filePaths.map(() => Buffer.from('\r\n', 'utf8'));
  const headers = filePaths.map((filePath) => createMultipartHeader(boundary, filePath));
  const contentLength = headers.reduce((sum, header) => sum + header.length, 0) +
    separators.reduce((sum, separator) => sum + separator.length, 0) +
    footer.length +
    totalSize;

  let uploadedFileBytes = 0;
  const request = http.request({
    hostname: device.address,
    port: device.port,
    path: `/upload?transferId=${encodeURIComponent(transferId)}`,
    method: 'POST',
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': contentLength
    }
  });

  const responsePromise = new Promise((resolve, reject) => {
    request.on('error', reject);
    request.on('response', (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const data = text ? JSON.parse(text) : {};
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(data);
        } else {
          reject(new Error(data.error || `Upload failed with HTTP ${response.statusCode}`));
        }
      });
    });
  });

  for (let index = 0; index < filePaths.length; index += 1) {
    request.write(headers[index]);
    const stream = fs.createReadStream(filePaths[index]);
    stream.on('data', (chunk) => {
      uploadedFileBytes += chunk.length;
      sendToRenderer('transfer:event', {
        direction: 'outgoing',
        status: 'progress',
        deviceName: device.name,
        uploadedBytes: uploadedFileBytes,
        totalSize
      });
    });
    await pipeline(stream, request, { end: false });
    request.write(separators[index]);
  }

  request.end(footer);
  return responsePromise;
}

async function sendFiles(_event, { deviceId, filePaths }) {
  const device = state.devices.get(deviceId);
  if (!device) {
    throw new Error('Device is no longer available.');
  }

  const files = filePaths.map((filePath) => {
    const stats = fs.statSync(filePath);
    return {
      path: filePath,
      name: path.basename(filePath),
      size: stats.size,
      isFile: stats.isFile()
    };
  }).filter((file) => file.isFile);

  if (files.length === 0) {
    throw new Error('Choose at least one file to send.');
  }

  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  const transferId = crypto.randomUUID();

  sendToRenderer('transfer:event', {
    direction: 'outgoing',
    status: 'requesting',
    deviceName: device.name,
    fileCount: files.length,
    totalSize
  });

  const decision = await postJson(device, '/receive-request', {
    transferId,
    senderId: state.deviceId,
    senderName: state.deviceName,
    files: files.map(({ name, size }) => ({ name, size })),
    totalSize
  });

  if (!decision.accepted) {
    sendToRenderer('transfer:event', {
      direction: 'outgoing',
      status: 'rejected',
      deviceName: device.name
    });
    return { ok: false, rejected: true };
  }

  sendToRenderer('transfer:event', {
    direction: 'outgoing',
    status: 'uploading',
    deviceName: device.name,
    fileCount: files.length,
    totalSize
  });

  await uploadFiles(device, transferId, files.map((file) => file.path), totalSize);

  sendToRenderer('transfer:event', {
    direction: 'outgoing',
    status: 'completed',
    deviceName: device.name,
    fileCount: files.length,
    totalSize
  });

  return { ok: true };
}

ipcMain.handle('self:get', () => getSelf());
ipcMain.handle('devices:list', () => getDevices());
ipcMain.handle('devices:connect', connectDevice);
ipcMain.handle('devices:rescan', async () => {
  await discoveryReady;
  if (state.browser) {
    state.browser.update();
    // 浏览器只对新设备发 up 事件；刷新时把已知服务按当前地址重新登记一遍，
    // 这样被误删或地址变化的设备也能回来。
    if (Array.isArray(state.browser.services)) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (const service of state.browser.services) {
        const device = normalizeService(service);
        if (device) addDevice(device);
      }
    }
  }
  await probeDevices();
  return getDevices();
});
ipcMain.handle('files:pick', async () => {
  const result = await dialog.showOpenDialog(state.mainWindow, {
    title: 'Choose files to send',
    properties: ['openFile', 'multiSelections']
  });
  if (result.canceled) return [];
  return result.filePaths.map((filePath) => {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) return null;
    return {
      path: filePath,
      name: path.basename(filePath),
      size: stats.size
    };
  }).filter(Boolean);
});
ipcMain.handle('files:send', sendFiles);
ipcMain.handle('downloads:open', () => shell.openPath(app.getPath('downloads')));

app.whenReady().then(async () => {
  await startServer();
  discoveryReady = startDiscovery().catch((error) => {
    console.error('discovery failed:', error);
  });
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('before-quit', () => {
  if (state.browser) state.browser.stop();
  if (state.publication) state.publication.stop();
  if (state.bonjour) state.bonjour.destroy();
  if (state.server) state.server.close();
});
