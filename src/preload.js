const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('lanTransfer', {
  getSelf: () => ipcRenderer.invoke('self:get'),
  rescanDevices: () => ipcRenderer.invoke('devices:rescan'),
  connectDevice: (address) => ipcRenderer.invoke('devices:connect', { address }),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  sendFiles: (deviceId, filePaths) => ipcRenderer.invoke('files:send', { deviceId, filePaths }),
  openDownloads: () => ipcRenderer.invoke('downloads:open'),
  onDroppedFiles: (callback) => {
    const listener = (event) => callback(event.detail);
    window.addEventListener('lan-transfer:dropped-files', listener);
    return () => window.removeEventListener('lan-transfer:dropped-files', listener);
  },
  onDevicesChanged: (callback) => {
    const listener = (_event, devices) => callback(devices);
    ipcRenderer.on('devices:changed', listener);
    return () => ipcRenderer.removeListener('devices:changed', listener);
  },
  onTransferEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('transfer:event', listener);
    return () => ipcRenderer.removeListener('transfer:event', listener);
  }
});

window.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('dragover', (event) => {
    if (event.target.closest('#pickZone')) {
      event.preventDefault();
    }
  });

  document.addEventListener('drop', (event) => {
    if (!event.target.closest('#pickZone')) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files)
      .map((file) => ({
        path: webUtils.getPathForFile(file),
        name: file.name,
        size: file.size
      }))
      .filter((file) => file.path);

    window.dispatchEvent(new CustomEvent('lan-transfer:dropped-files', {
      detail: files
    }));
  });
});
