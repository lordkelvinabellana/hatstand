# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]


- Pets speak: instead of the jingle, a pet reads a short summary of the session's last message when it needs you or finishes, one at a time (Settings → Pets speak). Each profile has its own voice (Edit profile → Voice). While a microphone is in use (dictating, a call), alerts wait in the queue and speak when it goes quiet (macOS).

### Changed

- **Notifications clear themselves.** A session keeps one notification, replaced rather than stacked, and it goes away once you have answered the session in Claude (it is working again) or the session ends. Notifications shown before Hatstand restarted stay until clicked or cleared.
- A notification's or spoken alert's preview that is too long now keeps the start of the sentence and ends on a whole word with "…"; it used to lose its first letters.
- **Unsigned Mac builds are signed ad hoc as Hatstand.** They kept Electron's own signature, named "Electron", so macOS refused Hatstand's notifications.
- **Pets use less battery.** A pet is redrawn only when its picture changes, animates at a third of the speed on battery and stops while the screen is locked. Hatstand reads a burst of session changes once, and no longer reads sessions (or their transcripts) last heard from over 12 hours ago.
- **Pets open their panel on click only.** Hovering no longer opens it: a panel that opened on hover could take a click meant for the app underneath and jump to a conversation. Click the pet again, or anywhere else, to close it.
- **The check means everything is finished.** A pet now shows working while any session is still working, even if another one finished. Two or more working sessions show their count in the bubble, and a green corner dot says one already finished. The panel header counts sessions by state.
- The second brain's capture script now writes through a uniquely named temporary file, so two hooks finishing together no longer collide.
- The second brain says it only captures sessions in Claude's Code tab, not regular chats (profile details, setup dialog, Second brain page).

### Added

- **Mac notifications that open the right session** (macOS, on by default). When a session in any profile needs you or finishes, Hatstand posts a small native notification: the session and profile, then what happened with the start of its last message; clicking it opens that session in that profile's Claude, like clicking it in a pet's panel. A small windowless app inside Hatstand, Hatstand Alerts, posts them, so a click goes straight to Claude without bringing a Hatstand window forward; macOS asks once to allow its notifications. Works with the pets switched off, so the pets can go and the notifications stay. Turn off Claude's own notifications to avoid getting two.
- **Pets in the notch** (macOS, off by default). Settings can move the pets from the menu bar to beside the notch, with a memory ring and the chip temperature on its other side, green, amber or red (temperature on Apple silicon only). Click a pet for its panel, right-click for the menu. Full-screen apps keep their whole screen, and screens without a notch keep the menu-bar pets.
- **Keep the Claude you already use** (macOS). Setup and Add profile can take the Claude already on your Mac as a profile, still signed in, instead of starting an empty one. Hatstand opens, focuses and closes it but never changes anything in it, so session details and the second brain stay with separate profiles, and Close all leaves it open. It stays on this computer: profile sync skips it.
- **Office page.** One building seen from above (three.js): a room per profile with its colour on the back wall and on its people's shirts, and a Codex HQ across the top. Every session is its own small pixel person: working ones sit at a desk, ones that need you stand on an amber mat with a popup over their head, finished ones rest on the couch, and an idle profile wanders (or sleeps when its Claude is closed). Drag to move, scroll to zoom, double-click a room or its name to fly in, **Show all** to zoom back out; session titles appear when you are close. A "Needs you" column lists every session that asked or finished; click a person, a popup or a card to open it in that profile's Claude. Nothing shakes or flickers. Falls back to a flat view without WebGL. macOS only for now, like the pets.
- **Export and import notes.** Each vault card on the Second brain page has **Export notes…** (saves the vault as one `.hatstandnotes` file) and **Import notes…** (shows what would change, then adds it). Upload the file to Google Drive, or copy it, to bring your notes to Hatstand on another computer. Nothing is sent anywhere, nothing is deleted, and a note changed on both computers keeps your version and saves theirs next to it.
- **Remove and Clear done** in a pet's panel: an × on each session takes it off the list, and Clear done removes every finished one.

### Fixed

- **Claude's energy use is counted as Claude's** (macOS). Activity Monitor listed every Claude opened from Hatstand, and everything its sessions ran, under Hatstand.
- **Your own hooks are kept.** A hook you add next to one of Hatstand's in a profile's Claude Code `settings.json`, or one that runs a script with a similar name (such as `my-pet-hook.sh`), is no longer deleted when Hatstand refreshes its menu-bar pet and second brain hooks or removes them. The pet hooks also work when the home folder's name contains `$`, `"` or a backtick.
- **Settings are only written when something changes.** With menu-bar pets and the second brain both on, every refresh wrote each profile's Claude Code `settings.json` twice, because the two kept swapping their hooks' places. Both now leave hooks that are already right where they are.
- A turn's wrap-up now counts as finishing its task list, as in the desktop app, so a finished turn no longer shows 0 of N tasks or keeps its pet working.
- On macOS, Claude now starts as its own app for privacy checks, so computer use keeps Claude's own Screen Recording and Accessibility permissions instead of asking for Hatstand's, which macOS forgot after every rebuild.

