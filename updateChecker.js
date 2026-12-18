'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const { execFile } = require('child_process');

const REPO_SLUG = 'harshmann10/Antigravity-Telemetry';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REDIRECTS = 5;

function parseSemver(ver) {
  const cleaned = String(ver || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('+')[0];
  const parts = cleaned.split('.').map((n) => parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0
  ];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function getPluginName(pluginRoot) {
  if (!pluginRoot) return '';
  try {
    const manifestPath = path.join(pluginRoot, 'plugin.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest && manifest.name) return String(manifest.name);
    }
  } catch (_) {}
  const base = path.basename(pluginRoot);
  return base || '';
}

function detectInstallSource(pluginRoot) {
  if (!pluginRoot) return 'plugin-zip';
  const normalized = path.resolve(pluginRoot).split(path.sep);
  if (normalized.includes('node_modules')) return 'npm';
  try {
    if (fs.existsSync(path.join(pluginRoot, '.git'))) return 'git';
  } catch (_) {}
  return 'plugin-zip';
}

function getUpdateHint(installSource, pluginName) {
  if (installSource === 'npm') return 'npm install -g antigravity-telemetry@latest';
  if (installSource === 'git') return 'git pull --ff-only';
  if (pluginName === 'antigravity-telemetry-app') {
    return `Download latest antigravity-telemetry-app ZIP from https://github.com/${REPO_SLUG}/releases/latest`;
  }
  if (pluginName === 'antigravity-telemetry' || (pluginName && pluginName !== 'antigravity-telemetry-cli')) {
    return `agy plugin install https://github.com/${REPO_SLUG}`;
  }
  return 'agyt update';
}

function readUpdateCache(cachePath) {
  if (!cachePath) return null;
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    return data;
  } catch (_) {
    return null;
  }
}

function writeUpdateCache(cachePath, data) {
  if (!cachePath || !data || typeof data !== 'object') return false;
  try {
    const dir = path.dirname(cachePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, cachePath);
    return true;
  } catch (_) {
    return false;
  }
}

function isCacheFresh(cached, ttlMs = CACHE_TTL_MS) {
  if (!cached || !cached.checkedAt) return false;
  const age = Date.now() - Number(cached.checkedAt);
  return Number.isFinite(age) && age >= 0 && age < ttlMs;
}

function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m) {
      map.set(path.basename(m[2].trim()), m[1].toLowerCase());
    }
  }
  return map;
}

function verifyFileSha256(filePath, expectedHex) {
  return new Promise((resolve, reject) => {
    try {
      const expected = String(expectedHex || '').trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(expected)) {
        return resolve(false);
      }
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(hash.digest('hex').toLowerCase() === expected));
    } catch (err) {
      reject(err);
    }
  });
}

function httpsGetBuffer(urlStr, headers = {}, timeoutMs = 5000, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      return reject(err);
    }
    if (parsed.protocol !== 'https:') {
      return reject(new Error(`Refusing non-HTTPS URL: ${parsed.protocol}`));
    }
    const req = https.get(parsed, { headers, timeout: timeoutMs }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        const nextUrl = new URL(res.headers.location, parsed).toString();
        return httpsGetBuffer(nextUrl, headers, timeoutMs, redirectsLeft - 1).then(resolve, reject);
      }
      if (code < 200 || code >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${code}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);
  });
}

function extractReleaseAssets(assets) {
  const out = {
    sha256SumsUrl: '',
    cliZipUrl: '',
    cliZipName: '',
    appZipUrl: '',
    appZipName: ''
  };
  if (!Array.isArray(assets)) return out;
  for (const a of assets) {
    if (!a || !a.name || !a.browser_download_url) continue;
    const name = String(a.name);
    const url = String(a.browser_download_url);
    if (name === 'SHA256SUMS.txt') out.sha256SumsUrl = url;
    else if (/^antigravity-telemetry-cli-.*\.zip$/i.test(name)) {
      out.cliZipUrl = url;
      out.cliZipName = name;
    } else if (/^antigravity-telemetry-app-.*\.zip$/i.test(name)) {
      out.appZipUrl = url;
      out.appZipName = name;
    }
  }
  return out;
}

