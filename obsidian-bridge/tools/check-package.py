"""Checks that the built plugin package is complete.

    python3 tools/check-package.py [path/to/ObsidianBridge.snplg]

buildPlugin.sh reports success even when the native part failed to build, and
a package without it installs but cannot touch files. This makes such a build
fail loudly.
"""

import json
import os
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT = os.path.join(HERE, '..', 'build', 'outputs', 'ObsidianBridge.snplg')

PERMISSIONS = [
    'plugin.permission.FILE:READ',
    'plugin.permission.FILE:WRITE',
    'plugin.permission.FILE:DELETE',
    'plugin.permission.INTERNET',
]


def main():
    path = os.path.normpath(sys.argv[1] if len(sys.argv) > 1 else DEFAULT)
    problems = []
    if not os.path.isfile(path):
        sys.exit('No package at ' + path + '. Run "npm run build:plugin" first.')

    with zipfile.ZipFile(path) as package:
        names = set(package.namelist())
        config = {}
        if 'PluginConfig.json' not in names:
            problems.append('PluginConfig.json is missing')
        else:
            config = json.loads(package.read('PluginConfig.json').decode('utf-8-sig'))

        key = config.get('pluginKey', 'ObsidianBridge')
        bundle = key + '.bundle'
        if bundle not in names:
            problems.append(bundle + ' (the JavaScript) is missing')
        elif b'Obsidian Bridge' not in package.read(bundle):
            problems.append(bundle + ' does not contain the app')

        # The native part: react-native-fs, which all file access goes through.
        native = str(config.get('nativeCodePackage', '')).lstrip('/')
        if not native:
            problems.append('nativeCodePackage is not set: the Android build did not run or failed')
        elif native not in names:
            problems.append(native + ' is named in the config but missing from the package')
        elif package.getinfo(native).file_size < 100000:
            problems.append(native + ' is suspiciously small')
        if 'com.rnfs.RNFSPackage' not in config.get('reactPackages', []):
            problems.append('reactPackages does not list com.rnfs.RNFSPackage')

        for permission in PERMISSIONS:
            if permission not in config.get('uses-permissions', []):
                problems.append('uses-permissions lacks ' + permission)

        icon = str(config.get('iconPath', '')).lstrip('/')
        if not icon or icon not in names:
            problems.append('the icon is missing')

    if problems:
        sys.exit('The package is not usable:\n- ' + '\n- '.join(problems))
    size = os.path.getsize(path) / (1024 * 1024)
    print('Package OK: %s (%.1f MB, version %s)' % (path, size, config.get('versionName', '?')))


if __name__ == '__main__':
    main()
