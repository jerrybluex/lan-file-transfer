const elements = {
  selfStatus: document.querySelector('#selfStatus'),
  selfName: document.querySelector('#selfName'),
  selfMeta: document.querySelector('#selfMeta'),
  selfAddresses: document.querySelector('#selfAddresses'),
  manualAddress: document.querySelector('#manualAddress'),
  connectButton: document.querySelector('#connectButton'),
  targetName: document.querySelector('#targetName'),
  deviceList: document.querySelector('#deviceList'),
  fileList: document.querySelector('#fileList'),
  queueSummary: document.querySelector('#queueSummary'),
  pickZone: document.querySelector('#pickZone'),
  clearFilesButton: document.querySelector('#clearFilesButton'),
  sendButton: document.querySelector('#sendButton'),
  refreshButton: document.querySelector('#refreshButton'),
  openDownloadsButton: document.querySelector('#openDownloadsButton'),
  statusText: document.querySelector('#statusText'),
  statusPill: document.querySelector('#statusPill'),
  progressBar: document.querySelector('#progressBar'),
  activityLog: document.querySelector('#activityLog')
};

const state = {
  self: null,
  devices: [],
  selectedDeviceId: null,
  files: []
};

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

function platformName(platform) {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'macOS';
  if (platform === 'linux') return 'Linux';
  return platform || 'Unknown';
}

function platformGlyph(platform) {
  if (platform === 'darwin') return '⌘';
  if (platform === 'win32') return '⊞';
  return '◆';
}

function setStatus(text, tone = 'idle', pillText = text) {
  elements.statusText.textContent = text;
  elements.statusPill.textContent = pillText;
  elements.statusPill.dataset.tone = tone;
}

