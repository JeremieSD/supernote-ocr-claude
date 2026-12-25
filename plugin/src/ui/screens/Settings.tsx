import React, {useEffect, useState} from 'react';
import {View} from 'react-native';
import type {ImportOutcome} from '../../app/session';
import {
  DEVICE_ROOT,
  IMPORT_FILE_NAME,
  describeRemote,
  importTemplate,
  settingsWarnings,
  type Secrets,
  type Settings,
} from '../../core/config';
import {atomicWriteText} from '../../core/fs';
import {errorMessage, type RemoteCheck} from '../../core/sync/types';
import {useApp, type SettingsSection} from '../context';
import {ClaudeSettings} from './ClaudeSettings';
import {Button, Check, Choice, ConfirmButton, Field, Gap, Heading, Notice, Row, Screen, T, plural} from '../kit';

function splitList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map(part => part.trim())
    .filter(part => part.length > 0);
}

/** Changing a setting: copy, change, save, redraw. */
export function useSettings() {
  const {session, changed} = useApp();
  const [problem, setProblem] = useState<string | null>(null);
  const update = (change: (draft: Settings) => void) => {
    const draft: Settings = JSON.parse(JSON.stringify(session.settings));
    change(draft);
    session
      .saveSettings(draft)
      .then(() => {
        setProblem(null);
        changed();
      })
      .catch(error => setProblem('The setting could not be saved: ' + errorMessage(error)));
  };
  const updateSecrets = (change: (draft: Secrets) => void) => {
    const draft = {...session.secrets};
    change(draft);
    session
      .saveSecrets(draft)
      .then(() => {
        setProblem(null);
        changed();
      })
      .catch(error => setProblem('It could not be saved: ' + errorMessage(error)));
  };
  return {
    settings: session.settings,
    secrets: session.secrets,
    update,
    updateSecrets,
    problem,
  };
}

function Menu() {
  const {session, nav} = useApp();
  const s = session.settings;
  return (
    <Screen title="Settings" onBack={nav.back}>
      <Row
        title="Ask Claude"
        detail="AI provider, API key, model, saving answers"
        onPress={() => nav.push({name: 'settings', section: 'claude'})}
        testID="settings-claude"
      />
      <Row
        title="Where the vault lives"
        detail={describeRemote(s)}
        onPress={() => nav.push({name: 'settings', section: 'connection'})}
        testID="settings-connection"
      />
      <Row
        title="Sync options"
        detail={s.sync.direction === 'both' ? 'Both ways' : 'Vault to this device only'}
        onPress={() => nav.push({name: 'settings', section: 'sync'})}
      />
      <Row
        title="Handwriting export"
        detail={'Into "' + (s.export.folder || 'top of the vault') + '"'}
        onPress={() => nav.push({name: 'settings', section: 'export'})}
      />
      <Row
        title="Quick capture"
        detail={s.capture.target === 'inbox' ? 'Into ' + s.capture.inboxPath : 'Into the daily note'}
        onPress={() => nav.push({name: 'settings', section: 'capture'})}
      />
      <Row
        title="This device"
        detail={s.deviceName + ' \u00b7 ' + s.vaultPath}
        onPress={() => nav.push({name: 'settings', section: 'device'})}
      />
      <Row
        title="Maintenance"
        detail="Trash, sync history, log"
        onPress={() => nav.push({name: 'settings', section: 'maintenance'})}
      />
    </Screen>
  );
}