## [0.3.0] - 2026-10-20

### Added

- **Remove Hatstand’s changes** (Settings → Local data): turns off menu-bar pets and every second brain and removes their hooks, CLAUDE.md sections and notes tool from each profile’s Claude settings. Notes, vaults and backups are kept; your own hooks and settings are left alone.
- **Second brain backup** (Settings): pick a folder (for example one Obsidian opens) and every vault is copied into its own subfolder after each Claude reply. It only adds and updates notes, never deletes.
- **Notes you can find**: a profile’s first vault now goes to `Documents/Hatstand Notes/<profile>` instead of Hatstand’s data folder. Existing vaults stay where they are.
- **Build marker**: the sidebar shows the commit a build came from next to the version.
- After a Claude update, the untested-version banner says which version profiles last worked on.

### Changed

- On Windows, the profile page says running tasks are macOS-only for now instead of pointing to a pets setting that doesn’t exist there.

- Clicking anywhere on a profile's row opens its page; the checkbox, drag handle, Launch and actions menu keep their own jobs.
- A vault now opens on its graph; clicking a note opens the editor as before.
- **Deep graph**: a button on a vault's graph asks that profile's own Claude (a new Code session in the vault, via the usual `claude://` link) to find connections the notes don't link yet and write them to `.hatstand/inferred-links.json`. Hatstand checks the file (only notes that exist, no repeats, capped) and draws those links in orange on the vault graph and the all-vaults graph, with an **AI links** toggle and an **AI-suggested links** list (with Claude's reason) beside each note. Notes are never edited, and nothing beyond the signed-in Claude is needed.
- **“Works for me” for untested Claude versions**: the untested-version banner has a **Works for me** button; once you mark your installed Claude version as working, the banner stays away for that version. Undo it, or report a problem, under Compatibility. The diagnostic summary says whether you confirmed the version.
- **Second brain page and profile page**: a Second brain item in the sidebar shows every vault in one graph (each vault around its own hub, coloured by profile), a card per vault and setup buttons for profiles without one; a vault's notes open inside the main window instead of a separate Notes window. **Share…** points other profiles at a vault (a default vault first moves to its own folder; their own vaults are kept, with an offer to copy their notes in) and each can leave again. Clicking a profile opens its page: details, its running Claude Code tasks (as the menu-bar pet shows them, click to open one) and its second brain.
- **Second brain (opt-in, per profile)**: a profile can keep its own Markdown notes vault. Claude Code hooks log each session (prompts with secrets and emails redacted, files written, skills and apps used) and a daily index; a managed block in the profile's `CLAUDE.md` asks Claude to keep client, project, people and tool notes and a to-do list. Runs on Hatstand's own executable, no Python. Turning it off removes the hooks and block and keeps the notes. Profiles with their own `capture.py` hooks are left alone.
- **Second brain vault picker and templates**: start a new vault, adopt an existing folder or Obsidian vault without changing its notes, or go back to the default; switching can copy notes over and never deletes or replaces any. Folders that overlap another profile's vault are refused. The note templates and the to-do format (now `_templates/To-Do format.md`) can be edited in Hatstand, each with **Restore default**.
- **Notes editor**: each profile's vault opens in its own Notes window: file tree (create, rename, move, Move to Trash; never a hard delete), tabs, a CodeMirror 6 live-preview Markdown editor with autosave, `[[wikilink]]` completion from note names and aliases, click to open or create, rename that updates links, full-text search (MiniSearch), quick open, and a backlinks panel. The vault is watched, so notes Claude writes appear live; unsaved edits are never overwritten (reload, keep mine or keep both). A window can only reach its own profile's vault.
- **Graph view**: a Graph tab in the Notes window draws the vault's notes and `[[wikilinks]]` (sigma.js, graphology, ForceAtlas2 in a worker), coloured by folder and sized by links, with a legend, folder toggles, hide Sessions and Daily, hide orphans, faint dots for missing notes, and search highlighting. Click opens a note, hover lights up its neighbours, and it updates live. A local graph (one or two links deep) sits above the backlinks.
- **Claude in the Notes window**: session notes open their Claude Code session in the profile's own Claude Desktop; an **Ask** panel starts a new Code session in the vault there with the question filled in; and a read-only `hatstand-notes` MCP server (search, read, links) is registered in the profile's Claude Code and Claude Desktop settings while the second brain is on. Links only ever go to that profile's own Claude.

