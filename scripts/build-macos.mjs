import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

if (process.platform === 'darwin') {
  const arch = process.env.HATSTAND_ARCH ?? process.arch;
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Build arm64 or x64 separately.');
  await fs.mkdir('resources/bin', { recursive: true });
  execFileSync(
    'xcrun',
    [
      'swiftc',
      '-O',
      '-target',
      `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos13.0`,
      'native/macos.swift',
      '-o',
      'resources/bin/hatstand-macos',
    ],
    { stdio: 'inherit' },
  );
  // Hatstand Alerts: a windowless app that posts notifications, so a click never shows a Hatstand window.
  const alerts = 'resources/bin/Hatstand Alerts.app/Contents';
  await fs.mkdir(`${alerts}/MacOS`, { recursive: true });
  await fs.mkdir(`${alerts}/Resources`, { recursive: true });
  execFileSync(
    'xcrun',
    [
      'swiftc',
      '-O',
      '-target',
      `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos13.0`,
      'native/alerts.swift',
      '-o',
      `${alerts}/MacOS/HatstandAlerts`,
    ],
    { stdio: 'inherit' },
  );
  await fs.copyFile('resources/hatstand.icns', `${alerts}/Resources/hatstand.icns`);
  await fs.writeFile(
    `${alerts}/Info.plist`,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>io.github.lordkelvinabellana.hatstand.alerts</string>
  <key>CFBundleName</key><string>Hatstand Alerts</string>
  <key>CFBundleDisplayName</key><string>Hatstand Alerts</string>
  <key>CFBundleExecutable</key><string>HatstandAlerts</string>
  <key>CFBundleIconFile</key><string>hatstand.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`,
  );
  // Signed as itself, so macOS lets it post notifications; signed releases re-sign it with the real identity.
  execFileSync('codesign', ['--force', '--sign', '-', 'resources/bin/Hatstand Alerts.app']);
}