function Connection() {
  const {session, device, nav, changed} = useApp();
  const {settings, secrets, update, updateSecrets, problem} = useSettings();
  const [check, setCheck] = useState<RemoteCheck | null>(null);
  const [testing, setTesting] = useState(false);
  const [imported, setImported] = useState<ImportOutcome | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const test = async () => {
    setTesting(true);
    setCheck(null);
    try {
      if (!(await device.hasPermission('internet')) && !(await device.requestPermission('internet'))) {
        setCheck({
          ok: false,
          message: 'Network access is not allowed for this plugin.',
        });
      } else {
        setCheck(await session.testConnection());
      }
    } catch (error) {
      setCheck({ok: false, message: errorMessage(error)});
    }
    setTesting(false);
  };

  const runImport = async () => {
    setNote(null);
    try {
      const outcome = await session.importSettings();
      setImported(outcome);
      changed();
    } catch (error) {
      setNote('The file could not be imported: ' + errorMessage(error));
    }
  };

  const writeTemplate = async () => {
    const file = DEVICE_ROOT + '/Document/' + IMPORT_FILE_NAME;
    try {
      if (await device.fs.stat(file)) {
        setNote('There already is a file at Document/' + IMPORT_FILE_NAME + '. Edit that one.');
        return;
      }
      await atomicWriteText(device.fs, file, importTemplate(settings.remote));
      setNote(
        'Wrote Document/' +
          IMPORT_FILE_NAME +
          '. Connect the Supernote to a computer, fill it in with a text editor, then tap "Import settings from a file".',
      );
    } catch (error) {
      setNote('The file could not be written: ' + errorMessage(error));
    }
  };

  const warnings = settingsWarnings(settings).filter(w => !w.startsWith('The vault folder'));
  return (
    <Screen title="Where the vault lives" onBack={nav.back}>
      {problem ? <Notice warn>{problem}</Notice> : null}
      <Choice
        label="Sync with"
        value={settings.remote}
        onChange={value =>
          update(d => {
            d.remote = value;
          })
        }
        options={[
          {value: 'webdav', label: 'WebDAV'},
          {value: 'github', label: 'GitHub'},
          {value: 'none', label: 'Nothing yet'},
        ]}
      />
      {settings.remote === 'webdav' ? (
        <View>
          <T small>
            A WebDAV server showing your vault folder: your computer (for example with rclone), a NAS, or Nextcloud.
          </T>
          <Field
            label="Address of the vault folder"
            value={settings.webdav.url}
            placeholder="http://192.168.1.10:8080/"
            hint="Use the computer's IP address; names ending in .local do not work on the Supernote."
            onCommit={text =>
              update(d => {
                d.webdav.url = text;
              })
            }
            testID="webdav-url"
          />
          <Field
            label="User name"
            value={settings.webdav.username}
            onCommit={text =>
              update(d => {
                d.webdav.username = text;
              })
            }
          />
          <Field
            label="Password"
            value={secrets.webdavPassword}
            secret
            onCommit={text =>
              updateSecrets(d => {
                d.webdavPassword = text;
              })
            }
          />
        </View>
      ) : null}
      {settings.remote === 'github' ? (
        <View>
          <T small>
            A (private) GitHub repository that holds your vault, for example one kept up to date by the Obsidian Git
            plugin.
          </T>
          <Field
            label="Owner"
            value={settings.github.owner}
            placeholder="your-user-name"
            onCommit={text =>
              update(d => {
                d.github.owner = text;
              })
            }
          />
          <Field
            label="Repository"
            value={settings.github.repo}
            placeholder="vault"
            onCommit={text =>
              update(d => {
                d.github.repo = text;
              })
            }
          />
          <Field
            label="Access token"
            value={secrets.githubToken}
            secret
            hint='A fine-grained token for that one repository with "Contents: read and write". Long to type: importing it from a file is easier.'
            onCommit={text =>
              updateSecrets(d => {
                d.githubToken = text.trim();
              })
            }
          />
          <Field
            label="Branch"
            value={settings.github.branch}
            placeholder="(default branch)"
            onCommit={text =>
              update(d => {
                d.github.branch = text;
              })
            }
          />
          <Field
            label="Folder in the repository"
            value={settings.github.subdir}
            placeholder="(whole repository)"
            onCommit={text =>
              update(d => {
                d.github.subdir = text;
              })
            }
          />
        </View>
      ) : null}
      {warnings.map((warning, i) => (
        <Notice warn key={i}>
          {warning}
        </Notice>
      ))}
      {session.secretsInSharedStorage && settings.remote !== 'none' ? (
        <Notice>
          This device gave the plugin no private folder, so the password or token is stored in MyStyle/ObsidianBridge,
          where other apps and a connected computer can read it.
        </Notice>
      ) : null}
      {settings.remote !== 'none' ? (
        <View>
          <Gap />
          <Button
            label={testing ? 'Testing...' : 'Test the connection'}
            kind="primary"
            disabled={testing}
            onPress={test}
            testID="test-connection"
          />
          {check ? (
            <Notice warn={!check.ok} title={check.ok ? 'It works' : 'It did not work'}>
              {check.message}
            </Notice>
          ) : null}
        </View>
      ) : null}
      <Heading>Without typing</Heading>
      <T small>
        {'Put a file called ' +
          IMPORT_FILE_NAME +
          ' in the Document, INBOX or EXPORT folder over USB, then import it here. The password or token is moved into the plugin and removed from the file.'}
      </T>
      <Gap size={1} />
      <Button label="Import settings from a file" onPress={runImport} testID="import" />
      <Gap size={1} />
      <Button label="Write an empty file to fill in" onPress={writeTemplate} />
      {imported ? (
        <Notice warn={imported.file === null || imported.problem !== undefined}>
          {imported.file === null
            ? 'No ' + IMPORT_FILE_NAME + ' was found in Document, INBOX or EXPORT.'
            : imported.problem
            ? imported.problem + ' (' + imported.file + ')'
            : 'Imported ' +
              imported.file +
              '.' +
              (imported.importedSecrets.length > 0
                ? imported.redacted
                  ? ' The password or token was removed from the file.'
                  : ' The password or token could not be removed from the file: delete the file yourself.'
                : '')}
        </Notice>
      ) : null}
      {note ? <Notice>{note}</Notice> : null}
    </Screen>
  );
}

