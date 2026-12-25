# Claude & Obsidian: notebook plugin

A plugin for Supernote e-ink tablets with two jobs that share one [Obsidian](https://obsidian.md) vault:

- **Ask Claude**: lasso a handwritten question in a notebook and get the answer on the page. The question, the
  answer and a picture of the selection are also kept in your vault.
- **Obsidian sync**, in both directions: your vault is mirrored onto the device, with a reader made for e-ink, and
  handwritten notebooks and lassoed text become notes in the vault.

It is built with Ratta's official plugin SDK ([docs.supernote.com](https://docs.supernote.com), `sn-plugin-lib`) and
installs as a normal `.snplg` plugin. No rooting, no sideloading, no cloud service of ours in between.

| Home | Ask Claude settings | Handwriting, exported |
| --- | --- | --- |
| ![Home screen](docs/screenshots/home.png) | ![Ask Claude settings](docs/screenshots/claude-settings.png) | ![An exported notebook](docs/screenshots/exported-note.png) |

<details>
<summary>More screens</summary>

| Reading a note | Sync result | Quick capture | Choosing notebooks |
| --- | --- | --- | --- |
| ![A note in the reader](docs/screenshots/note.png) | ![Sync result](docs/screenshots/sync.png) | ![Quick capture](docs/screenshots/capture.png) | ![Notebook list](docs/screenshots/notebooks.png) |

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
| **Ask** | Lasso a question together with the notes it is about and choose **Ask Claude**. The answer goes into the first blank space below, as a text box you can edit, move or undo. Works with an Anthropic or OpenRouter API key. |
| **Sync** | Two-way, on demand. Only changed files move. Works with a WebDAV server or a GitHub repository. |
| **Read** | Browse folders, search by name, follow `[[links]]` (also to headings), tick tasks, change the text size. PDFs, e-books and notebooks open in the Supernote's own apps. |
| **Capture** | Lasso handwriting in a notebook, or select text in a document, and choose **To Obsidian**: the text lands in `Inbox.md` or today's daily note as a bullet, task or quote. You can also type. |
| **Export handwriting** | A notebook becomes `Supernote/<name>.md` with a picture of every page, the recognised text (so it is searchable and linkable in Obsidian), your keywords as tags and your titles as headings. |
| **Stay safe** | A note changed on both sides is never overwritten, deleted files go to a trash first, and a suspiciously large deletion is held back until you decide. |

## Install

1. Get `AskClaude.snplg` from the **sideload-latest** release on this repository's Releases page (refreshed by every
   green build), or by [building it yourself](#development).
2. Copy it to the `MyStyle` folder of the Supernote (USB, or any way you normally move files).
3. On the device: **Settings → Apps → Plugins → Add Plugin**, pick the file, install.
4. Open a notebook or document and tap the new **Obsidian** button in the toolbar.
5. Allow file access when asked. Choose *Always allow*; with *Allow this time only* the plugin has to ask again
   every time it is opened.

You need a Supernote whose system software has *Plugins* under Settings → Apps and supports plugin permissions
(reported by the community to have arrived with Chauvet 3.29.44).

## Set up Ask Claude

1. Tap the **Obsidian** toolbar button, then **Ask Claude**.
2. Choose Anthropic or OpenRouter and enter an API key. To avoid typing it, put a text file with only the key in the
   `Document` folder, named `claude_api_key.txt` or `openrouter_api_key.txt`, and tap **Import from a file**. If your
   Supernote syncs to a cloud, turn that off first, and delete the file afterwards.
3. Pick a model, and whether answers are kept in a new note, in the daily note, or only on the page.

This works without connecting a vault; the answers then wait in `Document/Obsidian`.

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
| Answered questions | `Ask Claude/2026-12-24 0905 <question>.md`, or `Daily/2026-12-24.md` |
| Pictures of what was lassoed | `Ask Claude/attachments/` |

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
| API keys, password / token | A private folder of the Supernote's plugin app, not visible over USB or in the file manager. Not encrypted. |

## Permissions

| Permission | Why |
| --- | --- |
| Files: read, write, delete | To read a question and write its answer, keep the vault copy in `Document`, read notebooks from `Note`, and remove files a sync deletes. |
| Internet | To send a question to your AI provider, and to reach your WebDAV server or GitHub. Asked for at first use. |

The plugin talks only to the AI provider and the server you configure. Your provider gets a picture of the part you
lassoed, and nothing from your vault. There is no analytics.

## Known limits

- **Untested on hardware.** The Supernote-specific parts (SDK calls, permission prompts, file access, the
  on-screen keyboard) follow the official documentation but have not run on a device.
- **Answers on the page** still need checking on a device: how the lasso picture looks, the size of the text box
  after it is written, and notes made on another model, whose pages are scaled.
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
- After a system update, a device restore or possibly an update of the plugin itself, a stored API key, password or
  token may be gone; enter it or import the settings file again. Secrets are kept outside the plugin's own folder,
  which every update empties, but that has not been tried on a device.
- **File names.** `#`, `%`, spaces and accents in names are fine. Names with characters Android storage does not
  accept (`: ? * " < > | \`) may be refused by the device; such a file is reported as an error and left out,
  the rest of the sync goes on.
- **Handwriting recognition may need activating.** The first use of the device's recognition can require Wi-Fi.
  Until then pages are exported as pictures only and the export says why; export the notebook again afterwards.

If something misbehaves: **Settings → Maintenance → Show the log** (also in `MyStyle/ObsidianBridge/log.txt`).
Passwords and tokens are never written to the log.

## Development

```sh
cd plugin
npm ci
npm run check          # typecheck, lint, tests
npm run preview        # the screens in a browser, on a made-up device: http://127.0.0.1:8099/
(cd android && ./gradlew :app:testDebugUnitTest)   # native tests, with claudekit's
npm run package        # build/outputs/AskClaude.snplg (needs JDK 17+ and the Android SDK, ANDROID_HOME)
```

Use `npm run package`, not `buildPlugin.sh` directly: Supernote's script still writes a package when the native build
fails.

`npm run preview` accepts `?state=fresh`, `?state=configured` (default) and `?state=synced`.
`npm run preview:check` walks through every screen in headless Chromium and fails if one does not show what it
should (needs Playwright, which is not a dependency: `npm install --no-save playwright`).
`python3 tools/preview/docs-shots.py` then refreshes the pictures in `docs/screenshots`.
The WebDAV tests also run against a real `rclone serve webdav` when rclone is installed.

| Folder | What is in it |
| --- | --- |
| `src/ask` | One question from start to end (`askFlow.ts`), finding blank space on the page, the list of models. |
| `src/core` | Everything that is not device-specific: the sync engine, WebDAV and GitHub clients, the Markdown parser, notebook export, capture, answers, settings. Plain TypeScript, fully tested. |
| `src/app` | The operations the screens call (`Session`) and the `Device` interface they run on. |
| `src/platform` | The real Supernote: file access (`react-native-fs`), networking, and the SDK calls. `askNative.ts` and `askNotebook.ts` serve the questions. |
| `src/dev` | An in-memory Supernote for tests and the preview. |
| `src/ui` | The screens, drawn for e-ink: black on white, no animation, pages instead of scrolling. |
| `android/.../dev/snocr/plugin` | The native module: API keys, the request (with [`claudekit`](../claudekit), compiled in from source), measuring text, stopping the pen. API keys are never passed back to JavaScript. |
| `tools` | Browser preview, icon. |

`index.js` registers the toolbar, lasso and selection buttons; `PluginConfig.json` declares the plugin and its
permissions. `buildPlugin.sh` and `android/` come from Ratta's plugin template.

Rules to keep:

- React Native stays at 0.79.2; the Supernote's plugin app requires it.
- OkHttp stays at the version React Native ships (4.9.2). The plugin app may load its own copy, so the native tests
  run against that version.
- `name` in `app.json` must equal `pluginKey` in `PluginConfig.json`, and `pluginID` never changes.
- `versionCode` must go up for an update to install. CI sets it to the run number.

## Credits

- [Supernote plugin documentation](https://docs.supernote.com) and `sn-plugin-lib` by Ratta.
- [SuperHubOne](https://github.com/weedwhitesandwine/SuperHubOne), which runs on real devices: how to stop the pen
  while a plugin is open, how text boxes are sized, and where settings survive an update. See [NOTICE.md](NOTICE.md).
- [ofples/supernote-plugin-research](https://github.com/ofples/supernote-plugin-research) for field notes on how
  plugins behave on real devices.

Not affiliated with Ratta (Supernote) or Dynalist Inc. (Obsidian).
