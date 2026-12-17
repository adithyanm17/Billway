'use strict';
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// The script is passed as text because PowerShell cannot open files inside the packaged app.
function windowsVerify({ checkOnly = false } = {}) {
  const script = fs.readFileSync(path.join(__dirname, 'windows-verify.ps1'), 'utf8');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env = { ...process.env, ...(checkOnly ? { EDAC_VERIFY_CHECK_ONLY: '1' } : {}) };
  return new Promise((resolve) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { env, windowsHide: true, timeout: 120000 },
      (error, stdout) => resolve(error ? 'Unavailable' : stdout.trim().split(/\r?\n/).pop()));
  });
}

module.exports = { windowsVerify };