### Fixed

- Windows: Hatstand could fail to save a profile's Claude Code settings when the pets and the second brain updated them at the same time, or when another program briefly had the file open. Writes to that file now take turns, and a briefly locked file is retried.
- The running-task card layout.

### Changed

- Creating or editing a profile now opens a centered popup instead of a side panel. The Create / Save button stays visible at the bottom, so there's no scrolling to finish. Escape or clicking outside closes it.

## [0.2.0] - 2026-10-19

Adds the macOS app. Mac downloads are unsigned: the first time, open it from System Settings → Privacy & Security → Open Anyway.

### Added

- **Mac downloads**: each release now includes DMGs for Apple silicon (arm64) and Intel (x64), and one `SHA256SUMS.txt` covers every file.
- **macOS preview**: menu bar and Dock actions, Cmd shortcuts, start at login, and `.app`/DMG/ZIP packaging.
- **Menu-bar pets (macOS)**: one pixel pet per profile replaces Hatstand's menu bar icon and shows when that account's Claude Code is working, needs input, or is done, with a generated sound in each pet's own key. State comes from Claude Code hooks that Hatstand adds to each profile's settings.
- **Session panel**: hover a pet to see that account's active sessions (title, folder, last prompt, task progress, background tasks, token usage, model); click to pin it; click a session to open that conversation in the right account's Claude.
- **Optional profile sync**: keep profile names, labels, colors, pets, order and shortcuts in your own Supabase project, with email-code sign-in and newest-change-wins merging. Sign-ins, Claude data, settings and work folders never sync. Off by default; see [docs/SYNC.md](docs/SYNC.md).
- **Pet settings (macOS)**: Settings → Menu-bar pets turns the pets off (the Hatstand icon comes back) or keeps them but silences their sounds.
- **Pet picker**: eight pets, or initials, as each profile's picture. Existing profiles get a pet each, in order. Export and import include it.

### Changed

- A session counts as done only when its whole task list and its background tasks are finished; a turn that ends on a question shows as needing input.
- Picking a theme applies it immediately.

## [0.1.0] - 2026-09-16

First public preview.

**The app is renamed from ClientDeck to Hatstand**, to avoid confusion with an unrelated product of the same name.

### Added

- First-run setup: finds Claude, explains what stays separate, and creates the first client.
- Open several selected profiles at once, and a startup group that opens with Windows.
- Per-profile global shortcuts, with conflict detection and a key recorder.
- Optional client work folder per profile.
- Taskbar jump list with one entry per client; tray menu shows which clients are running and can close all of them.
- Drag-and-drop reordering.
- `--profile=` accepts a profile name as well as an ID.
- **Check for updates** in Settings (on demand only).
- **Settings → Local data** finds data left by removed profiles and moves it to the Recycle Bin. Removing a profile can also move its data to the Recycle Bin.
- Warning when the installed Claude version hasn't been tested.
- Detection of Claude's non-MSIX installer (not yet verified). A manually chosen `Claude.exe` now follows Claude's updates.
- Multi-resolution app and tray icon.

### Changed

- **Profile data moved to `%LOCALAPPDATA%\HatstandData`.** The 0.0.1 preview kept data inside its own install folder, `%LOCALAPPDATA%\ClientDeck`, which Squirrel deletes on uninstall. Data from 0.0.1 is moved automatically on first start (renamed, never copied or deleted); uninstall ClientDeck 0.0.1 separately afterwards. Metadata exported from ClientDeck still imports.
- Desktop shortcuts, the jump list, and Start with Windows now launch through Squirrel's `Update.exe`, so they keep working after updates. Shortcuts created by 0.0.1 should be recreated.
- Closing a profile waits for Claude to exit before reporting a result, which makes Restart reliable.
- Status checks run every 30 seconds while Hatstand is hidden, instead of every 8.
- Storage safety checks ignore links above the data folder, so redirected profile folders work.
- The profile file is now schema 2; older versions of Hatstand refuse to open it rather than silently dropping new fields.

### Fixed

- The app quit immediately on its first launch after installation.
- Move up/down did nothing when an archived profile sat next to the one being moved.
- Diagnostics reported zero running profiles unless a profile was attached to an existing folder.
- The Compatibility page showed an outdated tested version.
- The global shortcut field accepted shortcuts that swallowed normal typing.

## [0.0.1] - 2026-09-16

Local preview, released as ClientDeck: profile management, separate Desktop data paths, launch/focus, exact process matching, tray, global shortcut, search, themes, metadata import/export, diagnostics, and a Windows x64 installer/ZIP.