function SyncOptions() {
  const {nav} = useApp();
  const {settings, update, problem} = useSettings();
  const f = settings.sync.filters;
  return (
    <Screen title="Sync options" onBack={nav.back}>
      {problem ? <Notice warn>{problem}</Notice> : null}
      <Choice
        label="Direction"
        value={settings.sync.direction}
        onChange={value =>
          update(d => {
            d.sync.direction = value;
          })
        }
        options={[
          {value: 'both', label: 'Both ways'},
          {value: 'pull', label: 'Vault to device only'},
        ]}
      />
      <T small>
        {settings.sync.direction === 'both'
          ? 'Changes made here (ticked tasks, captures, exported notebooks) are sent to the vault.'
          : 'Nothing in the vault is ever changed from this device.'}
      </T>
      <Choice
        label="When a note changed on both sides"
        value={settings.sync.conflictPolicy}
        onChange={value =>
          update(d => {
            d.sync.conflictPolicy = value;
          })
        }
        options={[
          {value: 'keep-both', label: 'Keep both'},
          {value: 'prefer-remote', label: 'Vault wins'},
          {value: 'prefer-local', label: 'Device wins'},
        ]}
      />
      <Choice
        label="Largest file to transfer"
        value={settings.sync.maxFileSizeMb}
        onChange={value =>
          update(d => {
            d.sync.maxFileSizeMb = value;
          })
        }
        options={[5, 10, 25, 50, 95].map(mb => ({
          value: mb,
          label: mb + ' MB',
        }))}
      />
      {settings.remote === 'webdav' ? (
        <Check
          label="Keep deleted files in .trash on the server"
          detail="Otherwise files deleted here are deleted there for good."
          value={settings.webdav.trash}
          onChange={value =>
            update(d => {
              d.webdav.trash = value;
            })
          }
        />
      ) : null}
      <Heading>What syncs</Heading>
      <Check
        label="Leave out Obsidian's settings (.obsidian)"
        detail="Themes and plugins are of no use on the Supernote."
        value={f.excludeObsidianConfig}
        onChange={value =>
          update(d => {
            d.sync.filters.excludeObsidianConfig = value;
          })
        }
      />
      <Check
        label="Leave out hidden files and folders"
        value={f.excludeHidden}
        onChange={value =>
          update(d => {
            d.sync.filters.excludeHidden = value;
          })
        }
      />
      <Field
        label="Only these folders"
        value={f.includeFolders.join(', ')}
        placeholder="(the whole vault)"
        hint="Top-level folders, separated by commas. What the plugin writes itself always syncs."
        onCommit={text =>
          update(d => {
            d.sync.filters.includeFolders = splitList(text);
          })
        }
      />
      <Field
        label="Leave out"
        value={f.exclude.join(', ')}
        placeholder="e.g. *.pdf, Archive/"
        hint="Patterns separated by commas: *.pdf, Archive/, Private/**"
        onCommit={text =>
          update(d => {
            d.sync.filters.exclude = splitList(text);
          })
        }
      />
    </Screen>
  );
}

