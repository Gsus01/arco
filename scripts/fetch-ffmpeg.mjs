#!/usr/bin/env node
/**
 * Downloads the verified static FFmpeg binary for the target Tauri desktop triple
 * into `src-tauri/binaries/ffmpeg-<triple>[.exe]` (git-ignored).
 *
 * Usage:
 *   node scripts/fetch-ffmpeg.mjs
 *   node scripts/fetch-ffmpeg.mjs --target x86_64-pc-windows-msvc
 *   node scripts/fetch-ffmpeg.mjs --force
 */

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN_DIR = join(ROOT, "src-tauri", "binaries");

const FFMPEG_STATIC_RELEASE = "b6.1.1";
const BTBN_BASE = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest";

const SOURCES = {
  "x86_64-pc-windows-msvc": {
    kind: "gzip",
    ext: ".exe",
    url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_RELEASE}/ffmpeg-win32-x64.gz`,
    license: "GPL-3.0 (eugeneware/ffmpeg-static b6.1.1)",
  },
  "aarch64-pc-windows-msvc": {
    kind: "btbn-zip",
    ext: ".exe",
    asset: "ffmpeg-n8.1-latest-winarm64-gpl-8.1.zip",
    url: `${BTBN_BASE}/ffmpeg-n8.1-latest-winarm64-gpl-8.1.zip`,
    checksumsUrl: `${BTBN_BASE}/checksums.sha256`,
    entrySuffix: "/bin/ffmpeg.exe",
    license: "GPL-3.0 (BtbN/FFmpeg-Builds n8.1 winarm64)",
  },
  "aarch64-apple-darwin": {
    kind: "gzip",
    ext: "",
    url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_RELEASE}/ffmpeg-darwin-arm64.gz`,
    license: "GPL-3.0 (eugeneware/ffmpeg-static b6.1.1)",
  },
  "x86_64-unknown-linux-gnu": {
    kind: "gzip",
    ext: "",
    url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_RELEASE}/ffmpeg-linux-x64.gz`,
    license: "GPL-3.0 (eugeneware/ffmpeg-static b6.1.1)",
  },
};

function detectHostTriple() {
  const { platform, arch } = process;
  if (platform === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  if (platform === "win32" && arch === "arm64") return "aarch64-pc-windows-msvc";
  if (platform === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  if (platform === "linux" && arch === "x64") return "x86_64-unknown-linux-gnu";
  throw new Error(`Unsupported host platform/arch: ${platform}/${arch}`);
}

function parseArgs(argv) {
  let target = null;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--force") {
      force = true;
    } else if (arg === "--target" && argv[i + 1]) {
      target = argv[++i];
    } else if (arg.startsWith("--target=")) {
      target = arg.slice("--target=".length);
    }
  }
  return { target: target || detectHostTriple(), force };
}

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "arco-fetch-ffmpeg/1.0" },
    redirect: "follow",
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** Extracts a single entry matching `entrySuffix` from a standard ZIP buffer without external tools. */
function extractZipEntry(zipBuf, entrySuffix) {
  // Locate End of Central Directory signature (0x06054b50) near end of file.
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: EOCD header not found");
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory entry");
    }
    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localOffset = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (!name.endsWith(entrySuffix)) continue;

    if (zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid local file header for ${name}`);
    }
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compressed = zipBuf.subarray(dataStart, dataStart + compSize);

    if (method === 0) return compressed;
    if (method === 8) return inflateRawSync(compressed);
    throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
  }
  throw new Error(`Entry ending with "${entrySuffix}" not found in ZIP archive`);
}

async function main() {
  const { target, force } = parseArgs(process.argv.slice(2));
  const spec = SOURCES[target];
  if (!spec) {
    throw new Error(
      `Unsupported target triple "${target}". Supported: ${Object.keys(SOURCES).join(", ")}`
    );
  }

  mkdirSync(BIN_DIR, { recursive: true });
  const destPath = join(BIN_DIR, `ffmpeg-${target}${spec.ext}`);

  if (!force && existsSync(destPath) && statSync(destPath).size > 1_000_000) {
    console.log(`[fetch-ffmpeg] Already present: ${destPath}`);
    return;
  }

  console.log(`[fetch-ffmpeg] Fetching FFmpeg for ${target} (${spec.license})...`);
  const payload = await fetchBuffer(spec.url);

  let binary;
  if (spec.kind === "gzip") {
    binary = gunzipSync(payload);
  } else if (spec.kind === "btbn-zip") {
    const checksumsText = (await fetchBuffer(spec.checksumsUrl)).toString("utf8");
    const expectedLine = checksumsText
      .split(/\r?\n/)
      .find((line) => line.trim().endsWith(` ${spec.asset}`));
    if (!expectedLine) {
      throw new Error(`Checksum for ${spec.asset} not found in ${spec.checksumsUrl}`);
    }
    const expectedHash = expectedLine.trim().split(/\s+/)[0].toLowerCase();
    const actualHash = sha256Hex(payload);
    if (actualHash !== expectedHash) {
      throw new Error(
        `SHA-256 mismatch for ${spec.asset}: expected ${expectedHash}, got ${actualHash}`
      );
    }
    console.log(`[fetch-ffmpeg] SHA-256 verified (${actualHash.slice(0, 16)}...)`);
    binary = extractZipEntry(payload, spec.entrySuffix);
  } else {
    throw new Error(`Unknown source kind: ${spec.kind}`);
  }

  if (binary.length < 1_000_000) {
    throw new Error(`Downloaded binary unexpectedly small (${binary.length} bytes)`);
  }

  writeFileSync(destPath, binary);
  if (spec.ext === "") {
    chmodSync(destPath, 0o755);
  }
  console.log(
    `[fetch-ffmpeg] Saved ${destPath} (${(binary.length / (1024 * 1024)).toFixed(1)} MiB)`
  );
}

main().catch((err) => {
  console.error(`[fetch-ffmpeg] Failed: ${err.message}`);
  process.exit(1);
});
