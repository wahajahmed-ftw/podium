// Builds build/icon.icns (the packaged Mac app icon), build/icon.ico (Windows' app and Setup.exe icon) and build/icon.png
// (the dev dock icon) from the Cue mark, assets/logo.svg. Renders each size in an offscreen Electron
// window, then runs macOS iconutil, so it runs on a Mac; the outputs are committed.
// Run: env -u ELECTRON_RUN_AS_NODE npx electron scripts/make-icon.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { app, BrowserWindow } from 'electron';
import { pngsToIco } from './ico.mjs';

const ART = readFileSync('assets/logo.svg', 'utf8');
const SMALL = readFileSync('assets/logo-small.svg', 'utf8'); // bigger dot and steps that survive 16 and 32 px
const ICONSET = 'out/icon.iconset';
// iconutil's names: icon_<size>x<size>[@2x].png
const ICO_48 = 'out/icon-48.png'; // the one Windows size the iconset lacks
const FILES = [16, 32, 128, 256, 512].flatMap((size) => [
  [`${ICONSET}/icon_${size}x${size}.png`, size],
  [`${ICONSET}/icon_${size}x${size}@2x.png`, size * 2],
]).concat([[ICO_48, 48]]);
const ICO_FILES = [[16, `${ICONSET}/icon_16x16.png`], [32, `${ICONSET}/icon_32x32.png`], [48, ICO_48], [256, `${ICONSET}/icon_256x256.png`]];

app.dock?.hide();
// Not a top-level await: Electron holds 'ready' until an ESM entry module finishes loading.
app.whenReady().then(async () => {
  rmSync(ICONSET, { recursive: true, force: true });
  mkdirSync(ICONSET, { recursive: true });
  mkdirSync('build', { recursive: true });
  const win = new BrowserWindow({ show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  for (const [file, px] of FILES) {
    win.setContentSize(px, px);
    const svg = (px <= 32 ? SMALL : ART).replace('<svg ', `<svg width="${px}" height="${px}" `);
    const html = `<style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block}</style>${svg}`;
    await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
    const image = await win.webContents.capturePage();
    const { width, height } = image.getSize();
    if (width !== px || height !== px) throw new Error(`${file}: rendered ${width}x${height}, expected ${px}x${px}`);
    writeFileSync(file, image.toPNG());
  }
  execFileSync('iconutil', ['-c', 'icns', ICONSET, '-o', 'build/icon.icns']);
  writeFileSync('build/icon.ico', pngsToIco(ICO_FILES.map(([size, file]) => ({ size, png: readFileSync(file) }))));
  copyFileSync(`${ICONSET}/icon_512x512.png`, 'build/icon.png');
  console.log('Wrote build/icon.icns, build/icon.ico and build/icon.png');
  app.quit();
})
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
