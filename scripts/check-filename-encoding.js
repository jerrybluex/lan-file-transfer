const Busboy = require('busboy');

function encodeRFC5987Value(value) {
  return encodeURIComponent(value)
    .replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function parseMultipartFileName(fileName) {
  return new Promise((resolve, reject) => {
    const boundary = '----lan-transfer-test';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="files"; filename="fallback.txt"; filename*=UTF-8''${encodeRFC5987Value(fileName)}\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n` +
        'hello\r\n' +
        `--${boundary}--\r\n`,
        'utf8'
      )
    ]);
    const busboy = Busboy({
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      defParamCharset: 'utf8'
    });

    busboy.on('file', (_field, file, info) => {
      file.resume();
      resolve(info.filename);
    });
    busboy.on('error', reject);
    busboy.end(body);
  });
}

(async () => {
  const expected = '中文 文件-测试.txt';
  const actual = await parseMultipartFileName(expected);
  if (actual !== expected) {
    throw new Error(`Filename encoding failed. Expected "${expected}", got "${actual}"`);
  }
  console.log('Filename encoding check passed.');
})();
