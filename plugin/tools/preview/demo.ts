/**
 * A made-up Supernote with a made-up vault, for looking at the screens in a
 * browser. Nothing here touches a real device or a real vault.
 */

import {defaultSettings, serialiseSecrets, serialiseSettings} from '../../src/core/config';
import {FakeDevice} from '../../src/dev/fakeDevice';

const VAULT = '/storage/emulated/0/Document/Obsidian';
const NOTES = '/storage/emulated/0/Note';

const WELCOME = `---
tags: [home]
---
# Welcome

This is a **demo vault**. On a Supernote, this is where your own notes appear after the first sync.

- Start with the [[Garden plan]]
- Yesterday's notes are in [[2026-12-23]]
- ==Highlights== and *emphasis* work, and so do #tags

> [!tip] Reading on e-ink
> Use the *Up* and *Down* buttons instead of dragging; pages turn without smearing.

## This week

- [x] Order seeds
- [ ] Measure the raised bed
- [ ] Call the nursery about the apple tree

## Elsewhere

| Where | What |
| --- | --- |
| Projects | Longer plans |
| Daily | One note per day |
| Supernote | Handwriting, exported |
`;

const GARDEN = `# Garden plan

A plan for the raised bed, kept in Obsidian and read on the Supernote.

![[bed-layout.png]]

## Spring

1. Sow tomatoes indoors
2. Harden off the seedlings
3. Plant out after the last frost

### Tasks

- [ ] Buy compost
- [x] Sharpen the secateurs
- [ ] Sketch the layout (see [[Meeting notes]])

## Notes

The bed is 1.2 m by 2.4 m. Tomatoes want 60 cm between plants, so:

\`\`\`
rows   = 2
plants = 2.4 / 0.6 = 4 per row
\`\`\`

> Plant marigolds along the edge.

See also [[Welcome#This week]] and the [RHS advice](https://www.rhs.org.uk/advice).
`;

const DAILY = `# 2026-12-23

- 09:10 Walked the plot, frost on the beds
- 11:30 Idea: move the compost bin behind the shed
- [ ] Reply to the allotment committee
`;

const BOOK = `# Book notes

## The Well-Tempered Garden

> A garden is never finished.

- Plant in drifts, not dots
- Let self-seeders be
`;

const INBOX = `# Inbox

- 08:40 Ask about the water butt *(Meeting notes.note, p. 2)*
`;

function pagePng(lines: string[], heading: string): string {
  const doc: any = (globalThis as any).document;
  const canvas = doc.createElement('canvas');
  canvas.width = 702;
  canvas.height = 936;
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.strokeStyle = '#c8c8c8';
  g.lineWidth = 1;
  for (let y = 120; y < canvas.height - 40; y += 48) {
    g.beginPath();
    g.moveTo(40, y);
    g.lineTo(canvas.width - 40, y);
    g.stroke();
  }
  g.fillStyle = '#000000';
  g.font = 'italic bold 40px "Segoe Script", "Bradley Hand", "Comic Sans MS", cursive';
  g.fillText(heading, 48, 96);
  g.font = 'italic 30px "Segoe Script", "Bradley Hand", "Comic Sans MS", cursive';
  lines.forEach((line, i) => g.fillText(line, 56, 158 + i * 48));
  return canvas.toDataURL('image/png').split(',')[1];
}

export type DemoState = 'fresh' | 'configured' | 'synced';

