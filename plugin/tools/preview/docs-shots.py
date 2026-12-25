"""Refreshes the pictures in docs/screenshots from the last walk-through.

    npm run preview:check && python3 tools/preview/docs-shots.py

The pictures are reduced to 16 greys, like an e-ink screen, which also keeps
them small. Needs Pillow.
"""

import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE = os.path.join(HERE, 'dist', 'shots')
TARGET = os.path.join(HERE, '..', '..', 'docs', 'screenshots')

# Walk-through picture -> name in the docs.
PICTURES = {
    '05-home': 'home',
    '23-claude-settings': 'claude-settings',
    '04-sync': 'sync',
    '07-note': 'note',
    '10-capture': 'capture',
    '12-notebooks': 'notebooks',
    '14-exported-note': 'exported-note',
    '16-conflict': 'conflict',
    '17-held-deletions': 'held-deletions',
    '03-connection': 'connection',
}


def main():
    os.makedirs(TARGET, exist_ok=True)
    total = 0
    for source, name in PICTURES.items():
        image = Image.open(os.path.join(SOURCE, source + '.png')).convert('L')
        image = image.quantize(16, dither=Image.Dither.NONE)
        path = os.path.join(TARGET, name + '.png')
        image.save(path, optimize=True)
        total += os.path.getsize(path)
    print('%d pictures, %d KB, in %s' % (len(PICTURES), total // 1024, os.path.normpath(TARGET)))


if __name__ == '__main__':
    main()
