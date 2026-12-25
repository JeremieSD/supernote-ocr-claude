import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ScrollView, Text, ToastAndroid, View} from 'react-native';
import {messageOf, runAsk, type AskDevice, type AskState} from './askFlow';
import {
  askModel,
  cancelRequest,
  countLines,
  loadSettings,
  pluginDir,
  saveToVault,
} from './native';
import {
  closePlugin,
  insertAnswer,
  isStillOpen,
  readSelection,
  requireAskPermissions,
} from './notebook';
import {vaultEntry} from './obsidian';
import type {Placement} from './placement';
import {Button, styles} from './ui';

const device: AskDevice = {
  hasKey: async () => {
    const settings = await loadSettings();
    return settings[settings.provider].hasKey;
  },
  requirePermissions: requireAskPermissions,
  readSelection: async () => readSelection(`${await pluginDir()}/lasso.png`),
  ask: async image => {
    const {provider, obsidian} = await loadSettings();
    return askModel(image, provider, obsidian.mode !== 'OFF');
  },
  countLines,
  saveToObsidian: async (selection, exchange) => {
    const {obsidian} = await loadSettings();
    const entry = vaultEntry(obsidian, selection, exchange, new Date());
    return entry && saveToVault(entry);
  },
  isStillOpen,
  insert: insertAnswer,
};

/** Runs once when shown; the parent remounts it for every button press. */
export function AskScreen(props: {onSettings: () => void}): React.JSX.Element {
  const [state, setState] = useState<AskState>({step: 'reading'});
  const run = useRef(0);

  const start = useCallback(() => {
    const id = ++run.current;
    runAsk(device, setState, () => run.current !== id);
  }, []);

  const stop = useCallback(() => {
    run.current++;
    try {
      cancelRequest();
    } catch {
      // Without the native module nothing is running.
    }
  }, []);

  useEffect(() => {
    start();
    return stop;
  }, [start, stop]);

  useEffect(() => {
    if (state.step === 'done' && !state.problem) {
      if (state.saved) {
        ToastAndroid.show('Saved to Obsidian', ToastAndroid.SHORT);
      }
      closePlugin();
    }
  }, [state]);

  const close = () => {
    stop();
    closePlugin();
  };

  const insertAnyway = async (text: string, place: Placement) => {
    try {
      await insertAnswer(text, place);
      setState({step: 'done'});
    } catch (error) {
      setState({
        step: 'answer',
        text,
        note: messageOf(error),
        retryPlacement: place,
      });
    }
  };

  switch (state.step) {
    case 'reading':
    case 'thinking':
      return (
        <View style={[styles.screen, styles.center]}>
          <Text style={styles.title}>
            {state.step === 'reading'
              ? 'Reading your selection…'
              : 'Working on the answer…'}
          </Text>
          <View style={styles.heading}>
            <Button label="Cancel" onPress={close} />
          </View>
        </View>
      );
    case 'done':
      return (
        <View style={[styles.screen, styles.center]}>
          <Text style={styles.title}>The answer is on the page.</Text>
          {state.problem && (
            <Text style={[styles.body, styles.gapAbove]}>
              It was not saved to Obsidian: {state.problem}
            </Text>
          )}
          <View style={styles.heading}>
            <Button label="Close" onPress={close} />
          </View>
        </View>
      );
    case 'needsKey':
      return (
        <Message title="Add an API key first" onClose={close}>
          <Button primary label="Open settings" onPress={props.onSettings} />
        </Message>
      );
    case 'failed':
      return (
        <Message title="No answer" text={state.message} onClose={close}>
          <Button primary label="Try again" onPress={start} />
          <Button label="Settings" onPress={props.onSettings} />
        </Message>
      );
    case 'answer': {
      const {text, note, retryPlacement} = state;
      return (
        <Message title="Answer" note={note} text={text} onClose={close}>
          {retryPlacement && (
            <Button
              primary
              label="Put it on the page anyway"
              onPress={() => insertAnyway(text, retryPlacement)}
            />
          )}
        </Message>
      );
    }
  }
}

function Message(props: {
  title: string;
  note?: string;
  text?: string;
  onClose: () => void;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>{props.title}</Text>
      <View style={styles.rule} />
      {props.note && (
        <Text style={[styles.body, styles.gapAbove]}>{props.note}</Text>
      )}
      <ScrollView style={styles.scroll}>
        <Text selectable style={styles.body}>
          {props.text}
        </Text>
      </ScrollView>
      <View style={styles.row}>
        {props.children}
        <Button label="Close" onPress={props.onClose} />
      </View>
    </View>
  );
}
