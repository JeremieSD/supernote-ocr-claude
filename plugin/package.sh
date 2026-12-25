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
expected = {"nativeCodePackage": ["/app.npk"],
            "reactPackages": ["com.rnfs.RNFSPackage", "dev.snocr.plugin.AskClaudePackage"],
            "uses-permissions": ["plugin.permission.FILE:DELETE", "plugin.permission.FILE:READ",
                                 "plugin.permission.FILE:WRITE", "plugin.permission.INTERNET"]}
for name, value in expected.items():
    found = config.get(name) or []
    found = sorted([found] if isinstance(found, str) else found)
    if found != value:
        sys.exit(f"{name} is {found}, expected {value}")
'
contents=$(unzip -Z1 "$package")
grep -qx app.npk <<<"$contents"
grep -q '\.bundle$' <<<"$contents"
echo "OK: $PWD/$package"
