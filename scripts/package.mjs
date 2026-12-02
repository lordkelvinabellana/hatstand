import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { packager } from '@electron/packager';
import config from '../forge.config.cjs';
// Stale installers from earlier versions would otherwise be checksummed and uploaded.
await fs.rm('out/make', { recursive: true, force: true });
const paths = await packager({
  ...config.packagerConfig,
  dir: '.',
  out: 'out',
  platform: process.platform,
  arch: process.env.HATSTAND_ARCH ?? (process.platform === 'win32' ? 'x64' : process.arch),
  overwrite: true,
  prune: false,
});
// Unsigned Mac builds keep Electron's own ad-hoc signature, named "Electron"; macOS then refuses the app's notifications.
if (process.platform === 'darwin' && !config.packagerConfig.osxSign)
  for (const dir of paths)
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', `${dir}/Hatstand.app`]);
console.log(paths.join('\n'));
