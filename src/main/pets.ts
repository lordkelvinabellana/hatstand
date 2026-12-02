import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { type FSWatcher, watch } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  powerMonitor,
  screen,
  Tray,
} from 'electron';
import type { Controller } from '../core/controller.ts';
import { brief, lastMessages } from '../core/transcript.ts';
import { micInUse } from '../core/mic.ts';
import { speak } from '../core/voice.ts';
import { withFileLock, writeFileAtomic } from '../core/files.ts';
import {
  type Badge,
  drawPet,
  encodePng,
  frameDelay,
  hookScript,
  isStale,
  type Mood,
  modelName,
  parseSession,
  petBadge,
  petMood,
  petSound,
  settledState,
  type SessionState,
  type SessionSummary,
  speciesNames,
  summarizeTranscript,
  withPetHooks,
} from '../core/pets.ts';
import type { Profile } from '../core/profiles.ts';
import { alertsPath, findNotch } from '../core/macos.ts';
import { Notch } from './notch.ts';
import { type PanelSession, panelHtml } from './panel.ts';
import type { SessionView } from '../shared.ts';

export const labels: Record<Mood, string> = {
  sleep: 'Not running',
  idle: 'Idle',
  working: 'Working…',
  ask: 'Needs your input',
  done: 'Done, output ready',
};

export interface Pet {
  profile: Profile;
  species: number;
  /** Its menu-bar item, unless the pets are in the notch. */
  tray?: Tray;
  folder: string;
  watcher?: FSWatcher;
  /** Pending rescan for a burst of file changes. */
  soon?: NodeJS.Timeout;
  /** The picture in the menu bar now. */
  image?: Buffer;
  mood: Mood;
  badge: Badge;
  /** Last seen `state@at` per session file, to play a sound only on a change. */
  seen: Map<string, string>;
}

/** One menu-bar pet per profile (macOS). Replaces Hatstand's hat icon while profiles exist. */
export class Pets {
  private pets = new Map<string, Pet>();
  private frame = 0;
  private lastSound = 0;
  /** Sessions waiting to be read aloud, one at a time. */
  private spoken: { pet: Pet; id: string; state: 'ask' | 'done' }[] = [];
  private speaking = false;
  private menu: MenuItemConstructorOptions[] = [];
  private timer?: NodeJS.Timeout;
  private notch?: Notch;
  private notchAt = '';
  private disposed = false;
  /** A screen was added, removed or rearranged: the notch may have moved or gone. */
  private readonly moved = () => void this.place().catch(() => {});
  private rescanned = 0;
  private script: string;
  private sounds: string;
  private panel?: BrowserWindow;
  private panelFor?: Pet;
  private panelHtml = '';
  private hiddenAt = 0;
  /** Which sessions are expanded in each pet's panel; unset shows the most urgent one open. */
  private expanded = new Map<string, string[]>();
  private transcripts = new Map<string, { stamp: string; summary: SessionSummary }>();
  /** Where Hatstand Alerts drops a file for each notification clicked. */
  private alerts: string;
  private alertsWatcher?: FSWatcher;
  /** Sessions with a notification showing (`<profile>-<session>`), cleared once the session moves on. */
  // shortcut: kept in memory, so notifications shown before a Hatstand restart stay until clicked or cleared.
  private posted = new Set<string>();

  constructor(
    root: string,
    private controller: Controller,
    /** Brings up the profile's Claude, at the given desktop session (local_…) when there is one. */
    private open: (id: string, session?: string) => void,
  ) {
    this.script = path.join(root, 'pet-hook.sh');
    this.sounds = path.join(root, 'pet-sounds');
    this.alerts = path.join(root, 'alerts');
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed'] as const)
      screen.on(event as 'display-added', this.moved);
    this.animate();
  }

  async start() {
    await fs.writeFile(this.script, hookScript, { mode: 0o755 });
    await fs.mkdir(this.sounds, { recursive: true });
    await fs.mkdir(this.alerts, { recursive: true });
    this.alertsWatcher = watch(this.alerts, () => void this.openClicked());
    this.alertsWatcher.on('error', () => {});
    for (let species = 0; species < speciesNames.length; species++)
      for (const kind of ['ask', 'done'] as const)
        await fs.writeFile(path.join(this.sounds, `${kind}-${species}.wav`), petSound(kind, species));
  }

  get count() {
    return this.pets.size;
  }

