import React, {useEffect, useState} from 'react';
import {TextInput, View} from 'react-native';
import {
  captureTargetPath,
  type CaptureFormat,
  type CaptureResult,
  type CaptureSource,
  type CaptureTarget,
} from '../../core/capture';
import {basename} from '../../core/paths';
import {errorMessage} from '../../core/sync/types';
import {useApp} from '../context';
import {Button, Choice, Gap, Notice, Screen, T} from '../kit';
import {faint, font, ink, paper, space, styles} from '../theme';

export function Capture(props: {text?: string; pending?: Promise<string>; from?: 'lasso' | 'selection'}) {
  const {session, device, nav, changed} = useApp();
  const [text, setText] = useState(props.text ?? '');
  const [loading, setLoading] = useState(props.from !== undefined);
  const [source, setSource] = useState<CaptureSource | undefined>(undefined);
  const [format, setFormat] = useState<CaptureFormat>(session.settings.capture.format);
  const [target, setTarget] = useState<CaptureTarget>(session.settings.capture.target);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<CaptureResult | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const from = props.from;
    if (!from) {
      return;
    }
    (async () => {
      // Where the text comes from, for the "(Notebook, p. 3)" note.
      try {
        const file = await device.currentFile();
        if (alive && file) {
          setSource({name: basename(file.path), page: file.page + 1});
        }
      } catch {
        // The capture works without it.
      }
      let found = '';
      let failure: unknown = null;
      // Read when the button was pressed, while the selection was certain to exist.
      try {
        found = props.pending ? await props.pending : '';
      } catch (error) {
        failure = error;
      }
      if (found.trim().length === 0) {
        try {
          found = from === 'lasso' ? await device.lassoText() : await device.selectedText();
          failure = null;
        } catch (error) {
          failure = error;
        }
      }
      if (!alive) {
        return;
      }
      setLoading(false);
      if (found.trim().length > 0) {
        setText(found);
      } else if (failure) {
        setProblem('The selection could not be read: ' + errorMessage(failure));
      } else {
        setProblem(
          from === 'lasso'
            ? 'No text was recognised in the selection. You can type it instead.'
            : 'No text is selected. You can type it instead.',
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [device, props.from, props.pending]);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await session.capture(text, source, {format, target});
      setSaved(result);
      changed();
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setBusy(false);
  };

  if (saved) {
    return (
      <Screen title="Captured" onBack={nav.back}>
        <Notice title={'Added to ' + saved.path}>
          <T>{saved.entry}</T>
        </Notice>
        <T small>It reaches Obsidian with the next sync.</T>
        <Gap />
        <Button label="Back to my notebook" kind="primary" onPress={nav.close} testID="capture-close" />
        <Gap size={1} />
        <Button label="Sync now" onPress={() => nav.replace({name: 'sync'})} />
        <Gap size={1} />
        <Button label="Open the note" onPress={() => nav.replace({name: 'reader', path: saved.path})} />
        <Gap size={1} />
        <Button
          label="Capture something else"
          onPress={() => {
            setSaved(null);
            setText('');
          }}
        />
      </Screen>
    );
  }

  const settings = {...session.settings.capture, format, target};
  return (
    <Screen title="Quick capture" onBack={nav.back}>
      {loading ? <T>Reading the selection...</T> : null}
      {problem ? <Notice>{problem}</Notice> : null}
      <T bold>Text</T>
      <TextInput
        testID="capture-text"
        accessibilityLabel="Text to capture"
        value={text}
        onChangeText={setText}
        multiline
        placeholder="Write or paste here"
        placeholderTextColor={faint}
        underlineColorAndroid="transparent"
        style={{
          minHeight: 200,
          borderWidth: 2,
          borderColor: ink,
          borderRadius: 6,
          padding: space * 1.5,
          color: ink,
          backgroundColor: paper,
          fontSize: font.body,
          textAlignVertical: 'top',
        }}
      />
      <Choice
        label="As"
        value={format}
        onChange={setFormat}
        options={[
          {value: 'bullet', label: 'Bullet'},
          {value: 'task', label: 'Task'},
          {value: 'quote', label: 'Quote'},
        ]}
      />
      <Choice
        label="Into"
        value={target}
        onChange={setTarget}
        options={[
          {value: 'inbox', label: 'Inbox note'},
          {value: 'daily', label: "Today's note"},
        ]}
      />
      <T small>
        {'Goes to ' + captureTargetPath(settings, device.now()) + (source ? ' \u00b7 from ' + source.name : '')}
      </T>
      <Gap />
      <View style={styles.row}>
        <Button
          label="Add to the vault"
          kind="primary"
          disabled={busy || loading || text.trim().length === 0}
          onPress={save}
          style={{flex: 1}}
          testID="capture-save"
        />
      </View>
    </Screen>
  );
}
