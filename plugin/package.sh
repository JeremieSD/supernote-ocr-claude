#!/bin/bash
# Builds build/outputs/AskClaude.snplg and checks it. Supernote's
# buildPlugin.sh still writes a package when the native build failed, and that
# package would install but do nothing.
set -euo pipefail
cd "$(dirname "$0")"

rm -rf build/generated build/outputs android/app/build/outputs/apk
./buildPlugin.sh

package=build/outputs/AskClaude.snplg
unzip -tq "$package"
unzip -p "$package" PluginConfig.json | python3 -c '
import json, sys
config = json.load(sys.stdin)
expected = {"nativeCodePackage": "/app.npk",
            "reactPackages": ["dev.snocr.plugin.AskClaudePackage"]}
for name, value in expected.items():
    if config.get(name) != value:
        sys.exit(f"{name} is {config.get(name)!r}, expected {value!r}")
'
contents=$(unzip -Z1 "$package")
grep -qx app.npk <<<"$contents"
grep -q '\.bundle$' <<<"$contents"
echo "OK: $PWD/$package"
