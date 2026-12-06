'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const DEFAULT_DID = '674474294043561';
const DEFAULT_IID = '674474294047657';

function findJavaBin() {
  const jreBase = path.join(os.tmpdir(), 'hongguo-jre');
  const candidates = [
    process.env.JAVA_BIN,
    'E:\\Recover_we\\recovery_hong\\newcode\\jre\\bin\\java.exe',
    'E:\\tools\\android-re\\jdk17\\bin\\java.exe',
    path.join(__dirname, '..', 'jre', 'bin', 'java.exe')
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (_) {}
  }
  try {
    if (fs.existsSync(jreBase)) {
      for (const d of fs.readdirSync(jreBase)) {
        const j = path.join(jreBase, d, 'bin', 'java.exe');
        if (fs.existsSync(j)) return j;
      }
    }
  } catch (_) {}
  return 'java';
}

function copyIfDifferent(src, dst) {
  if (!fs.existsSync(src)) return false;
  const srcStat = fs.statSync(src);
  if (fs.existsSync(dst)) {
    const dstStat = fs.statSync(dst);
    if (dstStat.size === srcStat.size) return true;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return true;
}

function ensureAsciiRuntimeDir() {
  const runtimeDir = path.join(os.tmpdir(), 'hongguo-sign725');
  const localDir = path.join(__dirname, 'sign725');
  const fallbackAppDir = 'E:\\Recover_we\\recovery_hong\\newcode\\app';

  fs.mkdirSync(path.join(runtimeDir, 'capture', 'so'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'capture', 'ms_cert'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'capture', 'msstate'), { recursive: true });

  const jarSrc = fs.existsSync(path.join(localDir, 'unidbg-sign.jar'))
    ? path.join(localDir, 'unidbg-sign.jar')
    : path.join(fallbackAppDir, 'sign', 'unidbg-sign.jar');
  copyIfDifferent(jarSrc, path.join(runtimeDir, 'unidbg-sign.jar'));

  const files = [
    ['so', 'libmetasec_ml.so'],
    ['so', 'libc++_shared.so'],
    ['ms_cert', 'ms_16777218.bin']
  ];

  for (const [sub, name] of files) {
    const localFile = path.join(localDir, 'capture', sub, name);
    const fbFile = path.join(fallbackAppDir, 'capture', sub, name);
    const src = fs.existsSync(localFile) ? localFile : fbFile;
    copyIfDifferent(src, path.join(runtimeDir, 'capture', sub, name));
  }

  return runtimeDir;
}

function updateRefState() {
  if (!daemonProc) return;
  const active = !daemonIsReady || pendingQueue.length > 0;
  try {
    if (active) {
      if (typeof daemonProc.ref === 'function') daemonProc.ref();
      if (daemonProc.stdout && typeof daemonProc.stdout.ref === 'function') daemonProc.stdout.ref();
    } else {
      if (typeof daemonProc.unref === 'function') daemonProc.unref();
      if (daemonProc.stdin && typeof daemonProc.stdin.unref === 'function') daemonProc.stdin.unref();
      if (daemonProc.stdout && typeof daemonProc.stdout.unref === 'function') daemonProc.stdout.unref();
      if (daemonProc.stderr && typeof daemonProc.stderr.unref === 'function') daemonProc.stderr.unref();
    }
  } catch (_) {}
}

let daemonProc = null;
let daemonIsReady = false;
let daemonReadyPromise = null;
let pendingQueue = [];

function resetDaemon(err) {
  const q = pendingQueue;
  pendingQueue = [];
  daemonProc = null;
  daemonIsReady = false;
  daemonReadyPromise = null;
  for (const item of q) {
    item.reject(err || new Error('Unidbg signer process exited unexpectedly'));
  }
}

function startDaemon() {
  if (daemonReadyPromise) return daemonReadyPromise;

  daemonReadyPromise = new Promise((resolve, reject) => {
    let runtimeDir;
    try {
      runtimeDir = ensureAsciiRuntimeDir();
    } catch (err) {
      daemonReadyPromise = null;
      return reject(err);
    }

    const javaBin = findJavaBin();
    const jarPath = path.join(runtimeDir, 'unidbg-sign.jar');
    const captureDir = path.join(runtimeDir, 'capture');

    const proc = spawn(
      javaBin,
      [
        '-cp',
        jarPath,
        `-Dsign.basedir=${captureDir}`,
        `-Dsign.did=${DEFAULT_DID}`,
        `-Dsign.iid=${DEFAULT_IID}`,
        'com.hongguo.sign.TestSign725',
        '--stdin'
      ],
      {
        cwd: runtimeDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      }
    );

    daemonProc = proc;
    daemonIsReady = false;
    updateRefState();
    let stderrBuf = '';

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) return;
      if (!daemonIsReady) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && parsed.ready) {
            daemonIsReady = true;
            updateRefState();
            resolve(proc);
            return;
          }
        } catch (_) {}
      }
      const next = pendingQueue.shift();
      updateRefState();
      if (!next) return;
      try {
        const parsed = JSON.parse(trimmed);
        next.resolve(parsed);
      } catch (err) {
        next.reject(new Error(`Invalid JSON from Unidbg signer: ${trimmed.slice(0, 200)}`));
      }
    });

    proc.on('error', (err) => {
      if (!daemonIsReady) {
        daemonReadyPromise = null;
        daemonProc = null;
        reject(err);
      } else {
        resetDaemon(err);
      }
    });

    proc.on('close', (code) => {
      const err = new Error(`Unidbg signer exited with code ${code}: ${stderrBuf.trim().slice(-300)}`);
      if (!daemonIsReady) {
        daemonReadyPromise = null;
        daemonProc = null;
        reject(err);
      } else {
        resetDaemon(err);
      }
    });
  });

  return daemonReadyPromise;
}

async function signWithUnidbg(url, headerPairs) {
  const proc = await startDaemon();
  return new Promise((resolve, reject) => {
    const parts = [String(url)];
    if (Array.isArray(headerPairs)) {
      for (const [k, v] of headerPairs) {
        if (k && v !== undefined && v !== null) {
          parts.push(String(k).replace(/[\t\r\n]/g, ' '), String(v).replace(/[\t\r\n]/g, ' '));
        }
      }
    } else if (headerPairs && typeof headerPairs === 'object') {
      for (const [k, v] of Object.entries(headerPairs)) {
        if (k && v !== undefined && v !== null) {
          parts.push(String(k).replace(/[\t\r\n]/g, ' '), String(v).replace(/[\t\r\n]/g, ' '));
        }
      }
    }
    pendingQueue.push({ resolve, reject });
    updateRefState();
    try {
      proc.stdin.write(parts.join('\t') + '\n', 'utf8');
    } catch (err) {
      pendingQueue.pop();
      updateRefState();
      reject(err);
    }
  });
}

function closeDaemon() {
  if (daemonProc) {
    try {
      daemonProc.kill();
    } catch (_) {}
    resetDaemon(new Error('Signer closed'));
  }
}

process.on('exit', closeDaemon);

module.exports = {
  DEFAULT_DID,
  DEFAULT_IID,
  signWithUnidbg,
  closeDaemon
};