function ExportOptions() {
  const {nav} = useApp();
  const {settings, update, problem} = useSettings();
  const e = settings.export;
  return (
    <Screen title="Handwriting export" onBack={nav.back}>
      {problem ? <Notice warn>{problem}</Notice> : null}
      <Field
        label="Folder for the notes"
        value={e.folder}
        placeholder="(top of the vault)"
        onCommit={text =>
          update(d => {
            d.export.folder = text;
          })
        }
      />
      <Field
        label="Folder for the page images"
        value={e.attachments}
        onCommit={text =>
          update(d => {
            d.export.attachments = text;
          })
        }
      />
      <Check
        label="Include a picture of every page"
        value={e.includeImages}
        onChange={value =>
          update(d => {
            d.export.includeImages = value;
          })
        }
      />
      {e.includeImages ? (
        <Choice
          label="Picture size"
          value={e.imageScale}
          onChange={value =>
            update(d => {
              d.export.imageScale = value;
            })
          }
          options={[
            {value: 1, label: 'Normal'},
            {value: 2, label: 'Double (bigger files)'},
          ]}
        />
      ) : null}
      <Check
        label="Recognise the handwriting"
        detail="Makes notebooks searchable in Obsidian. Takes a few seconds per page."
        value={e.recogniseText}
        onChange={value =>
          update(d => {
            d.export.recogniseText = value;
          })
        }
      />
      <Check
        label="Keep a copy of the notebook file"
        detail="A backup of the .note file next to its note. Can be large."
        value={e.includeOriginal}
        onChange={value =>
          update(d => {
            d.export.includeOriginal = value;
          })
        }
      />
      <Check
        label="Export changed notebooks before every sync"
        detail="One tap then brings your handwriting to Obsidian, but syncs take longer."
        value={e.beforeSync}
        onChange={value =>
          update(d => {
            d.export.beforeSync = value;
          })
        }
      />
    </Screen>
  );
}

function CaptureOptions() {
  const {nav} = useApp();
  const {settings, update, problem} = useSettings();
  const c = settings.capture;
  return (
    <Screen title="Quick capture" onBack={nav.back}>
      {problem ? <Notice warn>{problem}</Notice> : null}
      <Choice
        label="Captured text goes to"
        value={c.target}
        onChange={value =>
          update(d => {
            d.capture.target = value;
          })
        }
        options={[
          {value: 'inbox', label: 'An inbox note'},
          {value: 'daily', label: 'The daily note'},
        ]}
      />
      {c.target === 'inbox' ? (
        <Field
          label="Inbox note"
          value={c.inboxPath}
          onCommit={text =>
            update(d => {
              d.capture.inboxPath = text;
            })
          }
        />
      ) : (
        <Field
          label="Folder of the daily notes"
          value={c.dailyFolder}
          placeholder="(top of the vault)"
          hint="Notes are named like 2026-12-24.md, as Obsidian's daily notes are by default."
          onCommit={text =>
            update(d => {
              d.capture.dailyFolder = text;
            })
          }
        />
      )}
      <Choice
        label="Usually as"
        value={c.format}
        onChange={value =>
          update(d => {
            d.capture.format = value;
          })
        }
        options={[
          {value: 'bullet', label: 'Bullet'},
          {value: 'task', label: 'Task'},
          {value: 'quote', label: 'Quote'},
        ]}
      />
      <Check
        label="Put the time in front"
        value={c.timestamp}
        onChange={value =>
          update(d => {
            d.capture.timestamp = value;
          })
        }
      />
      <Check
        label="Say where it came from"
        detail="The notebook or document, and the page."
        value={c.includeSource}
        onChange={value =>
          update(d => {
            d.capture.includeSource = value;
          })
        }
      />
    </Screen>
  );
}

