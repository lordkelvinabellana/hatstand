import { BrowserWindow } from 'electron';
import { memoryText, type NotchArea, notchBounds } from '../core/notch.ts';

export interface NotchPet {
  id: string;
  label: string;
  image: string;
}

const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>
html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
body { font: 600 11px/1 -apple-system, sans-serif; color: #fff; user-select: none; cursor: default; }
main { box-sizing: border-box; height: 100%; display: flex; justify-content: space-between; align-items: center; background: #000; border-radius: 0 0 10px 10px; }
nav { display: flex; padding-left: 6px; }
a { width: 30px; height: 30px; display: grid; place-items: center; }
img { zoom: 0.5; image-rendering: pixelated; }
output { width: 104px; text-align: center; white-space: nowrap; font-variant-numeric: tabular-nums; }
</style></head><body><main><nav></nav><output aria-label="Memory used"></output></main></body></html>`;

/** The pets and the memory in use, on either side of the camera housing (macOS). */
export class Notch {
  private window: BrowserWindow;
  private ready: Promise<unknown>;
  private timer: NodeJS.Timeout;
  private shown = '';
  private pets = 0;
  private memory = '';

  constructor(
    private area: NotchArea,
    click: (id: string) => void,
    menu: (id: string) => void,
  ) {
    this.window = new BrowserWindow({
      ...notchBounds(area, 0),
      type: 'panel',
      // Window managers (AeroSpace) adopt anything titled, then hide it with a workspace; an untitled pop-up is left alone.
      title: '',
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      hasShadow: false,
      roundedCorners: false,
      enableLargerThanScreen: true,
      skipTaskbar: true,
      acceptFirstMouse: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.window.setAlwaysOnTop(true, 'screen-saver');
    // Full-screen apps keep their whole screen.
    this.window.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
    const contents = this.window.webContents;
    this.window.on('page-title-updated', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const pet = (url: string) => /^hatstand-notch:\/\/([0-9a-f-]{36})\/?$/.exec(url)?.[1];
    // Only a click opens the panel, never hover.
    contents.on('will-navigate', (event, url) => {
      event.preventDefault();
      const id = pet(url);
      if (id) click(id);
    });
    contents.on('context-menu', (_event, params) => {
      const id = pet(params.linkURL);
      if (id) menu(id);
    });
    this.ready = this.window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    this.timer = setInterval(() => this.readMemory(), 5000);
    this.timer.unref();
  }

  private async run(script: string) {
    await this.ready;
    if (!this.window.isDestroyed()) await this.window.webContents.executeJavaScript(script);
  }

  private readMemory() {
    const text = memoryText(process.getSystemMemoryInfo());
    if (text === this.memory) return;
    this.memory = text;
    void this.run(`document.querySelector('output').textContent = ${JSON.stringify(text)}; 0`).catch(
      () => {},
    );
  }

  /** Where a pet is on screen, so its panel opens under it. */
  bounds(index: number) {
    const { x, y, height } = notchBounds(this.area, this.pets);
    return { x: x + 6 + index * 30, y, width: 30, height };
  }

  show(pets: NotchPet[]) {
    const next = JSON.stringify(pets);
    if (next === this.shown || this.window.isDestroyed()) return;
    this.shown = next;
    this.pets = pets.length;
    this.window.setBounds(notchBounds(this.area, pets.length));
    this.readMemory();
    // Elements are kept and only their pictures swapped, so a click is never lost to a redraw.
    void this.run(`{
      const pets = ${next}, nav = document.querySelector('nav');
      while (nav.children.length > pets.length) nav.lastChild.remove();
      while (nav.children.length < pets.length) { const a = document.createElement('a'); a.append(document.createElement('img')); nav.append(a); }
      pets.forEach((pet, i) => {
        const a = nav.children[i], img = a.firstChild;
        a.href = 'hatstand-notch://' + pet.id; a.title = img.alt = pet.label;
        img.src = 'data:image/png;base64,' + pet.image;
      });
    } 0`).catch(() => {});
    if (!this.window.isVisible()) this.window.showInactive();
  }

  destroy() {
    clearInterval(this.timer);
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}
