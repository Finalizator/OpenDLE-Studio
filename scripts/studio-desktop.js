import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import { screen } from 'electron';
import { fileURLToPath } from 'node:url';
import { startStudioDesktop } from '../server/studio-window.js';

if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-unsafe-webgpu');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  const features = new Set(app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean));
  features.add('Vulkan');
  app.commandLine.appendSwitch('enable-features', [...features].join(','));
}

async function main() {
  const entryIndex = process.argv.indexOf(fileURLToPath(import.meta.url));
  if (entryIndex < 1) throw new Error('Studio desktop entry point is missing from its launch arguments.');
  await startStudioDesktop({ app, BrowserWindow, Menu, dialog, shell, screen: typeof screen === 'undefined' ? null : screen },
    process.argv.slice(entryIndex + 1));
}

// Electron emits ready only after this entry module finishes evaluating.
main().catch(error => {
  console.error(`OpenDLE Studio could not start: ${error.message}`);
  dialog.showErrorBox('OpenDLE: Studio could not start', error.message);
  app.exit(1);
});