  /** Adds, removes and refreshes pets to match the profiles; `menu` is Hatstand's tray menu. */
  async update(profiles: Profile[], menu: MenuItemConstructorOptions[]) {
    this.menu = menu;
    const active = profiles.filter((p) => !p.archived);
    for (const [id, pet] of this.pets)
      if (!active.some((p) => p.id === id)) {
        pet.watcher?.close();
        clearTimeout(pet.soon);
        pet.tray?.destroy();
        this.pets.delete(id);
      }
    // Created right to left, so the first profile ends up leftmost in the menu bar.
    for (const [index, profile] of [...active.entries()].reverse()) {
      let pet = this.pets.get(profile.id);
      if (!pet) {
        const folder = path.join(this.controller.directories(profile.id).base, 'pet');
        pet = {
          profile,
          species: 0,
          folder,
          mood: 'sleep',
          badge: { working: 0, finished: false },
          seen: new Map(),
        };
        const current = pet;
        this.pets.set(profile.id, current);
        this.watch(current);
        await this.scan(current, true);
      } else {
        pet.profile = profile;
        await this.scan(pet);
      }
      // Retried on every update: a profile's folders appear only once it has been launched.
      await this.installHooks(profile.id).catch(() => {});
      const species = profile.pet ? speciesNames.indexOf(profile.pet) : index % speciesNames.length;
      if (species !== pet.species) {
        pet.species = species;
        this.draw(pet);
      }
    }
    // Map order is right to left; the notch lists them as the profiles are.
    this.order = active.map((p) => p.id);
    await this.place();
  }

  private order: string[] = [];
  private placing: Promise<void> = Promise.resolve();
  /** Puts the pets in the notch or the menu bar, one at a time so two changes can't leave them in both. */
  private place() {
    this.placing = this.placing.then(() => this.placeNow()).catch(() => {});
    return this.placing;
  }
  private async placeNow() {
    // With the pets off, Hatstand still tracks sessions (for notifications and its pages) but shows nothing.
    const shown = this.controller.settings.pets;
    const area = shown && this.controller.settings.petNotch && this.pets.size ? await findNotch() : null;
    if (this.disposed) return;
    const at = JSON.stringify(area);
    if (at !== this.notchAt) {
      this.notchAt = at;
      this.notch?.destroy();
      this.notch = area
        ? new Notch(
            area,
            (id) => this.clicked(this.pets.get(id)),
            (id) => {
              const pet = this.pets.get(id);
              if (pet) this.contextMenu(pet).popup();
            },
          )
        : undefined;
      for (const pet of this.pets.values()) pet.image = undefined;
    }
    for (const pet of this.pets.values()) {
      if (this.notch || !shown) {
        pet.tray?.destroy();
        pet.tray = undefined;
      } else if (!pet.tray) {
        const tray = new Tray(nativeImage.createEmpty());
        pet.tray = tray;
        pet.image = undefined;
        tray.on('click', () => this.clicked(pet));
        tray.on('right-click', () => tray.popUpContextMenu(this.contextMenu(pet)));
      }
      this.draw(pet);
    }
    this.showNotch();
  }

  /** Only a click opens the panel: a panel that opened on hover took clicks meant for whatever was under it. */
  private clicked(pet?: Pet) {
    if (!pet) return;
    // Clicking the pet blurs (and hides) its open panel first; that click should just close it.
    if (this.panelFor === pet && Date.now() - this.hiddenAt < 400) return;
    if (this.panelFor === pet && this.panel?.isVisible()) {
      this.hidePanel();
      return;
    }
    void this.showPanel(pet);
  }

  private showNotch() {
    this.notch?.show(
      this.order.flatMap((id) => {
        const pet = this.pets.get(id);
        return pet?.image
          ? [{ id, label: `${pet.profile.name}: ${labels[pet.mood]}`, image: pet.image.toString('base64') }]
          : [];
      }),
    );
  }

  dispose() {
    this.disposed = true;
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed'] as const)
      screen.off(event as 'display-added', this.moved);
    this.notch?.destroy();
    this.alertsWatcher?.close();
    clearTimeout(this.timer);
    for (const pet of this.pets.values()) {
      pet.watcher?.close();
      clearTimeout(pet.soon);
      pet.tray?.destroy();
    }
    this.pets.clear();
  }

