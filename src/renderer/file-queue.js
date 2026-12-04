function mergeFiles(existing, incoming) {
  const known = new Set(existing.map((file) => file.path));
  return existing.concat(incoming.filter((file) => !known.has(file.path)));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { mergeFiles };
}
