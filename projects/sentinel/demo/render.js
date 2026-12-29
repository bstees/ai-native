'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateManifest, parseStrictJson } = require('./capture');

const TEMPLATE_PATH = path.join(__dirname, 'viewer.html');
const MAX_MANIFEST_BYTES = 64 * 1024;

function replaceExactlyOnce(text, token, value) {
  if (text.split(token).length !== 2) throw new Error('Invalid replay template');
  return text.replace(token, () => value);
}

function contentHash(template, tag, id) {
  const open = '<' + tag + ' id="' + id + '">';
  const end = '</' + tag + '>';
  if (template.split(open).length !== 2) throw new Error('Invalid replay template');
  const content = template.split(open)[1].split(end)[0];
  return crypto.createHash('sha256').update(content, 'utf8').digest('base64');
}

// The only dynamic material in the template is Base64-encoded JSON from the
// strictly validated manifest. It resides in a nonexecutable data block,
// not JavaScript source. All display fields are assigned with textContent.
function renderManifest(manifest) {
  validateManifest(manifest);
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  if (manifestBytes.length > MAX_MANIFEST_BYTES) {
    throw new Error('Visual evidence manifest exceeds its size limit');
  }
  const encoded = manifestBytes.toString('base64');
  let template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  // Hash the exact immutable viewer assets before inserting manifest data.
  // Normalize CRLF because browsers normalize newlines in HTML parsing.
  template = template.replace(/\r\n?/g, '\n');
  template = replaceExactlyOnce(template, '__REPLAY_SCRIPT_HASH__', contentHash(template, 'script', 'replay-script'));
  template = replaceExactlyOnce(template, '__REPLAY_STYLE_HASH__', contentHash(template, 'style', 'replay-styles'));
  template = replaceExactlyOnce(template, '__EVIDENCE_BASE64__', encoded);
  return template;
}

function readBoundedManifest(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw new Error('Invalid manifest file');
    const buf = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const count = fs.readSync(fd, buf, total, buf.length - total, null);
      if (count === 0) break;
      total += count;
    }
    if (total > MAX_MANIFEST_BYTES) throw new Error('Invalid manifest file');
    return parseStrictJson(buf.subarray(0, total));
  } finally {
    fs.closeSync(fd);
  }
}

function safeOutput(output) {
  if (!path.isAbsolute(output) || path.normalize(output) !== output) {
    throw new Error('Output path must be absolute and normalized');
  }
  const parent = path.dirname(output);
  const stat = fs.lstatSync(parent);
  const root = fs.realpathSync(path.resolve(__dirname, '../../..'));
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(parent) !== parent
      || typeof process.getuid !== 'function' || stat.uid !== process.getuid()
      || (stat.mode & 0o022) !== 0 || parent === root || parent.startsWith(root + path.sep)) {
    throw new Error('Output parent must be an owned real directory outside the source tree');
  }
}

function main(args) {
  if (args.length !== 4 || args[0] !== '--manifest' || args[2] !== '--output'
      || !args[1] || !args[3]) {
    throw new Error('Invalid arguments');
  }
  safeOutput(args[3]);
  const manifest = readBoundedManifest(args[1]);
  const html = renderManifest(manifest);
  // Exclusive creation prevents replacing an existing file or following a
  // destination symlink. The private deliverable is not world-readable.
  const fd = fs.openSync(args[3], fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(fd, html, 'utf8');
  } catch (error) {
    // Remove only our own partially written output, never a pre-existing file.
    const created = fs.fstatSync(fd);
    const current = fs.lstatSync(args[3], { throwIfNoEntry: false });
    if (current && current.dev === created.dev && current.ino === created.ino) {
      fs.unlinkSync(args[3]);
    }
    throw error;
  } finally {
    fs.closeSync(fd);
  }
  process.stdout.write('Sentinel execution-event replay rendered from validated manifest.\n');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch {
    // Never print source paths, raw parser errors, or candidate manifest data.
    process.stderr.write('Sentinel replay render failed; no validated output produced.\n');
    process.exitCode = 1;
  }
}

module.exports = { renderManifest };