function setProgress(percent) {
  elements.progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function log(message) {
  const item = document.createElement('p');
  item.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
  if (elements.activityLog.children.length === 1 && elements.activityLog.textContent.includes('等待操作')) {
    elements.activityLog.replaceChildren();
  }
  elements.activityLog.prepend(item);
}

function renderSelf() {
  if (!state.self) return;
  elements.selfStatus.dataset.ready = 'true';
  elements.selfName.textContent = state.self.name;
  elements.selfMeta.textContent = `${platformName(state.self.platform)} · 端口 ${state.self.port}`;
  const addresses = Array.isArray(state.self.addresses) ? state.self.addresses : [];
  elements.selfAddresses.replaceChildren();
  for (const address of addresses) {
    const item = document.createElement('button');
    item.className = 'address-token';
    item.type = 'button';
    item.textContent = `${address}:${state.self.port}`;
    item.title = '复制地址';
    item.addEventListener('click', async () => {
      await navigator.clipboard.writeText(item.textContent);
      log(`已复制 ${item.textContent}`);
    });
    elements.selfAddresses.append(item);
  }
}

function renderDevices() {
  if (state.devices.length === 0) {
    elements.deviceList.className = 'device-list empty';
    elements.deviceList.innerHTML = '<p>暂无设备</p>';
    state.selectedDeviceId = null;
    elements.targetName.textContent = '选择一台设备';
    renderSendState();
    return;
  }

  elements.deviceList.className = 'device-list';
  elements.deviceList.replaceChildren();
  for (const device of state.devices) {
    const button = document.createElement('button');
    button.className = 'device-item';
    button.dataset.active = String(device.id === state.selectedDeviceId);
    button.innerHTML = `
      <span class="device-icon">${platformGlyph(device.platform)}</span>
      <span class="device-copy">
        <strong></strong>
        <small></small>
      </span>
    `;
    button.querySelector('strong').textContent = device.name;
    button.querySelector('small').textContent = `${platformName(device.platform)} · ${device.address}:${device.port}`;
    button.addEventListener('click', () => {
      state.selectedDeviceId = device.id;
      elements.targetName.textContent = device.name;
      renderDevices();
      renderSendState();
    });
    elements.deviceList.append(button);
  }

  const selected = state.devices.find((device) => device.id === state.selectedDeviceId);
  elements.targetName.textContent = selected ? selected.name : '选择一台设备';
}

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

function renderSendState() {
  elements.sendButton.disabled = !state.selectedDeviceId || state.files.length === 0;
}

async function refreshDevices() {
  state.devices = await window.lanTransfer.rescanDevices();
  if (!state.devices.some((device) => device.id === state.selectedDeviceId)) {
    state.selectedDeviceId = null;
  }
  renderDevices();
  renderSendState();
}

async function connectManualDevice() {
  const address = elements.manualAddress.value.trim();
  if (!address) return;
  try {
    setStatus('正在连接', 'busy', '连接中');
    const device = await window.lanTransfer.connectDevice(address);
    state.selectedDeviceId = device.id;
    elements.manualAddress.value = '';
    await refreshDevices();
    elements.targetName.textContent = device.name;
    setStatus('Ready', 'idle', '空闲');
    log(device.reverseRegistered
      ? `已连接 ${device.name}，双方都可以互相发送。`
      : `已连接 ${device.name}，但对方未能自动登记本机。`);
  } catch (error) {
    setStatus('连接失败', 'error', '失败');
    log(`手动连接失败：${error.message}`);
  }
}

async function pickFiles() {
  const files = await window.lanTransfer.pickFiles();
  if (files.length === 0) return;
  addFiles(files);
}

function addFiles(files) {
  const merged = mergeFiles(state.files, files);
  const addedCount = merged.length - state.files.length;
  if (addedCount === 0) return;
  state.files = merged;
  renderFiles();
  const totalSize = state.files.reduce((sum, file) => sum + file.size, 0);
  log(`已添加 ${addedCount} 个文件，队列共 ${state.files.length} 个，${formatBytes(totalSize)}。`);
}

async function sendSelectedFiles() {
  const device = state.devices.find((item) => item.id === state.selectedDeviceId);
  if (!device) return;

  try {
    elements.sendButton.disabled = true;
    setProgress(0);
    setStatus('等待确认', 'busy', '等待');
    await window.lanTransfer.sendFiles(device.id, state.files.map((file) => file.path));
  } catch (error) {
    setStatus('发送失败', 'error', '失败');
    log(`发送失败：${error.message}`);
  } finally {
    renderSendState();
  }
}

function handleTransferEvent(event) {
  if (event.status === 'requesting') {
    setStatus('等待确认', 'busy', '等待');
    log(`正在等待 ${event.deviceName} 确认接收。`);
  }
  if (event.status === 'accepted') {
    setStatus('已确认', 'busy', '确认');
    log(`${event.deviceName || '对方'} 已确认接收。`);
  }
  if (event.status === 'rejected') {
    setStatus('已拒绝', 'error', '拒绝');
    log(`${event.deviceName || '对方'} 已拒绝传输。`);
  }
  if (event.status === 'uploading') {
    setStatus('正在发送', 'busy', '发送中');
    log(`开始向 ${event.deviceName} 发送 ${event.fileCount} 个文件。`);
  }
  if (event.status === 'progress') {
    const incoming = event.direction === 'incoming';
    const bytes = incoming ? event.receivedBytes : event.uploadedBytes;
    const percent = event.totalSize ? (bytes / event.totalSize) * 100 : 0;
    setProgress(percent);
    const label = incoming ? '正在接收' : '正在发送';
    setStatus(`${label} ${Math.round(percent)}%`, 'busy', `${Math.round(percent)}%`);
  }
  if (event.status === 'completed') {
    setProgress(100);
    setStatus('完成', 'success', '完成');
    if (event.direction === 'incoming') {
      log(`已接收 ${event.fileCount} 个文件，保存到下载目录。`);
    } else {
      log(`已完成向 ${event.deviceName} 的发送。`);
    }
  }
}

async function init() {
  state.self = await window.lanTransfer.getSelf();
  renderSelf();
  await refreshDevices();
  setStatus('Ready', 'idle', '空闲');

  window.lanTransfer.onDevicesChanged((devices) => {
    state.devices = devices;
    renderDevices();
  });
  window.lanTransfer.onTransferEvent(handleTransferEvent);
  window.lanTransfer.onDroppedFiles((files) => {
    if (files.length > 0) addFiles(files);
  });
}

elements.pickZone.addEventListener('click', pickFiles);
elements.clearFilesButton.addEventListener('click', () => {
  state.files = [];
  renderFiles();
});
elements.sendButton.addEventListener('click', sendSelectedFiles);
elements.refreshButton.addEventListener('click', async () => {
  elements.refreshButton.disabled = true;
  try {
    await refreshDevices();
  } finally {
    elements.refreshButton.disabled = false;
  }
});
elements.connectButton.addEventListener('click', connectManualDevice);
elements.manualAddress.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') connectManualDevice();
});
elements.openDownloadsButton.addEventListener('click', () => window.lanTransfer.openDownloads());

init().catch((error) => {
  setStatus('启动失败', 'error', '失败');
  log(`启动失败：${error.message}`);
});
