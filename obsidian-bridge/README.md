# Obsidian Bridge

A plugin for Supernote e-ink tablets that keeps an [Obsidian](https://obsidian.md) vault and the Supernote in sync,
in both directions:

- **Obsidian → Supernote**: your vault is mirrored onto the device, with a built-in reader made for e-ink
  (links, tasks, images, tables, callouts).
- **Supernote → Obsidian**: handwritten notebooks become notes (page images plus recognised text), and anything you
  lasso or select can be captured into your inbox or daily note.

It is built with Ratta's official plugin SDK ([docs.supernote.com](https://docs.supernote.com), `sn-plugin-lib`) and
installs as a normal `.snplg` plugin. No rooting, no sideloading, no cloud service of ours in between.

| Home | Reading a note | Handwriting, exported |
| --- | --- | --- |
| ![Home screen](docs/screenshots/home.png) | ![A note in the reader](docs/screenshots/note.png) | ![An exported notebook](docs/screenshots/exported-note.png) |

<details>
<summary>More screens</summary>

| Sync result | Quick capture | Choosing notebooks |
| --- | --- | --- |
| ![Sync result](docs/screenshots/sync.png) | ![Quick capture](docs/screenshots/capture.png) | ![Notebook list](docs/screenshots/notebooks.png) |

| Changed on both sides | A large deletion, held back | Connection settings |
| --- | --- | --- |
| ![A conflict](docs/screenshots/conflict.png) | ![Held deletions](docs/screenshots/held-deletions.png) | ![Connection settings](docs/screenshots/connection.png) |

</details>

> **Status: not yet run on a real Supernote.** Everything below is covered by automated tests and a scripted
> walk-through in a browser, and the package builds with the official tooling, but the device itself is the one
> thing that could not be tested. Expect to find rough edges on first use; see [Known limits](#known-limits).
> Sync a copy of your vault, or a vault with a backup, the first few times.

## What it does

| | |
| --- | --- |
| **Sync** | Two-way, on demand. Only changed files move. Works with a WebDAV server or a GitHub repository. |
| **Read** | Browse folders, search by name, follow `[[links]]` (also to headings), tick tasks, change the text size. PDFs, e-books and notebooks open in the Supernote's own apps. |
| **Capture** | Lasso handwriting in a notebook, or select text in a document, and choose **To Obsidian**: the text lands in `Inbox.md` or today's daily note as a bullet, task or quote. You can also type. |
| **Export handwriting** | A notebook becomes `Supernote/<name>.md` with a picture of every page, the recognised text (so it is searchable and linkable in Obsidian), your keywords as tags and your titles as headings. |
| **Stay safe** | A note changed on both sides is never overwritten, deleted files go to a trash first, and a suspiciously large deletion is held back until you decide. |

## Install

1. Get `ObsidianBridge.snplg`: from the **obsidian-bridge-latest** release on this repository's Releases page
   (refreshed by every green build of `main`), from the `ObsidianBridge-snplg` artifact of an
   *Obsidian Bridge plugin* run under **Actions** (unzip it), or by [building it yourself](#development).
2. Copy it to the `MyStyle` folder of the Supernote (USB, or any way you normally move files).
3. On the device: **Settings → Apps → Plugins → Add Plugin**, pick the file, install.
4. Open a notebook or document and tap the new **Obsidian** button in the toolbar.
5. Allow file access when asked. Choose *Always allow*; with *Allow this time only* the plugin has to ask again
   every time it is opened.

You need a Supernote whose system software has *Plugins* under Settings → Apps and supports plugin permissions
(reported by the community to have arrived with Chauvet 3.29.44).

## Connect your vault

The plugin syncs with one of two things. Pick whichever matches how your vault already lives.

### Option A: WebDAV (a computer, NAS or Nextcloud)

The simplest setup is the computer that already holds the vault, with [rclone](https://rclone.org) serving the
vault folder on your Wi-Fi:

```sh
rclone serve webdav /path/to/your/vault --addr :8080 --user me --pass choose-a-password --dir-cache-time 1s
```

Then, in the plugin: **Settings → Where the vault lives → WebDAV**

| Field | Value |
| --- | --- |
| Address | `http://<the computer's IP address>:8080/` |
| User name / password | the ones from the command |

- Keep `--dir-cache-time 1s`. Without it rclone answers from a five-minute-old folder listing and the plugin
  cannot see what just changed.
- Use the IP address (for example `192.168.1.10`). Names ending in `.local` do not resolve on the Supernote.
- Both devices must be on the same network, and rclone must be running while you sync.
- Plain `http://` is fine on your home network. For anything reachable from the internet use `https://`
  (the plugin warns you otherwise).
- Whether the Supernote allows plain `http://` at all is one of the things that could not be tested. If it does
  not, *Test the connection* says so in those words. Use GitHub (Option B) then, or a server with `https://`
  and a certificate from a public authority; a self-signed certificate is normally not accepted.
- Enter the address the server really answers at. If it redirects (to `https://`, or to another path), the
  plugin refuses to send changes through the redirect and shows the address to enter instead.

A NAS or Nextcloud works the same way; point the address at the vault folder, for example
`https://cloud.example.com/remote.php/dav/files/<user>/Vault/`.

### Option B: GitHub

If your vault is in a GitHub repository (for example kept up to date by the *Obsidian Git* plugin on your
computer):

1. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens) limited to
   that one repository, with **Contents: Read and write**.
2. In the plugin: **Settings → Where the vault lives → GitHub**, enter owner, repository and the token. Branch and
   folder are optional.

Each sync that sends changes makes one commit. Files over 95 MB cannot go through GitHub.

### Without typing on e-ink

Typing a token on an e-ink keyboard is no fun. Instead, put a file called `obsidian-bridge.json` in the
`Document`, `INBOX` or `EXPORT` folder of the device and tap **Import settings from a file**
(the same screen can write an empty one for you to fill in):

```json
{
  "deviceName": "Supernote",
  "remote": "webdav",
  "webdav": {"url": "http://192.168.1.10:8080/", "username": "me", "password": "choose-a-password"}
}
```

```json
{
  "remote": "github",
  "github": {"owner": "you", "repo": "vault", "branch": "", "subdir": "", "token": "github_pat_..."}
}
```

After the import the password or token is moved into the plugin's private storage and blanked in the file.

## Using it

| Do this | To get this |
| --- | --- |
| Toolbar → **Obsidian** → **Sync now** | New and changed notes come to the device; your changes go back. Nothing syncs by itself. |
| **Browse the vault** | Read notes. **Up**/**Down** turn pages without the smearing that dragging causes on e-ink. |
| Lasso → **To Obsidian** (notebook), or select text → **To Obsidian** (document) | The recognised text, ready to be added to your inbox or daily note. |
| **Handwriting to Obsidian** | Export the open notebook, a chosen one, or all new and changed ones. |
| The settings button next to the plugin in the device's plugin list | Opens the plugin's settings directly. |

Exported notebooks and captures reach Obsidian with the next sync. Turn on
*Export changed notebooks before every sync* (Settings → Handwriting export) and one tap does both.

### What lands in the vault

| From the Supernote | In the vault |
| --- | --- |
| Notebook `Note/Work/Meeting.note` | `Supernote/Work/Meeting.md` |
| Its pages | `Supernote/attachments/Work/Meeting/page-001.png`, … |
| The notebook file itself (optional) | `Supernote/Work/Meeting.note` |
| Captures | `Inbox.md`, or `Daily/2026-12-24.md` |

An exported note keeps the generated part between two markers (`%% supernote:begin … %%` and
`%% supernote:end %%`). Anything you write outside them in Obsidian survives the next export, so you can add
links, summaries and tags around your handwriting. All folder names can be changed in the settings.

## How sync decides

The plugin remembers what each file looked like after the last sync and compares both sides against that.

| Situation | What happens |
| --- | --- |
| Changed on one side | Copied to the other. |
| Changed on both sides, same content | Nothing to do. |
| Changed on both sides, different content | Both are kept. The device's version becomes `Name (conflict Supernote 2026-12-24 0905).md`. (Or choose *Vault wins* / *Device wins*.) |
| Deleted on one side, unchanged on the other | Deleted there too. On the device it goes to `.trash` in the vault folder; on a WebDAV server to `.trash` there (optional). |
| Deleted on one side, edited on the other | The edit wins and the file comes back. |
| Many files vanish at once (more than 5 and over a quarter of the vault, or more than 200) | Nothing is deleted. You are shown the list and choose *Bring those files back* or *Delete them*. |
| The connection drops | The sync stops and says so. What was done is remembered; run it again to continue. |

Not synced: `.obsidian` (themes and plugins are of no use on the device), hidden files, `.trash`, `.git`,
files over the size limit (25 MB by default), and names the device cannot store. All of this is adjustable
under **Settings → Sync options**, including *Vault to device only* if you never want the Supernote to change
your vault.

## Where things are on the device

| What | Where |
| --- | --- |
| The vault | `Document/Obsidian` (changeable) |
| Files removed by a sync | `Document/Obsidian/.trash` (empty it under Settings → Maintenance) |
| Settings, sync memory, log | `MyStyle/ObsidianBridge` |
| Password / token | The plugin's private folder, which is not visible over USB or in the file manager |

## Permissions

| Permission | Why |
| --- | --- |
| Files: read, write, delete | To keep the vault copy in `Document`, read notebooks from `Note`, and remove files a sync deletes. |
| Internet | To reach your WebDAV server or GitHub. Asked for when you first sync. |

The plugin talks only to the server you configure. There is no analytics and no third-party service.

## Known limits

- **Untested on hardware.** The Supernote-specific parts (SDK calls, permission prompts, file access, the
  on-screen keyboard) follow the official documentation but have not run on a device.
- **Sync is manual and needs the screen open.** A plugin may be paused once its screen is closed, so keep the
  sync screen open until it finishes.
- **Handwriting recognition is the device's own.** Quality and languages are whatever the Supernote offers; pages
  it cannot read are still exported as images.
- **GitHub writing was tested against a simulated API**, reading against the real one. WebDAV was tested against
  a real rclone server.
- **Very large vaults** (many thousands of files) have not been measured on device hardware. Use
  *Only these folders* to sync a part of the vault.
- The reader shows Markdown, not Obsidian plugins: Dataview queries appear as code, embedded notes as links,
  and Canvas or Excalidraw files cannot be opened.
- After a system update, a device restore or possibly an update of the plugin itself, the stored password or
  token may be gone; enter it or import the settings file again.
- **File names.** `#`, `%`, spaces and accents in names are fine. Names with characters Android storage does not
  accept (`: ? * " < > | \`) may be refused by the device; such a file is reported as an error and left out,
  the rest of the sync goes on.
- **Handwriting recognition may need activating.** The first use of the device's recognition can require Wi-Fi.
  Until then pages are exported as pictures only and the export says why; export the notebook again afterwards.

If something misbehaves: **Settings → Maintenance → Show the log** (also in `MyStyle/ObsidianBridge/log.txt`).
Passwords and tokens are never written to the log.

## Development

```sh
cd obsidian-bridge
npm ci
npm run check          # typecheck, lint, tests
npm run preview        # the screens in a browser, on a made-up device: http://127.0.0.1:8099/
npm run build:plugin   # build/outputs/ObsidianBridge.snplg (needs JDK 17+ and the Android SDK)
```

`npm run preview` accepts `?state=fresh`, `?state=configured` (default) and `?state=synced`.
`npm run preview:check` walks through every screen in headless Chromium and fails if one does not show what it
should (needs Playwright, which is not a dependency: `npm install --no-save playwright`).
`python3 tools/preview/docs-shots.py` then refreshes the pictures in `docs/screenshots`.
The WebDAV tests also run against a real `rclone serve webdav` when rclone is installed.

| Folder | What is in it |
| --- | --- |
| `src/core` | Everything that is not device-specific: the sync engine, WebDAV and GitHub clients, the Markdown parser, notebook export, capture, settings. Plain TypeScript, fully tested. |
| `src/app` | The operations the screens call (`Session`) and the `Device` interface they run on. |
| `src/platform` | The real Supernote: file access (`react-native-fs`), networking, and the SDK calls. |
| `src/dev` | An in-memory Supernote for tests and the preview. |
| `src/ui` | The screens, drawn for e-ink: black on white, no animation, pages instead of scrolling. |
| `tools` | Browser preview, package check, icon. |

`index.js` registers the toolbar, lasso and selection buttons; `PluginConfig.json` declares the plugin and its
permissions. `buildPlugin.sh` and `android/` come from Ratta's plugin template.

## Credits

- [Supernote plugin documentation](https://docs.supernote.com) and `sn-plugin-lib` by Ratta.
- [ofples/supernote-plugin-research](https://github.com/ofples/supernote-plugin-research) for field notes on how
  plugins behave on real devices.

Not affiliated with Ratta (Supernote) or Dynalist Inc. (Obsidian).
