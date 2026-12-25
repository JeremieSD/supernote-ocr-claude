import React, {useEffect, useState} from 'react';
import {View} from 'react-native';
import type {OpenFile} from '../../app/device';
import {describeRemote, syncProblems} from '../../core/config';
import {isNotebook} from '../../core/export/noteExport';
import {basename} from '../../core/paths';
import {useApp} from '../context';
import {Button, Gap, Notice, Row, Screen, T, when} from '../kit';

export function Home() {
  const {session, device, nav, tick} = useApp();
  const [open, setOpen] = useState<OpenFile | null>(null);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [toExport, setToExport] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    device
      .currentFile()
      .then(file => alive && setOpen(file))
      .catch(() => undefined);
    device.assistant
      .loadSettings()
      .then(ai => alive && setHasKey(ai[ai.provider].hasKey))
      .catch(() => undefined);
    session
      .listNotebooks()
      .then(rows => alive && setToExport(rows.filter(row => row.status !== 'exported').length))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [session, device, tick]);

  const problems = syncProblems(session.settings, session.secrets);
  const ready = problems.length === 0;
  const last = session.lastSync;
  return (
    <Screen title="Claude & Obsidian" right={<Button label="Close" compact onPress={nav.close} testID="close" />}>
      <T bold>{describeRemote(session.settings)}</T>
      {last ? (
        <T small>{'Last sync ' + when(last.at, device.now()) + ' \u2014 ' + last.summary}</T>
      ) : (
        <T small>{ready ? 'Not synced yet.' : 'Not set up yet.'}</T>
      )}
      <Gap />
      {ready ? (
        <Button label="Sync now" kind="primary" onPress={() => nav.push({name: 'sync'})} testID="sync" />
      ) : (
        <Notice title="One step to go">
          <T>{problems[0]}</T>
          <Gap size={1} />
          <Button
            label="Set up the connection"
            kind="primary"
            onPress={() => nav.push({name: 'settings', section: 'connection'})}
            testID="setup"
          />
        </Notice>
      )}
      <Gap />
      <Row
        title="Ask Claude"
        detail="Write a question in a notebook, lasso it and tap Ask Claude"
        value={hasKey === false ? 'needs an API key' : undefined}
        onPress={() => nav.push({name: 'settings', section: 'claude'})}
        testID="ask-claude"
      />
      <Row
        title="Browse the vault"
        detail="Read your notes, follow links, tick tasks"
        onPress={() => nav.push({name: 'browser', folder: ''})}
        testID="browse"
      />
      <Row
        title="Quick capture"
        detail="Add a line to your inbox or daily note"
        onPress={() => nav.push({name: 'capture'})}
        testID="capture"
      />
      <Row
        title="Handwriting to Obsidian"
        detail="Turn notebooks into notes with page images and text"
        value={toExport === null ? undefined : toExport === 0 ? 'all exported' : toExport + ' to export'}
        onPress={() => nav.push({name: 'export'})}
        testID="export"
      />
      <Row title="Settings" onPress={() => nav.push({name: 'settings', section: 'menu'})} testID="settings" />
      <Row title="Help" onPress={() => nav.push({name: 'help'})} />
      {open && isNotebook(open.path) ? (
        <View>
          <Gap />
          <T small>{'Open notebook: ' + basename(open.path)}</T>
        </View>
      ) : null}
    </Screen>
  );
}
