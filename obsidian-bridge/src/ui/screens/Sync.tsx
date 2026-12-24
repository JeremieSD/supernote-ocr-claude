import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View} from 'react-native';
import {summariseSync} from '../../app/session';
import {
  errorMessage,
  type MassDeletePolicy,
  type SyncConflict,
  type SyncIssue,
  type SyncPhase,
  type SyncProgress,
  type SyncResult,
} from '../../core/sync/types';
import {useApp} from '../context';
import {Button, ConfirmButton, Gap, Heading, Notice, Screen, T, plural} from '../kit';
import {space, styles} from '../theme';

const PHASE: Record<SyncPhase, string> = {
  listing: 'Looking at both sides',
  planning: 'Working out what changed',
  deleting: 'Removing deleted files',
  downloading: 'Receiving',
  uploading: 'Sending',
  finishing: 'Finishing',
};

const HEADLINE: Record<SyncResult['status'], string> = {
  ok: 'Synced',
  partial: 'Synced, with something to look at',
  cancelled: 'Stopped',
  failed: 'Sync did not work',
};

type State =
  | {kind: 'starting'}
  | {kind: 'no-network'}
  | {kind: 'running'; progress: SyncProgress | null}
  | {kind: 'done'; result: SyncResult}
  | {kind: 'error'; message: string};

function Count(props: {label: string; value: number}) {
  return (
    <View style={[styles.row, {justifyContent: 'space-between', paddingVertical: 2}]}>
      <T>{props.label}</T>
      <T bold>{String(props.value)}</T>
    </View>
  );
}

function Issues(props: {title: string; items: SyncIssue[]}) {
  if (props.items.length === 0) {
    return null;
  }
  return (
    <View>
      <Heading>{props.title}</Heading>
      {props.items.slice(0, 25).map((item, i) => (
        <View key={i} style={{marginBottom: space}}>
          <T bold>{item.path}</T>
          <T small>{item.message}</T>
        </View>
      ))}
      {props.items.length > 25 ? <T small>{'...and ' + (props.items.length - 25) + ' more (see the log).'}</T> : null}
    </View>
  );
}

function conflictText(conflict: SyncConflict): string {
  if (conflict.resolution === 'kept-both') {
    return 'Both versions kept. The version from this device is now "' + (conflict.copy ?? '') + '".';
  }
  return conflict.resolution === 'kept-device'
    ? 'The version on this device was kept.'
    : 'The version in the vault was kept.';
}

