import React, {useEffect, useState} from 'react';
import {View} from 'react-native';
import type {BrowserEntry} from '../../app/session';
import {entryKind} from '../../app/session';
import {basename, dirname} from '../../core/paths';
import {errorMessage} from '../../core/sync/types';
import {useApp} from '../context';
import {Button, Field, Notice, PagedList, Row, Screen, T, fileSize, when} from '../kit';
import {openVaultPath} from '../open';
import {space} from '../theme';

const KIND_LABEL: Record<BrowserEntry['kind'], string> = {
  folder: 'Folder',
  note: 'Note',
  image: 'Image',
  document: 'Document',
  other: 'File',
};

function displayName(name: string, kind: BrowserEntry['kind']): string {
  return kind === 'note' ? name.replace(/\.(md|markdown)$/i, '') : name;
}

export function Browser(props: {folder: string}) {
  const app = useApp();
  const {session, device, nav, tick} = app;
  const [entries, setEntries] = useState<BrowserEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    session
      .listFolder(props.folder)
      .then(found => alive && setEntries(found))
      .catch(e => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [session, props.folder, tick]);

  const open = (entry: BrowserEntry) => {
    setMessage(null);
    if (entry.kind === 'folder') {
      nav.push({name: 'browser', folder: entry.path});
      return;
    }
    openVaultPath(app, entry.path).then(problem => problem && setMessage(problem));
  };

  const now = device.now();
  return (
    <Screen
      title={props.folder ? basename(props.folder) : 'Vault'}
      onBack={nav.back}
      scroll={false}
      right={<Button label="Search" compact onPress={() => nav.push({name: 'search'})} />}>
      {error ? (
        <View style={{padding: space * 2}}>
          <Notice warn title="This folder could not be read">
            {error}
          </Notice>
        </View>
      ) : null}
      {message ? (
        <View style={{paddingHorizontal: space * 2}}>
          <Notice>{message}</Notice>
        </View>
      ) : null}
      {entries ? (
        <PagedList
          items={entries}
          rowHeight={72}
          resetKey={props.folder}
          empty={
            props.folder ? (
              <T>This folder is empty.</T>
            ) : (
              <View>
                <T>Your vault is not on this device yet.</T>
                <View style={{height: space * 2}} />
                <Button label="Sync now" kind="primary" onPress={() => nav.push({name: 'sync'})} />
              </View>
            )
          }
          renderRow={entry => (
            <Row
              title={displayName(entry.name, entry.kind) + (entry.kind === 'folder' ? ' /' : '')}
              bold={entry.kind === 'folder'}
              detail={
                entry.kind === 'folder'
                  ? KIND_LABEL.folder
                  : KIND_LABEL[entry.kind] + ' \u00b7 ' + when(entry.mtimeMs, now) + ' \u00b7 ' + fileSize(entry.size)
              }
              onPress={() => open(entry)}
            />
          )}
        />
      ) : error ? null : (
        <View style={{padding: space * 2}}>
          <T>Reading...</T>
        </View>
      )}
    </Screen>
  );
}

export function Search() {
  const app = useApp();
  const {session, nav} = app;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const run = (text: string) => {
    setQuery(text);
    setMessage(null);
    session
      .search(text)
      .then(setResults)
      .catch(e => setMessage(errorMessage(e)));
  };

  return (
    <Screen title="Search the vault" onBack={nav.back} scroll={false}>
      <View style={{paddingHorizontal: space * 2}}>
        <Field
          label="Words in the name of a note or file"
          value={query}
          onCommit={run}
          placeholder="e.g. meeting plan"
          testID="search-field"
        />
        {message ? <Notice warn>{message}</Notice> : null}
      </View>
      {results ? (
        <PagedList
          items={results}
          rowHeight={72}
          resetKey={query}
          empty={<T>Nothing in the vault has those words in its name.</T>}
          renderRow={path => {
            const kind = entryKind(path, false);
            return (
              <Row
                title={displayName(basename(path), kind)}
                detail={dirname(path) || 'Top of the vault'}
                onPress={() => {
                  openVaultPath(app, path).then(problem => problem && setMessage(problem));
                }}
              />
            );
          }}
        />
      ) : null}
    </Screen>
  );
}