function DeviceOptions() {
  const {nav} = useApp();
  const {settings, update, problem} = useSettings();
  const warnings = settingsWarnings(settings).filter(w => w.startsWith('The vault folder'));
  return (
    <Screen title="This device" onBack={nav.back}>
      {problem ? <Notice warn>{problem}</Notice> : null}
      <Field
        label="Name of this device"
        value={settings.deviceName}
        hint="Used in the names of conflict copies and in GitHub commit messages."
        onCommit={text =>
          update(d => {
            d.deviceName = text;
          })
        }
      />
      <Field
        label="Vault folder on this device"
        value={settings.vaultPath}
        hint="Changing this does not move files. The next sync fills the new folder."
        onCommit={text =>
          update(d => {
            d.vaultPath = text;
          })
        }
      />
      {warnings.map((warning, i) => (
        <Notice warn key={i}>
          {warning}
        </Notice>
      ))}
    </Screen>
  );
}

function Maintenance() {
  const {session, device, nav, changed, tick} = useApp();
  const [trash, setTrash] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    session
      .trashCount()
      .then(count => alive && setTrash(count))
      .catch(() => alive && setTrash(0));
    return () => {
      alive = false;
    };
  }, [session, tick]);

  return (
    <Screen title="Maintenance" onBack={nav.back}>
      {note ? <Notice>{note}</Notice> : null}
      <Heading>Trash</Heading>
      <T small>Files a sync removes from this device are moved to .trash in the vault folder first.</T>
      <Gap size={1} />
      <ConfirmButton
        label={trash === null ? 'Empty the trash' : 'Empty the trash (' + plural(trash, 'file') + ')'}
        confirm="Tap again to delete them for good"
        disabled={!trash}
        onConfirm={() => {
          session
            .emptyTrash()
            .then(count => {
              setNote(plural(count, 'file') + ' deleted from the trash.');
              changed();
            })
            .catch(error => setNote(errorMessage(error)));
        }}
      />
      <Heading>Sync history</Heading>
      <T small>
        If syncs behave oddly, the plugin can forget what it synced before. The next sync then compares every file on
        both sides again. Nothing is deleted.
      </T>
      <Gap size={1} />
      <ConfirmButton
        label="Forget the sync history"
        confirm="Tap again to forget it"
        onConfirm={() => {
          session
            .resetSyncState()
            .then(() => setNote('Forgotten. The next sync compares everything afresh.'))
            .catch(error => setNote(errorMessage(error)));
        }}
      />
      <Heading>Log</Heading>
      <T small>{'Kept in ' + device.paths.dataDir + '/log.txt'}</T>
      <Gap size={1} />
      <Button label="Show the log" onPress={() => nav.push({name: 'log'})} />
    </Screen>
  );
}

export function SettingsScreen(props: {section: SettingsSection}) {
  switch (props.section) {
    case 'claude':
      return <ClaudeSettings />;
    case 'connection':
      return <Connection />;
    case 'sync':
      return <SyncOptions />;
    case 'export':
      return <ExportOptions />;
    case 'capture':
      return <CaptureOptions />;
    case 'device':
      return <DeviceOptions />;
    case 'maintenance':
      return <Maintenance />;
    default:
      return <Menu />;
  }
}
