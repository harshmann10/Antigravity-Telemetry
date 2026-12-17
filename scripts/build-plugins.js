'use strict';

const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const distRoot = path.join(repoRoot, 'dist', 'plugins');

function copyRel(relPath, destRoot) {
  const src = path.join(repoRoot, relPath);
  const dst = path.join(destRoot, relPath);
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function buildPlugins() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const basePlugin = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugin.json'), 'utf8'));

  // 1. Antigravity 2.0 App-Only Plugin (no hooks.json, no bin/cli.js)
  const appDir = path.join(distRoot, 'antigravity-telemetry-app');
  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'plugin.json'), JSON.stringify({
    ...basePlugin,
    name: 'antigravity-telemetry-app',
    version: pkg.version,
    description: `${basePlugin.description} (Antigravity 2.0 Sidecar UI only)`
  }, null, 2) + '\n', 'utf8');
  for (const f of [
    'package.json',
    'media/icon.png',
    'telemetryReader.js',
    'lsClient.js',
    'updateChecker.js',
    'dashboardHtml.js',
    'ui/markup.js',
    'ui/client.js',
    'media/dashboard.css',
    'sidecars/antigravity-telemetry/sidecar.json',
    'sidecars/antigravity-telemetry/package.json',
    'sidecars/antigravity-telemetry/main.mjs'
  ]) {
    copyRel(f, appDir);
  }

  // 2. Antigravity CLI-Only Plugin (no sidecars/, no dashboardHtml.js)
  const cliDir = path.join(distRoot, 'antigravity-telemetry-cli');
  fs.rmSync(cliDir, { recursive: true, force: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.writeFileSync(path.join(cliDir, 'plugin.json'), JSON.stringify({
    ...basePlugin,
    name: 'antigravity-telemetry-cli',
    version: pkg.version,
    description: `${basePlugin.description} (Antigravity CLI statusline & monitor only)`
  }, null, 2) + '\n', 'utf8');
  for (const f of [
    'package.json',
    'media/icon.png',
    'hooks.json',
    'bin/cli.js',
    'telemetryReader.js',
    'lsClient.js',
    'updateChecker.js'
  ]) {
    copyRel(f, cliDir);
  }

  return { appDir, cliDir };
}

if (require.main === module) {
  const { appDir, cliDir } = buildPlugins();
  console.log('Built single-surface plugins:');
  console.log('  App 2.0:', appDir);
  console.log('  CLI:    ', cliDir);
}

module.exports = { buildPlugins };