async function checkForUpdate({ currentVersion = '0.0.0', cachePath = '', pluginRoot = '', force = false, timeoutMs = 2500 } = {}) {
  const installSource = detectInstallSource(pluginRoot);
  const pluginName = getPluginName(pluginRoot);
  const baseResult = {
    ok: false,
    updateAvailable: false,
    currentVersion: String(currentVersion || '0.0.0'),
    latestVersion: String(currentVersion || '0.0.0'),
    releaseUrl: `https://github.com/${REPO_SLUG}/releases`,
    installSource,
    pluginName,
    updateHint: getUpdateHint(installSource, pluginName),
    assets: { sha256SumsUrl: '', cliZipUrl: '', cliZipName: '', appZipUrl: '', appZipName: '' },
    checkedAt: 0
  };

  if (!force && cachePath) {
    const cached = readUpdateCache(cachePath);
    if (cached && isCacheFresh(cached)) {
      const latestVersion = String(cached.latestVersion || baseResult.currentVersion);
      return {
        ...baseResult,
        ...cached,
        currentVersion: baseResult.currentVersion,
        installSource,
        pluginName,
        updateHint: getUpdateHint(installSource, pluginName),
        updateAvailable: compareSemver(latestVersion, baseResult.currentVersion) > 0,
        fromCache: true
      };
    }
  }

  try {
    const buf = await httpsGetBuffer(
      `https://api.github.com/repos/${REPO_SLUG}/releases/latest`,
      {
        'User-Agent': `antigravity-telemetry/${baseResult.currentVersion}`,
        'Accept': 'application/vnd.github+json'
      },
      timeoutMs
    );
    const json = JSON.parse(buf.toString('utf8'));
    const tag = String(json && json.tag_name ? json.tag_name : '').trim();
    const latestVersion = tag.replace(/^v/i, '') || baseResult.currentVersion;
    const assets = extractReleaseAssets(json && json.assets);
    const result = {
      ok: true,
      updateAvailable: compareSemver(latestVersion, baseResult.currentVersion) > 0,
      currentVersion: baseResult.currentVersion,
      latestVersion,
      releaseUrl: (json && json.html_url) ? String(json.html_url) : baseResult.releaseUrl,
      installSource,
      pluginName,
      updateHint: getUpdateHint(installSource, pluginName),
      assets,
      checkedAt: Date.now()
    };
    if (cachePath) writeUpdateCache(cachePath, result);
    return result;
  } catch (err) {
    return {
      ...baseResult,
      error: err && err.message ? err.message : String(err),
      checkedAt: Date.now()
    };
  }
}