export function Sync(props: {massDelete?: MassDeletePolicy; preview?: boolean}) {
  const {session, device, nav, changed} = useApp();
  const [state, setState] = useState<State>({kind: 'starting'});
  const cancel = useRef({cancelled: false});
  const latest = useRef<SyncProgress | null>(null);
  const alive = useRef(true);

  const start = useCallback(
    async (massDelete?: MassDeletePolicy, preview?: boolean) => {
      try {
        if (!(await device.hasPermission('internet')) && !(await device.requestPermission('internet'))) {
          setState({kind: 'no-network'});
          return;
        }
        cancel.current = {cancelled: false};
        latest.current = null;
        setState({kind: 'running', progress: null});
        const result = await session.sync({
          massDelete,
          dryRun: preview,
          cancel: cancel.current,
          onProgress: progress => {
            latest.current = progress;
          },
        });
        if (alive.current) {
          setState({kind: 'done', result});
          changed();
        }
      } catch (error) {
        if (alive.current) {
          setState({kind: 'error', message: errorMessage(error)});
        }
      }
    },
    [session, device, changed],
  );

  useEffect(() => {
    alive.current = true;
    start(props.massDelete, props.preview);
    return () => {
      alive.current = false;
    };
    // Runs once: the screen is one sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The screen is refreshed about once a second: often enough to follow,
  // seldom enough for e-ink.
  const running = state.kind === 'running';
  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = setInterval(() => {
      const progress = latest.current;
      setState(current =>
        current.kind === 'running' && current.progress !== progress ? {kind: 'running', progress} : current,
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [running]);

  if (state.kind === 'starting' || state.kind === 'running') {
    const progress = state.kind === 'running' ? state.progress : null;
    return (
      <Screen title={props.preview ? 'Preview' : 'Syncing'}>
        <T bold style={{fontSize: 22}}>
          {progress ? PHASE[progress.phase] : 'Starting'}
        </T>
        {progress && progress.total > 0 ? (
          <T>
            {progress.done} of {progress.total}
          </T>
        ) : null}
        {progress?.current ? <T small>{progress.current}</T> : null}
        <Gap size={3} />
        <T small>Keep this screen open until the sync has finished.</T>
        <Gap />
        <Button
          label={cancel.current.cancelled ? 'Stopping...' : 'Stop'}
          disabled={cancel.current.cancelled}
          onPress={() => {
            cancel.current.cancelled = true;
            setState(current => ({...current}));
          }}
          testID="stop"
        />
      </Screen>
    );
  }

  if (state.kind === 'no-network') {
    return (
      <Screen title="Sync" onBack={nav.back}>
        <Notice warn title="Network access is not allowed">
          Syncing needs the network. Allow it for this plugin when asked, or in the device settings under plugin
          management.
        </Notice>
        <Button label="Ask again" kind="primary" onPress={() => start(props.massDelete, props.preview)} />
      </Screen>
    );
  }

  if (state.kind === 'error') {
    return (
      <Screen title="Sync" onBack={nav.back}>
        <Notice warn title="Sync did not work">
          {state.message}
        </Notice>
        <Button label="Try again" kind="primary" onPress={() => start(props.massDelete, props.preview)} />
      </Screen>
    );
  }

  const result = state.result;
  const c = result.counts;
  const held = result.held.local + result.held.remote;
  return (
    <Screen title={result.dryRun ? 'Preview' : 'Sync'} onBack={nav.back} backLabel="< Done">
      <T bold style={{fontSize: 22}}>
        {result.dryRun && result.status !== 'failed' ? 'This is what a sync would do' : HEADLINE[result.status]}
      </T>
      <T>{summariseSync(result)}</T>
      {result.status === 'failed' ? (
        <Notice warn>
          <T>{result.message ?? 'Unknown problem'}</T>
          <Gap size={1} />
          <Button
            label="Check the connection settings"
            compact
            onPress={() => nav.push({name: 'settings', section: 'connection'})}
          />
        </Notice>
      ) : (
        <View style={{marginTop: space * 2}}>
          <Count label="Received from the vault" value={c.downloaded} />
          <Count label="Sent to the vault" value={c.uploaded} />
          <Count label="Removed on this device" value={c.deletedLocal} />
          <Count label="Removed in the vault" value={c.deletedRemote} />
          <Count label="Already the same" value={c.unchanged} />
        </View>
      )}
      {result.pendingLocal > 0 ? (
        <Notice>
          {'Not sent: ' +
            plural(result.pendingLocal, 'change') +
            ' made on this device. Sync is set to bring the vault to the device only.'}
        </Notice>
      ) : null}
      {held > 0 ? (
        <Notice warn title={plural(held, 'deletion') + (held === 1 ? ' was' : ' were') + ' held back'}>
          <T>
            {result.held.local > 0
              ? 'Gone from the vault, so they would be removed here: ' + plural(result.held.local, 'file') + '. '
              : ''}
            {result.held.remote > 0
              ? 'Gone from this device, so they would be removed in the vault: ' +
                plural(result.held.remote, 'file') +
                '. '
              : ''}
            That is a lot at once, so nothing was deleted.
          </T>
          {result.held.samples.slice(0, 6).map((path, i) => (
            <T small key={i}>
              {'- ' + path}
            </T>
          ))}
          <Gap size={1} />
          <Button
            label="Bring those files back"
            kind="primary"
            onPress={() => start('restore', false)}
            testID="restore"
          />
          <Gap size={1} />
          <ConfirmButton
            label="Delete them"
            confirm="Tap again to delete (they go to the trash)"
            onConfirm={() => start('apply', false)}
          />
        </Notice>
      ) : null}
      {result.conflicts.length > 0 ? (
        <View>
          <Heading>Changed on both sides</Heading>
          {result.conflicts.slice(0, 25).map((conflict, i) => (
            <View key={i} style={{marginBottom: space}}>
              <T bold>{conflict.path}</T>
              <T small>{conflictText(conflict)}</T>
            </View>
          ))}
        </View>
      ) : null}
      <Issues title="Problems" items={result.errors} />
      <Issues title="Left alone" items={result.skipped} />
      <Gap size={3} />
      {result.dryRun ? (
        <Button label="Sync now" kind="primary" onPress={() => start(undefined, false)} />
      ) : (
        <Button label="Done" kind={held > 0 ? 'outline' : 'primary'} onPress={nav.back} testID="done" />
      )}
      <Gap size={1} />
      {!result.dryRun ? <Button label="Sync again" onPress={() => start(undefined, false)} /> : null}
    </Screen>
  );
}
