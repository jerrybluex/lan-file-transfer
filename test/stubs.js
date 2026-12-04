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
