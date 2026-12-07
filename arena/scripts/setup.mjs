#!/usr/bin/env node
/**
 * One-time downloader for the pinned Ironsmith WebAssembly rules engine (ironsmith-wasm).
 * - Runs on Linux, macOS, and Windows using built-in Node.js modules only (no curl/tar/Java required).
 * - Never auto-updates after the initial download (pass --force to re-download).
 * - Pre-compresses engine_bg.wasm -> engine_bg.wasm.gz so the Express server streams gzip at 0% CPU.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ARENA_ROOT = path.resolve(__dirname, '..');
const DEST_DIR = path.join(ARENA_ROOT, 'web', 'vendor', 'ironsmith');
const PINNED_VERSION = (process.env.IRONSMITH_VERSION || '1.0.4').trim();
const FORCE = process.argv.includes('--force');

const WASM_PATH = path.join(DEST_DIR, 'engine_bg.wasm');
const WASM_GZ_PATH = path.join(DEST_DIR, 'engine_bg.wasm.gz');
const VERSION_FILE = path.join(DEST_DIR, '.version');

function readString(buf, start, len) {
  let end = start;
  const max = start + len;
  while (end < max && buf[end] !== 0) end++;
  return buf.toString('utf8', start, end);
}

/** Minimal POSIX ustar/PAX tarball extractor for npm package tarballs. */
function extractNpmTarball(tarBuf, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  let offset = 0;
  let paxPath = null;
  let extracted = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    // Two zero blocks signal end of archive
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const sizeOct = readString(header, 124, 12).trim();
    const typeFlag = String.fromCharCode(header[156] || 48);
    const size = sizeOct ? parseInt(sizeOct, 8) : 0;
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;

    if (typeFlag === 'x' || typeFlag === 'g') {
      // PAX extended header: look for "path=..."
      const paxText = tarBuf.toString('utf8', dataStart, dataEnd);
      const m = paxText.match(/\d+ path=([^\n]+)\n/);
      if (m) paxPath = m[1];
    } else {
      const fullName = paxPath || (prefix ? `${prefix}/${rawName}` : rawName);
      paxPath = null;

      if (typeFlag === '0' || typeFlag === '\0') {
        // Strip leading "package/" prefix used by npm tarballs
        const rel = fullName.replace(/^\.?\//, '').replace(/^package\//, '');
        if (rel && !rel.includes('..') && !path.isAbsolute(rel)) {
          const target = path.resolve(outDir, rel);
          if (target.startsWith(path.resolve(outDir) + path.sep)) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, tarBuf.subarray(dataStart, dataEnd));
            extracted++;
          }
        }
      }
    }

    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  return extracted;
}

async function ensurePrecompressedWasm() {
  if (!fs.existsSync(WASM_PATH)) return;
  if (!FORCE && fs.existsSync(WASM_GZ_PATH)) return;
  console.log('Pre-compressing engine_bg.wasm -> engine_bg.wasm.gz for fast browser delivery...');
  const raw = fs.readFileSync(WASM_PATH);
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(WASM_GZ_PATH, gz);
  const rawMb = (raw.length / (1024 * 1024)).toFixed(1);
  const gzMb = (gz.length / (1024 * 1024)).toFixed(1);
  console.log(`Pre-compressed WASM: ${rawMb} MB -> ${gzMb} MB gzip`);
}

async function main() {
  if (!FORCE && fs.existsSync(WASM_PATH)) {
    const installed = fs.existsSync(VERSION_FILE)
      ? fs.readFileSync(VERSION_FILE, 'utf8').trim()
      : 'unknown';
    await ensurePrecompressedWasm();
    console.log(
      `Ironsmith WebAssembly engine already installed (${installed}) at ${DEST_DIR}. Skipping download (pass --force to reinstall).`
    );
    return;
  }

  const url = `https://registry.npmjs.org/ironsmith-wasm/-/ironsmith-wasm-${encodeURIComponent(PINNED_VERSION)}.tgz`;
  console.log(`Downloading pinned ironsmith-wasm@${PINNED_VERSION} (~25 MB)...`);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'MyMTGCollection/1.0 (Battle Arena Setup)' },
  });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const tgzBuf = Buffer.from(await res.arrayBuffer());
  console.log(`Downloaded ${(tgzBuf.length / (1024 * 1024)).toFixed(1)} MB. Extracting...`);

  const tarBuf = zlib.gunzipSync(tgzBuf);
  if (fs.existsSync(DEST_DIR)) {
    fs.rmSync(DEST_DIR, { recursive: true, force: true });
  }
  const count = extractNpmTarball(tarBuf, DEST_DIR);
  if (!fs.existsSync(WASM_PATH)) {
    throw new Error(`Expected ${WASM_PATH} after extracting ${count} files, but it was not found.`);
  }
  fs.writeFileSync(VERSION_FILE, `${PINNED_VERSION}\n`, 'utf8');
  await ensurePrecompressedWasm();
  console.log(`Battle Arena WebAssembly engine ready (${count} files installed in ${DEST_DIR}).`);
}

main().catch((err) => {
  console.error('Arena setup failed:', err.message || err);
  process.exit(1);
});
