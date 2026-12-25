import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fetchUv } from './scripts/fetch-uv.mjs';

// The self-signed code-signing certificate you can create in Keychain Access (docs/signing.md). A stable signature keeps
// macOS's mic and camera grants across rebuilds; without it the build is signed ad-hoc and macOS asks again each time.
const IDENTITY = 'Speaking Coach Dev';
const hasIdentity =
  process.platform === 'darwin' && execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }).includes(`"${IDENTITY}"`);
// The sidecar ships as source only (no .venv, models, tests or caches); the app installs its environment into userData.
const SIDECAR_STAGE = 'out/sidecar';
// The pinned uv for the target platform, so users install nothing by hand (Contents/Resources/bin).
const UV_STAGE = 'out/bin';

const config: ForgeConfig = {
  packagerConfig: {
    asar: { unpack: '**/*.node' }, // native addons can't be loaded from inside an asar
    // The Vite plugin would ship .vite/ only. better-sqlite3 is external to the main bundle, so it ships beside it.
    ignore: (file) => !(!file || file.startsWith('/.vite') || file === '/node_modules' || file.startsWith('/node_modules/better-sqlite3')),
    icon: 'build/icon', // build/icon.icns on a Mac, build/icon.ico on Windows, from scripts/make-icon.mjs
    // Kept from the Speaking Coach days: macOS ties the mic and camera grants to this id.
    appBundleId: 'com.wahaj.speakingcoach',
    appCategoryType: 'public.app-category.education',
    extraResource: [SIDECAR_STAGE, UV_STAGE], // Contents/Resources/sidecar and Contents/Resources/bin
    // Hardened runtime off (it only matters for notarization, which a self-signed certificate can't get), so no camera or
    // audio-input entitlements are needed. No secure timestamp: that calls Apple's server and means nothing for a self-signed cert.
    osxSign: hasIdentity ? { identity: IDENTITY, optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }) } : undefined,
    extendInfo: {
      NSMicrophoneUsageDescription: 'Records your speech so it can be transcribed on this Mac.',
      NSCameraUsageDescription: 'Watches your face while you speak to give eye-contact feedback (only when you turn the camera on).',
    },
  },
  hooks: {
    prePackage: async (_config, platform, arch) => {
      rmSync(SIDECAR_STAGE, { recursive: true, force: true });
      rmSync(UV_STAGE, { recursive: true, force: true });
      const uv = await fetchUv(`${platform}-${arch}`);
      cpSync(uv, path.join(UV_STAGE, path.basename(uv)));
      for (const item of ['pyproject.toml', 'uv.lock', 'src'])
        cpSync(path.join('sidecar', item), path.join(SIDECAR_STAGE, item), { recursive: true, filter: (src) => !src.includes('__pycache__') });
    },
    // osxSign signs after the fuses are flipped. Without the identity, ad-hoc re-sign so the seal is valid (an invalid seal
    // won't launch on Apple Silicon).
    postPackage: async (_config, { platform, outputPaths }) => {
      if (platform !== 'darwin') return;
      for (const dir of outputPaths) {
        const app = path.join(dir, 'Podium.app');
        if (hasIdentity) console.log(`Signed with "${IDENTITY}".`);
        else {
          console.warn(`No "${IDENTITY}" code-signing identity in the keychain: signing ad-hoc. macOS will ask for the mic and camera again after this rebuild. See docs/signing.md.`);
          execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
        }
        execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
      }
    },
  },
  rebuildConfig: {},
  makers: [
    new MakerDMG({}, ['darwin']),
    // Squirrel installs per user into %LOCALAPPDATA%\podium (no admin); main.ts makes the Start menu and desktop shortcuts.
    // Unsigned ($0), so Windows SmartScreen warns once: More info → Run anyway.
    new MakerSquirrel({ name: 'podium', setupExe: 'Podium-Setup.exe', setupIcon: 'build/icon.ico', noMsi: true }, ['win32']),
  ],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main/main.ts', config: 'vite.main.config.mts', target: 'main' },
        { entry: 'src/preload/preload.ts', config: 'vite.preload.config.mts', target: 'preload' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.mts' }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