export function createDemoDevice(state: DemoState): FakeDevice {
  const device = new FakeDevice({now: new Date(2026, 11, 24, 9, 5)});

  // The vault as it is on the computer.
  const remote = device.remote;
  remote.label = 'WebDAV \u00b7 192.168.1.10:8080/';
  const bed = pagePng(['tomatoes   |   beans', '', 'marigolds along the edge', '', '<- 2.4 m ->'], 'Bed layout');
  const edited = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime();
  remote.put('Welcome.md', WELCOME, edited(20, 18, 30));
  remote.put('Projects/Garden plan.md', GARDEN, edited(23, 21, 12));
  remote.put('Daily/2026-12-23.md', DAILY, edited(23, 11, 31));
  remote.put('Reading/Book notes.md', BOOK, edited(14, 8, 2));
  remote.put('Inbox.md', INBOX, edited(24, 8, 40));
  remote.putBase64('Projects/bed-layout.png', bed, edited(21, 16, 45));
  remote.put('Reading/Seed catalogue.pdf', '%PDF-1.4 demo', edited(2, 10, 0));

  // Handwritten notebooks on the device.
  const pages: Record<string, {heading: string; lines: string[]; text: string}[]> = {
    [NOTES + '/Meeting notes.note']: [
      {
        heading: 'Allotment meeting',
        lines: ['Water butt: ask Sam', 'New path along plot 12', 'Seed swap on the 14th'],
        text: 'Allotment meeting\nWater butt: ask Sam\nNew path along plot 12\nSeed swap on the 14th',
      },
      {
        heading: 'Actions',
        lines: ['order compost  #todo', 'email the committee', 'see [[Garden plan]]'],
        text: 'Actions\norder compost #todo\nemail the committee\nsee [[Garden plan]]',
      },
    ],
    [NOTES + '/Ideas/Sketches.note']: [
      {heading: 'Shed', lines: ['shelf for pots', 'hooks for tools'], text: 'Shed\nshelf for pots\nhooks for tools'},
    ],
    [NOTES + '/Journal.note']: [
      {
        heading: 'Monday',
        lines: ['cold and bright', 'first snowdrops'],
        text: 'Monday\ncold and bright\nfirst snowdrops',
      },
    ],
  };
  const images = new Map<string, string>();
  let stamp = new Date(2026, 11, 22, 18, 30).getTime();
  for (const path of Object.keys(pages)) {
    device.fs.seed(path, 'notebook ' + path, stamp);
    stamp += 26 * 3600 * 1000;
    device.notes.notes.set(path, {
      pages: pages[path].map(page => ({ink: page.heading, text: page.text, titles: [page.heading]})),
      keywords: path.indexOf('Meeting') !== -1 ? ['allotment'] : [],
    });
    pages[path].forEach((page, i) => images.set(path + '#' + i, pagePng(page.lines, page.heading)));
  }
  // Page images that look like handwriting instead of the test fake's text.
  device.notes.renderPage = async (notePath: string, page: number, pngPath: string) => {
    await device.fs.writeBase64(pngPath, images.get(notePath + '#' + page) ?? bed);
  };

  // Images are shown from memory.
  device.fileUri = (path: string) => {
    const data = device.fs.base64(path);
    return data ? 'data:image/png;base64,' + data : 'about:blank';
  };

  device.open = {path: NOTES + '/Meeting notes.note', page: 1};
  device.lasso = 'Seed swap on the 14th';
  device.selection = 'A garden is never finished.';

  if (state !== 'fresh') {
    const settings = defaultSettings();
    settings.remote = 'webdav';
    settings.webdav.url = 'http://192.168.1.10:8080/';
    settings.webdav.username = 'me';
    device.fs.seed(device.paths.dataDir + '/settings.json', serialiseSettings(settings));
    device.fs.seed(
      device.paths.privateDir + '/secrets.json',
      serialiseSecrets({webdavPassword: 'demo', githubToken: ''}),
    );
  }
  if (state === 'synced') {
    for (const [path, text] of [
      ['Welcome.md', WELCOME],
      ['Projects/Garden plan.md', GARDEN],
      ['Daily/2026-12-23.md', DAILY],
      ['Reading/Book notes.md', BOOK],
      ['Inbox.md', INBOX],
    ]) {
      device.fs.seed(VAULT + '/' + path, text);
    }
    device.fs.seedBase64(VAULT + '/Projects/bed-layout.png', bed);
    device.fs.seed(VAULT + '/Reading/Seed catalogue.pdf', '%PDF-1.4 demo');
  }
  return device;
}
