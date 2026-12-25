import {
  DEFAULT_VAULT_PATH,
  createFilter,
  createRemote,
  defaultSettings,
  describeRemote,
  emptySecrets,
  importTemplate,
  maxFileSizeBytes,
  mergeSettings,
  parseImport,
  parseSecrets,
  parseSettings,
  serialiseSecrets,
  serialiseSettings,
  settingsWarnings,
  syncProblems,
  type Settings,
} from '../../src/core/config';
import type {HttpClient} from '../../src/core/remote/http';

const noHttp: HttpClient = {
  request: async () => {
    throw new Error('not used');
  },
};

function withRemote(kind: 'webdav' | 'github', over: (s: Settings) => void = () => undefined): Settings {
  const s = defaultSettings();
  s.remote = kind;
  s.webdav.url = 'https://cloud.example.com/dav/Vault';
  s.webdav.username = 'me';
  s.github.owner = 'me';
  s.github.repo = 'vault';
  over(s);
  return s;
}

describe('reading settings', () => {
  it('starts from sensible defaults', () => {
    const s = parseSettings(null);
    expect(s).toEqual(defaultSettings());
    expect(s.vaultPath).toBe('/storage/emulated/0/Document/Obsidian');
    expect(s.remote).toBe('none');
    expect(s.sync.direction).toBe('both');
    expect(s.sync.conflictPolicy).toBe('keep-both');
    expect(s.webdav.trash).toBe(true);
    expect(s.sync.filters.excludeObsidianConfig).toBe(true);
  });

  it('round-trips', () => {
    const s = withRemote('github', x => {
      x.deviceName = 'Manta';
      x.sync.filters.exclude = ['*.pdf', 'Archive/'];
      x.sync.filters.includeFolders = ['Notes'];
      x.export.includeOriginal = true;
      x.capture.target = 'daily';
      x.reader.textScale = 1.3;
    });
    expect(parseSettings(serialiseSettings(s))).toEqual(s);
  });

  it('falls back to defaults for damaged files', () => {
    for (const text of ['', 'not json', '[]', 'null', '42', '"x"', '{"version":1']) {
      expect(parseSettings(text)).toEqual(defaultSettings());
    }
  });

  it('ignores values of the wrong kind, keeping the rest', () => {
    const s = parseSettings(
      JSON.stringify({
        deviceName: 42,
        vaultPath: 'relative/path',
        remote: 'dropbox',
        webdav: {url: ['x'], username: 'ok', trash: 'yes'},
        github: 'nope',
        sync: {direction: 'push', conflictPolicy: 'prefer-remote', maxFileSizeMb: 'big', filters: {exclude: 'x'}},
        export: {imageScale: 7, includeImages: 0},
        capture: {format: 'haiku', target: 'daily'},
        reader: {textScale: 99},
        unknown: {x: 1},
      }),
    );
    const d = defaultSettings();
    expect(s.deviceName).toBe(d.deviceName);
    expect(s.vaultPath).toBe(d.vaultPath);
    expect(s.remote).toBe('none');
    expect(s.webdav).toEqual({url: '', username: 'ok', trash: true});
    expect(s.github).toEqual(d.github);
    expect(s.sync.direction).toBe('both');
    expect(s.sync.conflictPolicy).toBe('prefer-remote');
    expect(s.sync.maxFileSizeMb).toBe(d.sync.maxFileSizeMb);
    expect(s.sync.filters).toEqual(d.sync.filters);
    expect(s.export.imageScale).toBe(2);
    expect(s.export.includeImages).toBe(true);
    expect(s.capture.format).toBe('bullet');
    expect(s.capture.target).toBe('daily');
    expect(s.reader.textScale).toBe(2.5);
    expect((s as unknown as Record<string, unknown>).unknown).toBeUndefined();
  });

  it('tidies paths and refuses ones that could escape the vault', () => {
    const s = parseSettings(
      JSON.stringify({
        vaultPath: '/storage/emulated/0/Document//My Vault/',
        export: {folder: '/Handwritten/', attachments: '../../outside'},
        capture: {inboxPath: 'Notes\\Inbox.md', dailyFolder: '..'},
        github: {subdir: '/vault/'},
      }),
    );
    expect(s.vaultPath).toBe('/storage/emulated/0/Document/My Vault');
    expect(s.export.folder).toBe('Handwritten');
    expect(s.export.attachments).toBe('Supernote/attachments');
    expect(s.capture.inboxPath).toBe('Notes/Inbox.md');
    expect(s.capture.dailyFolder).toBe('Daily');
    expect(s.github.subdir).toBe('vault');
    expect(parseSettings('{"vaultPath":"/storage/emulated/0/Document/../../etc"}').vaultPath).toBe(DEFAULT_VAULT_PATH);
    expect(parseSettings('{"vaultPath":"/"}').vaultPath).toBe(DEFAULT_VAULT_PATH);
  });

  it('strips characters that could break a request or a file name', () => {
    const s = parseSettings(
      JSON.stringify({
        deviceName: 'My/Tablet: "A5X"\n',
        webdav: {url: ' https://example.com/dav\r\nX-Evil: 1 ', username: 'me\u0000'},
      }),
    );
    expect(s.deviceName).toBe('My Tablet A5X');
    expect(s.webdav.url).toBe('https://example.com/davX-Evil: 1');
    expect(s.webdav.username).toBe('me');
  });

  it('keeps limits within what the device and GitHub can handle', () => {
    expect(parseSettings('{"sync":{"maxFileSizeMb":100000}}').sync.maxFileSizeMb).toBe(95);
    expect(parseSettings('{"sync":{"maxFileSizeMb":0}}').sync.maxFileSizeMb).toBe(1);
    expect(maxFileSizeBytes(defaultSettings())).toBe(25 * 1024 * 1024);
  });

  it('lays partial settings over existing ones', () => {
    const base = withRemote('webdav');
    const merged = mergeSettings(base, {webdav: {trash: false}, sync: {direction: 'pull'}});
    expect(merged.webdav).toEqual({url: 'https://cloud.example.com/dav/Vault', username: 'me', trash: false});
    expect(merged.sync.direction).toBe('pull');
    expect(merged.remote).toBe('webdav');
    expect(mergeSettings(base, 'garbage')).toBe(base);
  });
});

