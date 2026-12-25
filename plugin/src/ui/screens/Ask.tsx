import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Text} from 'react-native';
import {messageOf, runAsk, type AskDevice, type AskState} from '../../ask/askFlow';
import type {Selection} from '../../ask/assistant';
import type {Placement} from '../../ask/placement';
import {useApp} from '../context';
import {Button, Gap, Notice, Screen, T} from '../kit';
import {styles} from '../theme';

/** Answers one lassoed question; every button press opens a new one of these. */
export function Ask(props: {selection?: Promise<Selection>}) {
  const {session, device, nav, changed} = useApp();
  const {assistant} = device;
  const [state, setState] = useState<AskState>({step: 'reading'});
  const run = useRef(0);
  const early = props.selection;

  const tools = useMemo<AskDevice>(
    () => ({
      hasKey: async () => {
        const settings = await assistant.loadSettings();
        return settings[settings.provider].hasKey;
      },
      requirePermissions: () => assistant.requirePermissions(),
      // Read when the button was pressed; again if that was before it was allowed.
      readSelection: async () => {
        try {
          return early ? await early : await assistant.readSelection();
        } catch {
          return assistant.readSelection();
        }
      },
      ask: image => assistant.ask(image),
      countLines: (text, fontSize, width) => assistant.countLines(text, fontSize, width),
      saveToObsidian: (selection, exchange) => session.saveAnswer(selection, exchange),
      isStillOpen: selection => assistant.isStillOpen(selection),
      insert: (text, place) => assistant.insert(text, place),
    }),
    [assistant, early, session],
  );

  const start = useCallback(() => {
    const id = ++run.current;
    runAsk(tools, setState, () => run.current !== id);
  }, [tools]);

  const stop = useCallback(() => {
    run.current++;
    try {
      assistant.cancel();
    } catch {
      // Without the native module nothing is running.
    }
  }, [assistant]);

  useEffect(() => {
    start();
    return stop;
  }, [start, stop]);

  /** Back to the notebook. This screen must not be there the next time. */
  const leave = useCallback(() => {
    nav.close();
    nav.back();
  }, [nav]);

  useEffect(() => {
    if (state.step === 'done' && !state.problem) {
      if (state.saved) {
        device.toast('Saved to Obsidian');
      }
      changed();
      leave();
    }
  }, [state, device, changed, leave]);

  const insertAnyway = async (text: string, place: Placement) => {
    try {
      await assistant.insert(text, place);
      setState({step: 'done'});
    } catch (error) {
      setState({step: 'answer', text, note: messageOf(error), retryPlacement: place});
    }
  };

  const close = <Button label="Close" compact onPress={leave} />;
  const settings = () => nav.replace({name: 'settings', section: 'claude'});

  switch (state.step) {
    case 'reading':
    case 'thinking':
      return (
        <Screen title="Ask Claude">
          <T>{state.step === 'reading' ? 'Reading your selection...' : 'Working on the answer...'}</T>
          <Gap />
          <Button label="Cancel" onPress={leave} />
        </Screen>
      );
    case 'done':
      return (
        <Screen title="Ask Claude" right={close}>
          <T>The answer is on the page.</T>
          {state.problem ? (
            <Notice warn title="Not saved to Obsidian">
              {state.problem}
            </Notice>
          ) : null}
        </Screen>
      );
    case 'needsKey':
      return (
        <Screen title="Ask Claude" right={close}>
          <Notice title="One step to go">
            <T>Add an API key for Anthropic or OpenRouter first.</T>
            <Gap size={1} />
            <Button label="Add an API key" kind="primary" onPress={settings} />
          </Notice>
        </Screen>
      );
    case 'failed':
      return (
        <Screen title="Ask Claude" right={close}>
          <Notice warn title="No answer">
            {state.message}
          </Notice>
          <Gap size={1} />
          <Button label="Try again" kind="primary" onPress={start} />
          <Gap size={1} />
          <Button label="Settings" onPress={settings} />
        </Screen>
      );
    case 'answer': {
      const {text, note, retryPlacement} = state;
      return (
        <Screen
          title="Answer"
          right={close}
          footer={
            retryPlacement ? (
              <Button label="Put it on the page anyway" onPress={() => insertAnyway(text, retryPlacement)} />
            ) : null
          }>
          <Notice>{note}</Notice>
          <Gap size={1} />
          <Text selectable style={styles.text}>
            {text}
          </Text>
        </Screen>
      );
    }
  }
}