function runExec(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function performCliUpdate({ pluginRoot, currentVersion, checkOnly = false, dryRun = false, cachePath = '' } = {}) {
  const root = pluginRoot ? path.resolve(pluginRoot) : path.resolve(__dirname);
  const check = await checkForUpdate({ currentVersion, cachePath, pluginRoot: root, force: true, timeoutMs: 8000 });
  if (!check.ok) {
    return { ...check, updated: false, message: `Update check failed: ${check.error || 'network error'}` };
  }
  if (!check.updateAvailable) {
    return { ...check, updated: false, message: `Already up to date (v${check.currentVersion}).` };
  }
  if (checkOnly) {
    return {
      ...check,
      updated: false,
      message: `Update available: v${check.currentVersion} → v${check.latestVersion} (${check.updateHint})`
    };
  }

  if (check.installSource === 'npm') {
    if (dryRun) {
      return { ...check, updated: false, message: `[dry-run] Would run: npm install -g antigravity-telemetry@latest` };
    }
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = await runExec(npmCmd, ['install', '-g', 'antigravity-telemetry@latest'], {
      timeout: 120000,
      shell: process.platform === 'win32'
    });
    if (!res.ok) {
      return {
        ...check,
        updated: false,
        error: res.stderr || (res.err && res.err.message) || 'npm install failed',
        message: `npm update failed. Run manually: npm install -g antigravity-telemetry@latest`
      };
    }
    return { ...check, updated: true, message: `Updated antigravity-telemetry to v${check.latestVersion} via npm.` };
  }

  if (check.installSource === 'git') {
    return {
      ...check,
      updated: false,
      message: `Git clone detected — update manually with: git pull --ff-only`
    };
  }

  // plugin-zip install: for dual-surface repo installs without .git/, delegate to `agy plugin install`
  if (check.pluginName !== 'antigravity-telemetry-app' && check.pluginName !== 'antigravity-telemetry-cli') {
    const repoUrl = `https://github.com/${REPO_SLUG}`;
    if (dryRun) {
      return { ...check, updated: false, message: `[dry-run] Would run: agy plugin install ${repoUrl}` };
    }
    const res = await runExec('agy', ['plugin', 'install', repoUrl], {
      timeout: 60000,
      shell: process.platform === 'win32'
    });
    if (res.ok) {
      return {
        ...check,
        updated: true,
        message: `Updated ${check.pluginName || 'antigravity-telemetry'} to v${check.latestVersion} via agy plugin install.`
      };
    }
    return {
      ...check,
      updated: false,
      error: res.stderr || (res.err && res.err.message) || 'agy plugin install failed',
      message: `Full-repo install detected (${check.pluginName || 'antigravity-telemetry'}) without .git/. Run manually: agy plugin install ${repoUrl}`
    };
  }
  const isApp = check.pluginName === 'antigravity-telemetry-app';
  const zipUrl = isApp ? check.assets.appZipUrl : check.assets.cliZipUrl;
  const zipName = isApp ? check.assets.appZipName : check.assets.cliZipName;
  const sumsUrl = check.assets.sha256SumsUrl;

  if (!zipUrl || !zipName) {
    return {
      ...check,
      updated: false,
      error: 'missing release asset',
      message: `Release v${check.latestVersion} is missing the expected plugin ZIP. Download manually: ${check.releaseUrl}`
    };
  }
  if (!sumsUrl) {
    return {
      ...check,
      updated: false,
      error: 'missing SHA256SUMS.txt',
      message: `Release v${check.latestVersion} is missing SHA256SUMS.txt; refusing unverified auto-update.`
    };
  }
  if (dryRun) {
    return { ...check, updated: false, message: `[dry-run] Would download & verify ${zipName} into ${root}` };
  }

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agyt-update-'));
  const zipPath = path.join(tmpBase, zipName);
  const stageDir = path.join(tmpBase, 'stage');
  const backupDir = path.join(tmpBase, 'backup');
  try {
    const headers = { 'User-Agent': `antigravity-telemetry/${check.currentVersion}` };
    const [sumsBuf, zipBuf] = await Promise.all([
      httpsGetBuffer(sumsUrl, headers, 15000),
      httpsGetBuffer(zipUrl, headers, 60000)
    ]);
    fs.writeFileSync(zipPath, zipBuf);

    const sumsMap = parseSha256Sums(sumsBuf.toString('utf8'));
    const expectedHash = sumsMap.get(path.basename(zipName));
    if (!expectedHash) {
      throw new Error(`Checksum entry missing for ${zipName} in SHA256SUMS.txt`);
    }
    const valid = await verifyFileSha256(zipPath, expectedHash);
    if (!valid) {
      throw new Error(`SHA-256 verification failed for ${zipName}`);
    }

    fs.mkdirSync(stageDir, { recursive: true });
    let extractRes;
    if (process.platform === 'win32') {
      const escZip = zipPath.replace(/'/g, "''");
      const escDst = stageDir.replace(/'/g, "''");
      extractRes = await runExec(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${escZip}' -DestinationPath '${escDst}' -Force`],
        { timeout: 60000 }
      );
    } else {
      extractRes = await runExec('unzip', ['-oq', zipPath, '-d', stageDir], { timeout: 60000 });
    }
    if (!extractRes.ok) {
      throw new Error(`Failed to extract ${zipName}: ${extractRes.stderr || (extractRes.err && extractRes.err.message)}`);
    }

    // Back up existing plugin files for rollback on copy failure
    copyDirRecursive(root, backupDir);
    try {
      copyDirRecursive(stageDir, root);
    } catch (copyErr) {
      try { copyDirRecursive(backupDir, root); } catch (_) {}
      throw copyErr;
    }

    return {
      ...check,
      updated: true,
      message: `Updated ${check.pluginName || 'plugin'} from v${check.currentVersion} to v${check.latestVersion} (SHA-256 verified).`
    };
  } catch (err) {
    return {
      ...check,
      updated: false,
      error: err && err.message ? err.message : String(err),
      message: `Auto-update failed: ${err && err.message ? err.message : String(err)}`
    };
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = {
  REPO_SLUG,
  CACHE_TTL_MS,
  compareSemver,
  detectInstallSource,
  getUpdateHint,
  readUpdateCache,
  writeUpdateCache,
  isCacheFresh,
  parseSha256Sums,
  verifyFileSha256,
  checkForUpdate,
  performCliUpdate
};