describe('secrets', () => {
  it('are stored apart from the settings', () => {
    const text = serialiseSettings(withRemote('webdav'));
    expect(text).not.toMatch(/password|token/i);
    expect(parseSecrets(serialiseSecrets({webdavPassword: ' pass word ', githubToken: 'ghp_x'}))).toEqual({
      webdavPassword: ' pass word ',
      githubToken: 'ghp_x',
    });
    expect(parseSecrets(null)).toEqual(emptySecrets());
    expect(parseSecrets('{"webdavPassword":5}')).toEqual(emptySecrets());
    expect(parseSecrets('broken')).toEqual(emptySecrets());
  });
});

describe('importing settings from a file', () => {
  it('takes settings and secrets, and blanks the secrets in the file', () => {
    const file = JSON.stringify({
      deviceName: 'Manta',
      remote: 'webdav',
      webdav: {url: 'http://192.168.1.10:8080/', username: 'obsidian', password: 's3cret'},
      github: {owner: 'me', repo: 'vault', token: ' ghp_abc123 '},
      sync: {direction: 'pull'},
    });
    const result = parseImport(file, defaultSettings(), emptySecrets());
    expect(result).not.toBeNull();
    expect(result!.settings.deviceName).toBe('Manta');
    expect(result!.settings.remote).toBe('webdav');
    expect(result!.settings.webdav).toEqual({url: 'http://192.168.1.10:8080/', username: 'obsidian', trash: true});
    expect(result!.settings.github.owner).toBe('me');
    expect(result!.settings.sync.direction).toBe('pull');
    expect(result!.secrets).toEqual({webdavPassword: 's3cret', githubToken: 'ghp_abc123'});
    expect(result!.importedSecrets).toEqual(['webdavPassword', 'githubToken']);
    expect(result!.redacted).not.toContain('s3cret');
    expect(result!.redacted).not.toContain('ghp_abc123');
    const redacted = JSON.parse(result!.redacted as string);
    expect(redacted.webdav).toEqual({url: 'http://192.168.1.10:8080/', username: 'obsidian', password: ''});
    expect(redacted.github.token).toBe('');
    expect(redacted._note).toMatch(/removed from this file/);
    // The settings never carry the secrets.
    expect(JSON.stringify(result!.settings)).not.toContain('s3cret');
    // Importing the blanked file again changes nothing and keeps the stored secrets.
    const again = parseImport(result!.redacted as string, result!.settings, result!.secrets);
    expect(again!.settings).toEqual(result!.settings);
    expect(again!.secrets).toEqual(result!.secrets);
    expect(again!.importedSecrets).toEqual([]);
    expect(again!.redacted).toBeNull();
  });

  it('keeps existing settings and secrets the file does not mention', () => {
    const current = withRemote('github', s => {
      s.github.branch = 'main';
    });
    const result = parseImport('\uFEFF{"github":{"subdir":"vault"}}', current, {
      webdavPassword: '',
      githubToken: 'old',
    });
    expect(result!.settings.github).toEqual({owner: 'me', repo: 'vault', branch: 'main', subdir: 'vault', apiBase: ''});
    expect(result!.secrets.githubToken).toBe('old');
    expect(result!.redacted).toBeNull();
  });

  it('rejects files that are not settings', () => {
    expect(parseImport('hello', defaultSettings(), emptySecrets())).toBeNull();
    expect(parseImport('[1,2]', defaultSettings(), emptySecrets())).toBeNull();
    expect(parseImport('', defaultSettings(), emptySecrets())).toBeNull();
  });

  it('offers a template without secrets', () => {
    for (const kind of ['none', 'webdav', 'github'] as const) {
      const parsed = parseImport(importTemplate(kind), defaultSettings(), emptySecrets());
      expect(parsed).not.toBeNull();
      expect(parsed!.importedSecrets).toEqual([]);
    }
    expect(JSON.parse(importTemplate('github')).webdav).toBeUndefined();
    expect(JSON.parse(importTemplate('webdav')).github).toBeUndefined();
  });
});