  /** Watches the pet folder once the hook has created it; Hatstand never creates profile folders itself. */
  private watch(pet: Pet) {
    if (pet.watcher) return;
    try {
      // One hook run alone changes several files, so a burst is read once.
      pet.watcher = watch(pet.folder, () => {
        pet.soon ??= setTimeout(() => {
          pet.soon = undefined;
          void this.scan(pet);
        }, 250);
      });
      pet.watcher.on('error', () => {
        pet.watcher?.close();
        pet.watcher = undefined;
      });
      void this.scan(pet);
    } catch {}
  }

  /** Adds the pet hooks to the profile's Claude Code settings; never overwrites a file it cannot read. */
  private async installHooks(id: string) {
    const { code, existing } = this.controller.directories(id);
    // The user's own Claude is never changed, so its pet shows only whether it is open.
    if (existing) return;
    // A profile that was never launched has no folders; creating them would look like leftover data.
    if (!(await fs.stat(code).catch(() => undefined))?.isDirectory()) return;
    const file = path.join(code, 'settings.json');
    // The second brain edits the same settings.json; one queue per file keeps either from dropping the other's hooks.
    await withFileLock(file, async () => {
      let text = '{}';
      try {
        text = await fs.readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
      }
      const settings = JSON.parse(text);
      const next = `${JSON.stringify(withPetHooks(settings, this.script), null, 2)}\n`;
      if (next === text) return;
      await writeFileAtomic(file, next);
    });
  }

  private async scan(pet: Pet, quiet = false) {
    const sessions = [];
    let chime: 'ask' | 'done' | undefined;
    const fresh: { id: string; state: 'ask' | 'done' }[] = [];
    const now = Date.now();
    const live = new Set<string>();
    for (const { id, session } of await this.read(pet, false)) {
      sessions.push(session);
      live.add(id);
      const key = `${session.state}@${session.at}`;
      if (pet.seen.get(id) !== key && session.state !== 'working' && now - session.at < 60_000) {
        chime = chime === 'ask' ? 'ask' : session.state;
        fresh.push({ id, state: session.state });
      }
      pet.seen.set(id, key);
      // Answered elsewhere: the session is working again, so its notification is stale.
      if (session.state === 'working') this.unpost(pet, id);
    }
    // Ended or removed sessions take their notifications with them.
    for (const key of this.posted)
      if (key.startsWith(`${pet.profile.id}-`) && !live.has(key.slice(pet.profile.id.length + 1)))
        this.unpost(pet, key.slice(pet.profile.id.length + 1));
    const mood = petMood(!!this.controller.owned(pet.profile.id), sessions, now);
    const badge = petBadge(sessions, now);
    if (
      mood !== pet.mood ||
      badge.working !== pet.badge.working ||
      badge.finished !== pet.badge.finished ||
      quiet
    ) {
      pet.mood = mood;
      pet.badge = badge;
      this.draw(pet);
    }
    if (this.panelFor === pet && this.panel?.isVisible()) void this.showPanel(pet, true);
    if (!quiet && this.controller.settings.notifications)
      for (const item of fresh) void this.notifyOf(pet, item.id, item.state);
    if (chime && !quiet && this.controller.settings.pets) {
      if (this.controller.settings.petSpeech && this.controller.settings.petSounds) {
        for (const item of fresh) this.spoken.push({ pet, ...item });
        void this.drain();
      } else this.play(chime, pet.species);
    }
  }

  /** Reads the queue out one by one, so two sessions finishing together never talk over each other. */
  private async drain() {
    if (this.speaking) return;
    this.speaking = true;
    try {
      for (let item = this.spoken.shift(); item; item = this.spoken.shift()) {
        const { pet, id, state } = item;
        // Never talk over the user: wait while a microphone is live, and the queue keeps its order.
        while (await micInUse()) await new Promise((resolve) => setTimeout(resolve, 2000));
        const file = path.join(os.tmpdir(), `hatstand-pet-${randomUUID()}.wav`);
        try {
          const title = (await this.read(pet, true)).find((s) => s.id === id)?.summary?.title;
          const text = `${pet.profile.name}: ${title || 'a session'} ${state === 'ask' ? 'needs you' : 'is done'}. ${brief((await this.detail(pet.profile.id, id))?.messages ?? [])}`;
          await speak(text, file, undefined, undefined, pet.profile.voice);
          await new Promise<void>((resolve) => execFile('/usr/bin/afplay', [file], () => resolve()));
        } catch {
          this.play(state, pet.species);
        } finally {
          await fs.rm(file, { force: true });
        }
      }
    } finally {
      this.speaking = false;
    }
  }

