# Ask Claude: notebook plugin

A [Supernote plugin](https://docs.supernote.com/en) that answers a lassoed
handwritten question on the page itself.

## How it works

1. `index.js` adds the lasso toolbar button and the settings button.
2. `src/askFlow.ts` runs one question: permissions, picture of the selection,
   request, placement, text box. If the answer can't go on the page, it stays on
   screen.
3. `src/placement.ts` finds blank space below the selection.
   `src/notebook.ts` holds all calls to the notebook.
4. `android/.../AskClaudeModule.kt` stores the settings and sends the request
   with [`claudekit`](../claudekit), which is compiled in from source. API keys
   are never passed back to JavaScript.

## Build and test

Needs Node 18+, JDK 17+ and the Android SDK (`ANDROID_HOME`).

```sh
npm ci
npm run typecheck && npm run lint && npm test
(cd android && ./gradlew :app:testDebugUnitTest)   # plugin and claudekit tests
npm run package                                    # build/outputs/AskClaude.snplg
```

Use `npm run package`, not `buildPlugin.sh` directly: Supernote's script still
writes a package when the native build fails.

## Rules to keep

- React Native stays at 0.79.2; PluginHost requires it.
- OkHttp stays at the version React Native ships (4.9.2). PluginHost may load its
  own copy, so the native tests run against that version.
- `name` in `app.json` must equal `pluginKey` in `PluginConfig.json`.
- `pluginID` never changes. `versionCode` must go up for an update to install; CI
  sets it to the run number.

## Not verified on a device yet

- That the native module loads in PluginHost.
- What the lasso picture looks like (it is put on white before sending).
- That the text box is as tall as Android's own text layout predicts.
- Notes made on another model, whose pages are scaled on the Manta.
- Whether the settings survive a plugin update.