describe('checking settings before a sync', () => {
  it('asks for what is missing', () => {
    expect(syncProblems(defaultSettings(), emptySecrets())).toEqual([
      'Choose where your vault lives (WebDAV or GitHub) in Settings.',
    ]);
    const dav = withRemote('webdav');
    expect(syncProblems(dav, emptySecrets())).toEqual(['Enter the WebDAV password in Settings.']);
    expect(syncProblems(dav, {webdavPassword: 'x', githubToken: ''})).toEqual([]);
    expect(
      syncProblems(
        withRemote('webdav', s => {
          s.webdav.url = '';
          s.webdav.username = '';
        }),
        emptySecrets(),
      ),
    ).toEqual(['Enter the WebDAV address of your vault in Settings.']);
    expect(
      syncProblems(
        withRemote('webdav', s => {
          s.webdav.url = 'cloud.example.com/dav';
          s.webdav.username = '';
        }),
        emptySecrets(),
      ),
    ).toEqual(['The WebDAV address must start with http:// or https://.']);
    // A server without a login is fine.
    expect(
      syncProblems(
        withRemote('webdav', s => {
          s.webdav.username = '';
        }),
        emptySecrets(),
      ),
    ).toEqual([]);

    const gh = withRemote('github');
    expect(syncProblems(gh, emptySecrets())).toEqual([
      'Enter a GitHub access token in Settings (needed to send changes).',
    ]);
    expect(syncProblems(gh, {webdavPassword: '', githubToken: 't'})).toEqual([]);
    // Reading a public repository needs no token.
    expect(
      syncProblems(
        withRemote('github', s => {
          s.sync.direction = 'pull';
        }),
        emptySecrets(),
      ),
    ).toEqual([]);
    expect(
      syncProblems(
        withRemote('github', s => {
          s.github.repo = '';
        }),
        {webdavPassword: '', githubToken: 't'},
      ),
    ).toEqual(['Enter the GitHub repository (owner and name) in Settings.']);
    expect(
      syncProblems(
        withRemote('github', s => {
          s.github.owner = 'https://github.com/me';
        }),
        {webdavPassword: '', githubToken: 't'},
      )[0],
    ).toMatch(/can only contain/);
  });

  it('warns about unencrypted addresses on the internet but not at home', () => {
    const warn = (url: string) =>
      settingsWarnings(
        withRemote('webdav', s => {
          s.webdav.url = url;
        }),
      ).filter(w => w.includes('not encrypted'));
    expect(warn('http://cloud.example.com/dav')).toHaveLength(1);
    expect(warn('http://user@cloud.example.com:8080/dav')).toHaveLength(1);
    expect(warn('http://8.8.8.8/dav')).toHaveLength(1);
    expect(warn('http://172.32.0.1/dav')).toHaveLength(1);
    for (const local of [
      'http://192.168.1.10:8080/',
      'http://10.0.0.5/dav',
      'http://172.16.4.4/',
      'http://100.101.102.103/',
      'http://nas.local:5005/vault',
      'http://mypc:8080/',
      'http://localhost:8080/',
      'http://[fd12:3456::1]:8080/',
      'https://cloud.example.com/dav',
    ]) {
      expect(warn(local)).toEqual([]);
    }
  });

  it('warns about vault folders the device will not allow, or that are too broad', () => {
    const at = (path: string) => {
      const s = defaultSettings();
      s.vaultPath = path;
      return settingsWarnings(s);
    };
    expect(at('/storage/emulated/0/Document/Obsidian')).toEqual([]);
    expect(at('/storage/emulated/0/Note/Vault')).toEqual([]);
    expect(at('/storage/emulated/0/Obsidian')[0]).toMatch(/outside the folders plugins may use/);
    expect(at('/storage/emulated/0/Documents/Obsidian')[0]).toMatch(/outside the folders/);
    expect(at('/storage/emulated/0/Note')[0]).toMatch(/whole system folder/);
  });
});