  /** A Mac notification, posted by Hatstand Alerts; clicking it opens the session in its own profile's Claude. */
  private async notifyOf(pet: Pet, id: string, state: 'ask' | 'done') {
    const title = (await this.read(pet, false)).find((s) => s.id === id)?.summary?.title;
    const key = randomUUID();
    // Two short lines: the session and profile, then what happened with a one-line taste of the last message.
    const last = brief((await this.detail(pet.profile.id, id))?.messages ?? [], 45);
    const notice = {
      id: `${pet.profile.id}-${id}`,
      title: `${title || 'Claude Code'} · ${pet.profile.name}`,
      body: `${state === 'ask' ? 'Needs you' : 'Done'}${last ? ` · ${last}` : ''}`,
      // The pets' own jingle or voice already plays.
      sound: !(this.controller.settings.pets && this.controller.settings.petSounds),
      click: path.join(this.alerts, `click-${key}.json`),
      data: JSON.stringify({ profile: pet.profile.id, session: id }),
    };
    this.posted.add(notice.id);
    execFile(alertsPath(), ['post', JSON.stringify(notice)], { timeout: 30_000 }, () => {});
  }

  private unpost(pet: Pet, id: string) {
    const key = `${pet.profile.id}-${id}`;
    if (this.posted.delete(key)) execFile(alertsPath(), ['remove', key], { timeout: 10_000 }, () => {});
  }

  /** Opens the session behind each notification clicked; the files are not trusted beyond naming one of our sessions. */
  private async openClicked() {
    for (const name of await fs.readdir(this.alerts).catch(() => [] as string[])) {
      if (!/^click-[\w-]+\.json$/.test(name)) continue;
      const file = path.join(this.alerts, name);
      const text = await fs.readFile(file, 'utf8').catch(() => '');
      await fs.rm(file, { force: true });
      try {
        const { profile, session } = JSON.parse(text);
        const pet = this.pets.get(profile);
        if (pet && /^[A-Za-z0-9_-]{1,100}$/.test(session)) await this.openSession(pet, session);
      } catch {}
    }
  }

  private play(kind: 'ask' | 'done', species: number) {
    if (!this.controller.settings.petSounds) return;
    if (Date.now() - this.lastSound < 1500) return;
    this.lastSound = Date.now();
    execFile('/usr/bin/afplay', [path.join(this.sounds, `${kind}-${species}.wav`)], () => {});
  }

  private draw(pet: Pet) {
    if (!this.controller.settings.pets) return;
    const png = encodePng(drawPet(pet.species, pet.profile.color, pet.mood, this.frame, pet.badge), 2);
    // Setting an image redraws the menu bar even when nothing changed, and most frames are identical.
    if (pet.image?.equals(png)) return;
    pet.image = png;
    if (this.notch) this.showNotch();
    else pet.tray?.setImage(nativeImage.createFromBuffer(png, { scaleFactor: 2 }));
  }

  /** Animates the pets: slower on battery, and not at all behind the lock screen. */
  private animate() {
    const locked = powerMonitor.getSystemIdleState(60) === 'locked';
    this.timer = setTimeout(() => this.animate(), frameDelay(locked, powerMonitor.isOnBatteryPower()));
    this.timer.unref();
    if (!locked) this.tick();
  }

  private tick() {
    this.frame++;
    const rescan = Date.now() - this.rescanned >= 58_500;
    if (rescan) this.rescanned = Date.now();
    for (const pet of this.pets.values()) {
      this.watch(pet);
      // Idle pets only redraw to blink; stale sessions age out on the slower rescan.
      if (pet.mood !== 'sleep') this.draw(pet);
      if (rescan) void this.scan(pet);
    }
  }

