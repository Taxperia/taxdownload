// TaxDownload Native Messaging Host — SAF NODE script'i.
// Electron main process'i Windows'ta stdout'a başlangıçta bir CRLF basıyor
// ve process.stdin'i bozuk; bu yüzden tarayıcı protokolünü electron GUI
// modu ASLA konuşmamalı. Bu script ELECTRON_RUN_AS_NODE=1 ile (launcher.cmd
// üzerinden) saf Node olarak çalışır: stdin/stdout tertemizdir.
//
// Protokol: tarayıcı → [4-byte LE uzunluk][JSON]; host → aynı biçim.
// Mesajlar named pipe üzerinden çalışan GUI uygulamasına iletilir.
'use strict';

const net = require('net');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

const PIPE_PATH = '\\\\.\\pipe\\taxdownload';
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const APP_START_TIMEOUT_MS = 25000;
// launcher.cmd tarafından ayarlanır — GUI'yi başlatmak için gerekiyor
const APP_DIR = process.env.TAXDOWN_APP_DIR || '';

const DEBUG = process.env.TAXDOWN_DEBUG === '1';
const log = (...a) => { if (DEBUG) console.error('[nmh-host]', ...a); };

// Firefox, yanıt alındığında native host'un Windows Job Object'ini kapatır.
// Electron penceresinin ve indirmesinin açık kalması için CreateProcess kullan.
const WINDOWS_START_APP = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class TaxDownloadLauncher {
    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short ShowWindow, ReservedSize;
        public IntPtr ReservedBytes, Stdin, Stdout, Stderr;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string application, StringBuilder commandLine,
        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags,
        IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    public static void Launch(string executable, string appPath) {
        const uint CreateBreakawayFromJob = 0x01000000;
        var startup = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)) };
        var command = new StringBuilder().Append((char)34).Append(executable).Append((char)34);
        if (!string.IsNullOrEmpty(appPath)) command.Append(' ').Append((char)34).Append(appPath).Append((char)34);
        ProcessInfo process;
        if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false, CreateBreakawayFromJob,
                           IntPtr.Zero, null, ref startup, out process)) {
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        CloseHandle(process.Thread);
        CloseHandle(process.Process);
    }
}
'@
[TaxDownloadLauncher]::Launch($env:TAXDOWN_GUI_EXE, $env:TAXDOWN_APP_DIR)
`;

// Pipe adayları: uygulamanın yazdığı benzersiz ad (PID'li) + sabit ad.
// userData klasörü dev'de 'taxdownload', paketlide 'TaxDownload' olabilir —
// ikisi de denenir.
function candidatePaths() {
  const paths = [];
  const appdata = process.env.APPDATA || '';
  for (const name of ['taxdownload', 'TaxDownload']) {
    try {
      const unique = fs.readFileSync(path.join(appdata, name, 'pipe-name.txt'), 'utf8').trim();
      if (unique && unique.startsWith('\\\\.\\pipe\\')) paths.push(unique);
    } catch { /* yok */ }
  }
  paths.push(PIPE_PATH);
  return paths;
}

/** GUI uygulamasını başlat (execPath = electron.exe; run-as-node bayrağı YOK) */
async function spawnApp(browser) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.platform === 'win32' && browser === 'firefox') {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    await new Promise((resolve, reject) => {
      execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_START_APP], {
        env: { ...env, TAXDOWN_GUI_EXE: process.execPath },
        timeout: 10000,
        windowsHide: true,
      }, (err) => err ? reject(err) : resolve());
    });
    return;
  }
  const child = spawn(process.execPath, APP_DIR ? [APP_DIR] : [], { detached: true, stdio: 'ignore', env });
  child.on('error', (err) => log('uygulama başlatılamadı:', err.message));
  child.unref();
}

function pipeRequestOnPath(pipePath, msg, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipePath);
    let buf = '';
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* yoksay */ }
      fn(val);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => socket.write(JSON.stringify(msg) + '\n'));
    socket.on('data', (d) => {
      buf += d.toString('utf8');
      const i = buf.indexOf('\n');
      if (i >= 0) {
        try { finish(resolve, JSON.parse(buf.slice(0, i))); }
        catch (err) { finish(reject, err); }
      }
    });
    socket.on('error', (err) => finish(reject, err));
    socket.on('timeout', () => finish(reject, new Error('pipe zaman aşımı')));
    socket.on('close', () => { if (!settled) finish(reject, new Error('pipe bağlantısı kapandı')); });
  });
}

async function pipeRequestOnce(msg, timeoutMs = 10000) {
  let lastErr = null;
  for (const p of candidatePaths()) {
    try {
      return await pipeRequestOnPath(p, msg, timeoutMs);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('pipe bağlanamadı');
}

async function sendToApp(msg) {
  try {
    return await pipeRequestOnce(msg);
  } catch (err) {
    await spawnApp(msg.browser);
    const deadline = Date.now() + APP_START_TIMEOUT_MS;
    let lastErr = err;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        return await pipeRequestOnce(msg);
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }
}

function writeBrowserMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const frame = Buffer.alloc(4 + payload.length);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);
  process.stdout.write(frame); // Node aynı akışta yazma sırasını korur
}

let stdinEnded = false;
let inFlight = 0;

const maybeExit = () => {
  if (stdinEnded && inFlight === 0) {
    // tarayıcı bağlantısı kapandı — yanıtlar yazıldı; stdout'u boşalt ve çık
    process.exitCode = 0;
    setTimeout(() => process.exit(0), 100);
  }
};

async function handleMessage(msg) {
  inFlight++;
  try {
    if (!msg || typeof msg !== 'object') {
      writeBrowserMessage({ ok: false, error: 'geçersiz mesaj' });
      return;
    }
    if (msg.type === 'ping') {
      try {
        writeBrowserMessage(await pipeRequestOnce(msg, 4000));
      } catch {
        writeBrowserMessage({ ok: true, running: false, type: 'ping' });
      }
      return;
    }
    if (msg.type === 'add-download') {
      try {
        log('add-download iletiliyor:', msg.url);
        const resp = await sendToApp({ type: 'add-download', ...msg });
        log('yanıt:', JSON.stringify(resp));
        writeBrowserMessage(resp);
      } catch (err) {
        writeBrowserMessage({ ok: false, error: err.message || String(err) });
      }
      return;
    }
    writeBrowserMessage({ ok: false, error: 'bilinmeyen mesaj türü' });
  } finally {
    inFlight--;
    maybeExit();
  }
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (len > MAX_MESSAGE_BYTES) { process.exit(1); }
    if (buf.length < 4 + len) break;
    const body = buf.subarray(4, 4 + len);
    buf = buf.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(body.toString('utf8')); } catch { continue; }
    handleMessage(msg);
  }
});
process.stdin.on('end', () => { stdinEnded = true; maybeExit(); });
process.stdin.on('error', () => { stdinEnded = true; maybeExit(); });
process.stdin.resume();
