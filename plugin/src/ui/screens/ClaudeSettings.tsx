import React, {useEffect, useState} from 'react';
import {View} from 'react-native';
import type {AiSettings, AiSettingsChanges} from '../../ask/assistant';
import {MODELS, PROVIDERS, defaultModel, type Provider} from '../../ask/models';
import {errorMessage} from '../../core/sync/types';
import {useApp} from '../context';
import {Button, Choice, Field, Gap, Heading, Notice, Screen, T} from '../kit';
import {useSettings} from './Settings';

const nameOf = (provider: Provider) => PROVIDERS.find(p => p.id === provider)?.label ?? provider;

export function ClaudeSettings() {
  const {device, nav, changed} = useApp();
  const {assistant} = device;
  const [ai, setAi] = useState<AiSettings | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    assistant.loadSettings().then(
      loaded => alive && setAi(loaded),
      error => alive && setNote(errorMessage(error)),
    );
    return () => {
      alive = false;
    };
  }, [assistant]);

  /** Runs one action at a time and shows what came of it. */
  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    try {
      setNote(await action());
    } catch (error) {
      setNote(errorMessage(error));
    }
    setBusy(false);
  };

  const save = (changes: AiSettingsChanges, done: string | null = null) =>
    run(async () => {
      setAi(await assistant.saveSettings(changes));
      changed();
      return done;
    });

  const importFromFile = () =>
    run(async () => {
      const result = await assistant.importKeys();
      setAi(result);
      changed();
      return result.imported.length === 0
        ? 'No key file was found.'
        : `Imported the key for ${result.imported.map(nameOf).join(' and ')}. Delete the file now.`;
    });

  const test = (provider: Provider) =>
    run(async () => {
      setNote('Testing...');
      return (await assistant.testKey(provider)) ?? 'The API key works.';
    });

  return (
    <Screen title="Ask Claude" onBack={nav.back}>
      {note ? <Notice>{note}</Notice> : null}
      {ai ? renderProvider(ai) : null}
      <SavingAnswers />
    </Screen>
  );

  function renderProvider(settings: AiSettings) {
    const {provider} = settings;
    const {hasKey, model} = settings[provider];
    const chosen = model || defaultModel(provider);
    const listed = MODELS[provider].map(m => ({value: m.id, label: m.label}));
    const models = listed.some(m => m.value === chosen) ? listed : listed.concat({value: chosen, label: chosen});
    return (
      <View>
        <Choice
          label="AI provider"
          value={provider}
          onChange={value => save({provider: value})}
          options={PROVIDERS.map(p => ({value: p.id, label: p.label}))}
        />
        <Field
          key={provider + hasKey}
          label={nameOf(provider) + ' API key'}
          value=""
          secret
          placeholder={hasKey ? '(a key is saved)' : ''}
          onCommit={key => (key.trim() ? save({key}, 'The API key is saved.') : undefined)}
        />
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
          <Button label="Import from a file" compact disabled={busy} onPress={importFromFile} />
          <Button label="Test the key" compact disabled={busy || !hasKey} onPress={() => test(provider)} />
          <Button
            label="Remove the key"
            compact
            disabled={busy || !hasKey}
            onPress={() => save({key: ''}, 'The API key is removed.')}
          />
        </View>
        <Gap size={1} />
        <T small>
          To avoid typing, put a text file with only the key in the Document folder over USB. Name it claude_api_key.txt
          or openrouter_api_key.txt. If your Supernote syncs to a cloud, turn that off first, and delete the file
          afterwards.
        </T>
        <Choice label="Model" value={chosen} onChange={value => save({model: value})} options={models} />
        <Field
          key={'model' + chosen}
          label="Other model"
          value=""
          hint="The exact ID of a model that can read images."
          onCommit={id => (id.trim() ? save({model: id}, 'The model is saved.') : undefined)}
        />
      </View>
    );
  }
}

function SavingAnswers() {
  const {settings, update, problem} = useSettings();
  const {answers, capture} = settings;
  return (
    <View>
      <Heading>Answers in Obsidian</Heading>
      {problem ? <Notice warn>{problem}</Notice> : null}
      <Choice
        label="Keep each question and answer"
        value={answers.save}
        onChange={value =>
          update(d => {
            d.answers.save = value;
          })
        }
        options={[
          {value: 'note', label: 'In a new note'},
          {value: 'daily', label: 'In the daily note'},
          {value: 'off', label: 'Only on the page'},
        ]}
      />
      {answers.save === 'off' ? null : (
        <Field
          label={answers.save === 'daily' ? 'Folder for the pictures' : 'Folder for the notes and pictures'}
          value={answers.folder}
          onCommit={text =>
            update(d => {
              d.answers.folder = text;
            })
          }
        />
      )}
      {answers.save === 'daily' ? (
        <Field
          label="Folder of the daily notes"
          value={capture.dailyFolder}
          placeholder="(top of the vault)"
          hint="Quick capture uses the same folder."
          onCommit={text =>
            update(d => {
              d.capture.dailyFolder = text;
            })
          }
        />
      ) : null}
      {answers.save === 'off' ? null : <T small>They reach your other devices with the next sync.</T>}
    </View>
  );
}