  /** The transcript of one of this profile's sessions; the pet file is not trusted to point outside the profile. */
  private async transcriptOf(pet: Pet, id: string) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid request.');
    const session = parseSession(
      await fs.readFile(path.join(pet.folder, `${id}.json`), 'utf8').catch(() => ''),
    );
    const code = path.resolve(this.controller.directories(pet.profile.id).code);
    const transcript = session?.transcript ? path.resolve(session.transcript) : '';
    return transcript.startsWith(code + path.sep) && transcript.endsWith('.jsonl') ? transcript : '';
  }

  /** What the Needs you panel shows for a session: its latest messages and where it runs. */
  async detail(profile: string, id: string) {
    const pet = this.pets.get(profile);
    if (!pet) return undefined;
    const transcript = await this.transcriptOf(pet, id);
    const text = transcript ? await fs.readFile(transcript, 'utf8').catch(() => '') : '';
    return { messages: lastMessages(text, 6), cwd: summarizeTranscript(text).cwd };
  }

  /** Stops Hatstand tracking a session (its transcript stays). */
  async forget(profile: string, id: string) {
    const pet = this.pets.get(profile);
    if (!pet || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid request.');
    await fs.rm(path.join(pet.folder, `${id}.json`), { force: true });
    pet.seen.delete(id);
    void this.scan(pet);
  }

  /** The profile's live sessions for its page in Hatstand; empty when it has no pet. */
  async liveSessions(id: string): Promise<SessionView[]> {
    const pet = this.pets.get(id);
    if (!pet) return [];
    return (await this.sessions(pet)).map(({ id, session, summary }) => ({
      id,
      state: session.state,
      at: session.at,
      host: session.host,
      summary,
    }));
  }

  /** Live sessions with what their transcripts say, most urgent first. */
  private async sessions(pet: Pet) {
    const found = (await this.read(pet, true)).filter(
      ({ session }) => petMood(true, [session], Date.now()) !== 'idle',
    );
    const rank = { ask: 0, done: 1, working: 2 };
    return found.sort((a, b) => rank[a.session.state] - rank[b.session.state] || b.session.at - a.session.at);
  }

  /**
   * Every session file recent enough to count, with its state settled against the transcript: a turn that ended mid-plan
   * is still working, one that ended on a question needs you. `all` also reads transcripts of working sessions.
   */
  private async read(pet: Pet, all: boolean): Promise<PanelSession[]> {
    const code = path.resolve(this.controller.directories(pet.profile.id).code);
    const found: PanelSession[] = [];
    const now = Date.now();
    for (const name of await fs.readdir(pet.folder).catch(() => [] as string[])) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(pet.folder, name);
      // Files pile up from sessions that never ended; a stat is far cheaper than reading each one again.
      const stat = await fs.stat(file).catch(() => undefined);
      if (!stat || isStale(stat.mtimeMs, now)) continue;
      const session = parseSession(await fs.readFile(file, 'utf8').catch(() => ''));
      if (!session || isStale(session.at, now)) continue;
      let summary: SessionSummary | undefined;
      const transcript = session.transcript ? path.resolve(session.transcript) : '';
      // Only this profile's own transcripts: the pet files are not trusted to point elsewhere.
      if (
        (all || session.state !== 'working') &&
        transcript.startsWith(code + path.sep) &&
        transcript.endsWith('.jsonl')
      ) {
        const stat = await fs.stat(transcript).catch(() => undefined);
        const stamp = `${stat?.mtimeMs}:${stat?.size}`;
        const cached = this.transcripts.get(transcript);
        if (cached?.stamp === stamp) summary = cached.summary;
        else if (stat) {
          summary = summarizeTranscript(await fs.readFile(transcript, 'utf8').catch(() => ''));
          this.transcripts.set(transcript, { stamp, summary });
        }
      }
      found.push({
        id: name.replace(/\.json$/, ''),
        session: { ...session, state: settledState(session, summary) },
        summary,
      });
    }
    return found;
  }

  private async showPanel(pet: Pet, refresh = false) {
    this.panelFor = pet;
    const html = panelHtml(
      pet,
      labels,
      await this.sessions(pet),
      this.icon(pet),
      this.expanded.get(pet.profile.id),
    );
    if (this.panelFor !== pet || (refresh && (!this.panel || html === this.panelHtml))) return;
    this.panelHtml = html;
    if (!this.panel || this.panel.isDestroyed()) {
      this.panel = new BrowserWindow({
        width: 340,
        height: 120,
        // Takes the keyboard without activating Hatstand, which would pull its main window's workspace to the front.
        type: 'panel',
        title: '',
        show: false,
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: true,
        acceptFirstMouse: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      this.panel.setAlwaysOnTop(true, 'pop-up-menu');
      this.panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      this.panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      // Links in the panel are commands: hatstand-pet://open[/<session>], remove/<session> or clear-done.
      this.panel.webContents.on('will-navigate', (event, url) => {
        event.preventDefault();
        const match = /^hatstand-pet:\/\/(open|remove|clear-done)(?:\/([A-Za-z0-9_-]+))?$/.exec(url);
        if (!match || !this.panelFor) return;
        if (match[1] === 'open') void this.openSession(this.panelFor, match[2]);
        else if (match[1] === 'clear-done' || match[2]) void this.remove(this.panelFor, match[2]);
      });
      // The panel reports its height and open sessions through its title whenever a session is toggled.
      this.panel.webContents.on('page-title-updated', (_event, title) => {
        try {
          const report = JSON.parse(title);
          if (!this.panelFor || !Array.isArray(report.open)) return;
          this.expanded.set(this.panelFor.profile.id, report.open.map(String));
          const bounds = this.panel?.getBounds();
          if (bounds)
            this.panel?.setBounds({
              ...bounds,
              height: Math.min(560, Number(report.height) || bounds.height),
            });
        } catch {}
      });
      this.panel.on('page-title-updated', (event) => event.preventDefault());
      this.panel.on('blur', () => this.hidePanel());
    }
    const panel = this.panel;
    try {
      await panel.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    } catch (error) {
      if (panel.isDestroyed()) return;
      throw error;
    }
    if (panel.isDestroyed()) return;
    const height = Math.min(
      560,
      Number(await panel.webContents.executeJavaScript('document.body.scrollHeight')),
    );
    const tray = pet.tray?.getBounds() ?? this.notch?.bounds(this.order.indexOf(pet.profile.id));
    if (!tray) return;
    const area = screen.getDisplayNearestPoint({ x: tray.x, y: tray.y }).workArea;
    const x = Math.min(Math.max(tray.x + tray.width / 2 - 170, area.x + 8), area.x + area.width - 348);
    const at = { x: Math.round(x), y: tray.y + tray.height + 4 };
    panel.setBounds({ ...at, width: 340, height });
    // A window manager that parks it off screen has closed it; otherwise the next click would close what can't be seen.
    panel.removeAllListeners('move');
    panel.on('move', () => {
      const [left, top] = panel.getPosition();
      if (panel === this.panel && Math.abs(left - at.x) + Math.abs(top - at.y) > 40)
        setImmediate(() => panel === this.panel && this.hidePanel());
    });
    if (this.panelFor !== pet) return;
    // A refresh must not bring back a panel that was closed while it loaded.
    if (panel.isDestroyed() || (refresh && !panel.isVisible())) return;
    if (!panel.isVisible()) panel.show();
  }

  private hidePanel() {
    if (this.panel?.isVisible()) this.hiddenAt = Date.now();
    // Closed, not hidden: a window manager would bring a reused panel back on the workspace it first opened on.
    const panel = this.panel;
    this.panel = undefined;
    panel?.destroy();
  }

  /** Removes one session from the pet (or every finished one); a session still running comes back on its next hook event. */
  private async remove(pet: Pet, id?: string) {
    const ids = id
      ? [id]
      : (await this.read(pet, false)).filter(({ session }) => session.state === 'done').map((s) => s.id);
    for (const name of ids) await fs.rm(path.join(pet.folder, `${name}.json`), { force: true });
    await this.scan(pet);
  }

  private icon(pet: Pet) {
    return encodePng(
      drawPet(pet.species, pet.profile.color, pet.mood === 'sleep' ? 'sleep' : 'idle', 0),
      3,
    ).toString('base64');
  }

  /** Brings up the profile's Claude (launching it if needed) and clears the session's "done" bubble. */
  private async openSession(pet: Pet, id?: string) {
    this.hidePanel();
    const settled = id ? (await this.read(pet, false)).find((s) => s.id === id) : undefined;
    const host = settled?.session.host;
    this.open(pet.profile.id, host && /^local_[A-Za-z0-9-]{1,64}$/.test(host) ? host : undefined);
    if (!id) return;
    if (settled?.session.state === 'done') await fs.rm(path.join(pet.folder, `${id}.json`), { force: true });
    await this.scan(pet);
  }

  private contextMenu(pet: Pet) {
    return Menu.buildFromTemplate([
      { label: `${pet.profile.name} (${speciesNames[pet.species]})`, enabled: false },
      { label: labels[pet.mood], enabled: false },
      { type: 'separator' },
      ...this.menu,
    ]);
  }
}
