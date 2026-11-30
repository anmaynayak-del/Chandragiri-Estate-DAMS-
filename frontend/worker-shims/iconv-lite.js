// Express only uses iconv-lite here to decode request bodies. Cloudflare's
// runtime has standards-based TextDecoder, which avoids iconv-lite's Node
// stream extension (not available in a Worker bundle).
function decoder(encoding = 'utf-8') {
  const value = String(encoding).toLowerCase();
  const label = value === 'utf8' ? 'utf-8' : value;
  const textDecoder = new TextDecoder(label, { fatal: false });
  return {
    write(chunk) { return textDecoder.decode(chunk, { stream: true }); },
    end() { return textDecoder.decode(); },
  };
}

function encodingExists(encoding) {
  try {
    new TextDecoder(String(encoding).toLowerCase() === 'utf8' ? 'utf-8' : encoding);
    return true;
  } catch {
    return false;
  }
}

function getDecoder(encoding) {
  if (!encodingExists(encoding)) throw new Error(`Encoding not recognized: '${encoding}'`);
  return decoder(encoding);
}

function decode(input, encoding) {
  return new TextDecoder(String(encoding).toLowerCase() === 'utf8' ? 'utf-8' : encoding).decode(input);
}

module.exports = { decode, encodingExists, getDecoder };