describe('building a sync from settings', () => {
  it('creates the chosen remote', () => {
    expect(createRemote(defaultSettings(), emptySecrets(), noHttp)).toBeNull();
    const dav = createRemote(withRemote('webdav'), {webdavPassword: 'p', githubToken: ''}, noHttp);
    expect(dav!.id).toBe('webdav:https://cloud.example.com/dav/Vault/');
    expect(dav!.label).not.toContain('p@');
    const gh = createRemote(
      withRemote('github', s => {
        s.github.branch = 'main';
        s.github.subdir = 'vault';
      }),
      {webdavPassword: '', githubToken: 't'},
      noHttp,
    );
    expect(gh!.id).toBe('github:https://api.github.com/repos/me/vault@main:vault');
    expect(() =>
      createRemote(
        withRemote('webdav', s => {
          s.webdav.url = 'ftp://x';
        }),
        emptySecrets(),
        noHttp,
      ),
    ).toThrow('must start with http');
  });

  it('describes the remote without secrets', () => {
    expect(describeRemote(defaultSettings())).toBe('Not set up');
    expect(describeRemote(withRemote('webdav'))).toBe('WebDAV \u00b7 cloud.example.com/dav/Vault');
    expect(
      describeRemote(
        withRemote('webdav', s => {
          s.webdav.url = 'https://me:hunter2@cloud.example.com/dav';
        }),
      ),
    ).toBe('WebDAV \u00b7 cloud.example.com/dav');
    expect(
      describeRemote(
        withRemote('github', s => {
          s.github.branch = 'main';
          s.github.subdir = 'notes';
        }),
      ),
    ).toBe('GitHub \u00b7 me/vault (main) /notes');
    expect(
      describeRemote(
        withRemote('github', s => {
          s.github.repo = '';
        }),
      ),
    ).toBe('GitHub (no repository yet)');
  });

  it('always syncs what the plugin itself writes, even when sync is limited to some folders', () => {
    const s = defaultSettings();
    s.sync.filters.includeFolders = ['Projects'];
    const filter = createFilter(s);
    expect(filter.includesFile('Projects/Plan.md')).toBe(true);
    expect(filter.includesFile('Journal/2026.md')).toBe(false);
    expect(filter.includesFile('Supernote/Work/Meeting.md')).toBe(true);
    expect(filter.includesFile('Supernote/attachments/Work/Meeting/page-001.png')).toBe(true);
    expect(filter.includesFile('Inbox.md')).toBe(true);
    expect(filter.includesFile('Other.md')).toBe(false);
    s.capture.target = 'daily';
    const daily = createFilter(s);
    expect(daily.includesFile('Daily/2026-12-24.md')).toBe(true);
    expect(daily.includesFile('Inbox.md')).toBe(false);
    // With no limit everything syncs, except what is always left out.
    const all = createFilter(defaultSettings());
    expect(all.includesFile('Journal/2026.md')).toBe(true);
    expect(all.includesFile('.obsidian/app.json')).toBe(false);
    expect(all.includesFile('.trash/old.md')).toBe(false);
  });
});
