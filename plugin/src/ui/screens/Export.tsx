import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View} from 'react-native';
import type {OpenFile} from '../../app/device';
import {textTrouble, type ExportBatchResult, type NotebookRow} from '../../app/session';
import {isNotebook, type ExportOutcome} from '../../core/export/noteExport';
import {basename} from '../../core/paths';
import {SyncError, errorMessage} from '../../core/sync/types';
import {useApp} from '../context';
import {Button, Gap, Notice, PagedList, Row, Screen, T, plural, when} from '../kit';
import {space} from '../theme';

const RETRY_HINT = 'Those pages are in the note as pictures. To try again, tap the notebook in the list.';

const STATUS: Record<NotebookRow['status'], string> = {
  new: 'not exported',
  changed: 'changed',
  exported: 'up to date',
};

interface Progress {
  name: string;
  page: number;
  pages: number;
  index: number;
  total: number;
}

type State =
  | {kind: 'list'}
  | {kind: 'running'; progress: Progress | null}
  | {kind: 'one'; outcome: ExportOutcome}
  | {kind: 'batch'; result: ExportBatchResult}
  | {kind: 'problem'; message: string};

export function Export() {
  const {session, device, nav, changed, tick} = useApp();
  const [rows, setRows] = useState<NotebookRow[] | null>(null);
  const [open, setOpen] = useState<OpenFile | null>(null);
  const [state, setState] = useState<State>({kind: 'list'});
  const cancel = useRef({cancelled: false});
  const latest = useRef<Progress | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    session
      .listNotebooks()
      .then(found => current && setRows(found))
      .catch(e => current && setState({kind: 'problem', message: errorMessage(e)}));
    device
      .currentFile()
      .then(file => current && setOpen(file))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [session, device, tick]);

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

  const run = useCallback(
    async (work: () => Promise<State>) => {
      cancel.current = {cancelled: false};
      latest.current = null;
      setState({kind: 'running', progress: null});
      let next: State;
      try {
        next = await work();
      } catch (error) {
        next =
          error instanceof SyncError && error.code === 'cancelled'
            ? {kind: 'list'}
            : {kind: 'problem', message: errorMessage(error)};
      }
      if (alive.current) {
        setState(next);
        changed();
      }
    },
    [changed],
  );

  const exportOne = (note: NotebookRow) =>
    run(async () => ({
      kind: 'one',
      outcome: await session.exportNotebook(note, {
        cancel: cancel.current,
        onProgress: (page, pages) => {
          latest.current = {name: note.rel, page, pages, index: 0, total: 1};
        },
      }),
    }));

  const exportOpen = () =>
    run(async () => ({
      kind: 'one',
      outcome: await session.exportOpenNotebook({
        cancel: cancel.current,
        onProgress: (page, pages) => {
          latest.current = {name: open ? basename(open.path) : '', page, pages, index: 0, total: 1};
        },
      }),
    }));

  const exportAll = () =>
    run(async () => ({
      kind: 'batch',
      result: await session.exportChanged({
        cancel: cancel.current,
        onProgress: progress => {
          latest.current = progress;
        },
      }),
    }));

  if (state.kind === 'running') {
    const p = state.progress;
    return (
      <Screen title="Exporting">
        <T bold style={{fontSize: 22}}>
          {p ? p.name : 'Starting'}
        </T>
        {p ? (
          <T>
            {'Page ' + Math.min(p.page + 1, Math.max(1, p.pages)) + ' of ' + p.pages}
            {p.total > 1 ? ' \u00b7 notebook ' + (p.index + 1) + ' of ' + p.total : ''}
          </T>
        ) : null}
        <Gap size={3} />
        <T small>Recognising handwriting takes a few seconds per page. Keep this screen open.</T>
        <Gap />
        <Button
          label={cancel.current.cancelled ? 'Stopping...' : 'Stop'}
          disabled={cancel.current.cancelled}
          onPress={() => {
            cancel.current.cancelled = true;
            setState(current => ({...current}));
          }}
        />
      </Screen>
    );
  }

  if (state.kind === 'one') {
    const o = state.outcome;
    return (
      <Screen title="Exported" onBack={() => setState({kind: 'list'})}>
        <Notice title={o.note}>
          <T>
            {plural(o.pages, 'page') + ', ' + o.pagesWithText + ' with recognised text. '}
            {plural(o.imagesWritten, 'page image') + ' written, ' + o.imagesUnchanged + ' unchanged.'}
          </T>
        </Notice>
        {o.textFailures > 0 ? (
          <Notice warn title="Some handwriting could not be read">
            {textTrouble(o) + ' ' + RETRY_HINT}
          </Notice>
        ) : null}
        <T small>It reaches Obsidian with the next sync.</T>
        <Gap />
        <Button label="Open the note" kind="primary" onPress={() => nav.push({name: 'reader', path: o.note})} />
        <Gap size={1} />
        <Button label="Sync now" onPress={() => nav.replace({name: 'sync'})} />
        <Gap size={1} />
        <Button label="Back to the list" onPress={() => setState({kind: 'list'})} />
      </Screen>
    );
  }

  if (state.kind === 'batch') {
    const r = state.result;
    return (
      <Screen title="Exported" onBack={() => setState({kind: 'list'})}>
        <T bold style={{fontSize: 22}}>
          {r.exported + ' of ' + r.total + ' notebooks exported' + (r.cancelled ? ' (stopped)' : '')}
        </T>
        {r.failed.map((item, i) => (
          <Notice warn key={i} title={item.name}>
            {item.message}
          </Notice>
        ))}
        {r.withoutText.slice(0, 5).map((item, i) => (
          <Notice warn key={'text' + i} title={item.name}>
            {item.message + (i === 0 ? ' ' + RETRY_HINT : '')}
          </Notice>
        ))}
        {r.withoutText.length > 5 ? <T small>{'...and ' + (r.withoutText.length - 5) + ' more notebooks.'}</T> : null}
        <Gap />
        <Button label="Sync now" kind="primary" onPress={() => nav.replace({name: 'sync'})} />
        <Gap size={1} />
        <Button label="Back to the list" onPress={() => setState({kind: 'list'})} />
      </Screen>
    );
  }

  const pending = rows ? rows.filter(row => row.status !== 'exported').length : 0;
  const now = device.now();
  return (
    <Screen
      title="Handwriting to Obsidian"
      onBack={nav.back}
      scroll={false}
      right={<Button label="Options" compact onPress={() => nav.push({name: 'settings', section: 'export'})} />}>
      <View style={{padding: space * 2, paddingBottom: space}}>
        {state.kind === 'problem' ? (
          <Notice warn title="That did not work">
            {state.message}
          </Notice>
        ) : null}
        <T small>
          {'Each notebook becomes a note in "' +
            (session.settings.export.folder || 'the top of the vault') +
            '" with a picture of every page' +
            (session.settings.export.recogniseText ? ' and the recognised text.' : '.')}
        </T>
        <Gap size={1} />
        {open && isNotebook(open.path) ? (
          <>
            <Button
              label={'Export "' + basename(open.path) + '" (open now)'}
              kind="primary"
              onPress={exportOpen}
              testID="export-open"
            />
            <Gap size={1} />
          </>
        ) : null}
        <Button
          label={pending > 0 ? 'Export all new and changed (' + pending + ')' : 'Everything is exported'}
          kind={open && isNotebook(open.path) ? 'outline' : 'primary'}
          disabled={pending === 0}
          onPress={exportAll}
          testID="export-all"
        />
      </View>
      {rows ? (
        <PagedList
          items={rows}
          rowHeight={72}
          empty={<T>There are no notebooks in the Note folder.</T>}
          renderRow={row => (
            <Row
              title={row.rel.replace(/\.note$/i, '')}
              detail={'Changed ' + when(row.mtimeMs, now)}
              value={STATUS[row.status]}
              bold={row.status !== 'exported'}
              onPress={() => exportOne(row)}
            />
          )}
        />
      ) : (
        <View style={{padding: space * 2}}>
          <T>Looking for notebooks...</T>
        </View>
      )}
    </Screen>
  );
}
