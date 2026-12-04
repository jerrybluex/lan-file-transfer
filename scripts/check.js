const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const files = [
  'src/main.js',
  'src/preload.js',
  'src/renderer/renderer.js'
];

for (const relative of files) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) {
    throw new Error(`Missing required file: ${relative}`);
  }
  require('node:child_process').execFileSync(process.execPath, ['--check', absolute], {
    stdio: 'inherit'
  });
}

require('node:child_process').execFileSync(process.execPath, [
  path.join(root, 'scripts', 'check-filename-encoding.js')
], {
  stdio: 'inherit'
});

console.log('Syntax check passed.');
