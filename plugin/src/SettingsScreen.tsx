import React, {useEffect, useState} from 'react';
import {ScrollView, Text, TextInput, View} from 'react-native';
import {messageOf} from './askFlow';
import {defaultModel, MODELS, PROVIDERS, type Provider} from './models';
import {
  findVaults,
  importKeys,
  loadSettings,
  saveSettings,
  testKey,
  type ObsidianMode,
  type Settings,
} from './native';
import {
  closePlugin,
  requireFileReading,
  requireFileWriting,
  requireInternet,
} from './notebook';
import {Button, Option, styles} from './ui';

const nameOf = (provider: Provider) =>
  PROVIDERS.find(p => p.id === provider)?.label ?? provider;

const OBSIDIAN_MODES: {id: ObsidianMode; label: string}[] = [
  {id: 'OFF', label: "Don't save answers"},
  {id: 'NOTE', label: 'A new note for each answer'},
  {id: 'DAILY', label: "Add to today's daily note"},
];

/** Every change is saved right away; there is no save button to forget. */
export function SettingsScreen(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [key, setKey] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [vault, setVault] = useState('');
  const [dailyFolder, setDailyFolder] = useState('');
  const [foundVaults, setFoundVaults] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  /** Runs one action at a time and shows its outcome. */
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    try {
      setStatus(await action());
    } catch (error) {
      setStatus(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    loadSettings().then(setSettings, error => setStatus(messageOf(error)));
  }, []);

  const save = (changes: Parameters<typeof saveSettings>[0], done: string) =>
    run(async () => {
      setSettings(await saveSettings(changes));
      return done;
    });

  const saveKey = async () => {
    await save({key}, 'API key saved.');
    setKey('');
  };

  const importFromFile = () =>
    run(async () => {
      await requireFileReading();
      const result = await importKeys();
      setSettings(result);
      return result.imported.length === 0
        ? 'No key file found.'
        : `Imported: ${result.imported.map(nameOf).join(', ')}. ` +
            'You can delete the file now.';
    });

  const check = (provider: Provider) =>
    run(async () => {
      setStatus('Checking…');
      await requireInternet();
      return (await testKey(provider)) ?? 'The API key works.';
    });

  const chooseObsidianMode = (obsidianMode: ObsidianMode) =>
    run(async () => {
      if (obsidianMode !== 'OFF') {
        await requireFileWriting();
      }
      setSettings(await saveSettings({obsidianMode}));
      return '';
    });

  const chooseVault = async (path: string) => {
    await save({vault: path}, 'Vault folder saved.');
    setVault('');
  };

  const searchVaults = () =>
    run(async () => {
      setStatus('Looking…');
      await requireFileReading();
      const found = await findVaults();
      setFoundVaults(found);
      return found.length > 0
        ? 'Choose your vault below.'
        : 'No vault found that was opened in Obsidian on this Supernote.';
    });

  return (
    <View style={styles.screen}>
      <View style={[styles.row, styles.spread]}>
        <Text style={styles.title}>Ask Claude settings</Text>
        <Button label="Close" onPress={closePlugin} />
      </View>
      <View style={styles.rule} />
      <Text style={[styles.body, styles.gapAbove]}>{status}</Text>
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
        {settings && renderFields(settings)}
      </ScrollView>
    </View>
  );

  function renderFields(current: Settings) {
    const {provider} = current;
    const {hasKey, model} = current[provider];
    const chosen = model || defaultModel(provider);
    const isListed = MODELS[provider].some(m => m.id === chosen);
    return (
      <>
        <Text style={styles.heading}>Provider</Text>
        {PROVIDERS.map(p => (
          <Option
            key={p.id}
            label={p.label}
            selected={p.id === provider}
            onPress={() => save({provider: p.id}, '')}
          />
        ))}

        <Text style={styles.heading}>{nameOf(provider)} API key</Text>
        <Text style={styles.body}>
          {hasKey ? 'A key is saved.' : 'No key saved yet.'}
        </Text>
        <TextInput
          accessibilityLabel="API key"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setKey}
          placeholder="Paste or type a key"
          placeholderTextColor="#666666"
          secureTextEntry
          style={[styles.input, styles.gapAbove]}
          value={key}
        />
        <View style={styles.row}>
          <Button
            primary
            disabled={busy || !key.trim()}
            label="Save key"
            onPress={saveKey}
          />
          <Button
            disabled={busy}
            label="Import from file"
            onPress={importFromFile}
          />
          <Button
            disabled={busy || !hasKey}
            label="Test key"
            onPress={() => check(provider)}
          />
          <Button
            disabled={busy || !hasKey}
            label="Remove key"
            onPress={() => save({key: ''}, 'API key removed.')}
          />
        </View>
        <Text style={[styles.body, styles.gapAbove]}>
          To avoid typing, copy a text file with only the key to the MyStyle
          folder. Name it claude_api_key.txt or openrouter_api_key.txt. That
          folder can sync to your cloud storage, so turn sync off first and
          delete the file afterwards.
        </Text>

        <Text style={styles.heading}>Model</Text>
        {MODELS[provider].map(m => (
          <Option
            key={m.id}
            label={m.label}
            selected={m.id === chosen}
            onPress={() => save({model: m.id}, '')}
          />
        ))}
        {!isListed && (
          <Option label={chosen} selected onPress={() => undefined} />
        )}
        <TextInput
          accessibilityLabel="Other model"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setCustomModel}
          placeholder="Other model ID (must read images)"
          placeholderTextColor="#666666"
          style={[styles.input, styles.gapAbove]}
          value={customModel}
        />
        <View style={styles.row}>
          <Button
            disabled={busy || !customModel.trim()}
            label="Use this model"
            onPress={() => save({model: customModel}, 'Model saved.')}
          />
        </View>

        <Text style={styles.heading}>Obsidian</Text>
        {OBSIDIAN_MODES.map(m => (
          <Option
            key={m.id}
            label={m.label}
            selected={m.id === current.obsidian.mode}
            onPress={() => chooseObsidianMode(m.id)}
          />
        ))}
        {current.obsidian.mode !== 'OFF' && renderVault(current)}
      </>
    );
  }

  function renderVault({obsidian}: Settings) {
    return (
      <>
        <Text style={[styles.body, styles.gapAbove]}>
          Vault folder on this Supernote: {obsidian.vault}
        </Text>
        {foundVaults.map(path => (
          <Option
            key={path}
            label={path}
            selected={path === obsidian.vault}
            onPress={() => chooseVault(path)}
          />
        ))}
        <TextInput
          accessibilityLabel="Vault folder"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setVault}
          placeholder="Other folder, such as Document/My vault"
          placeholderTextColor="#666666"
          style={[styles.input, styles.gapAbove]}
          value={vault}
        />
        <View style={styles.row}>
          <Button
            disabled={busy || !vault.trim()}
            label="Use this folder"
            onPress={() => chooseVault(vault)}
          />
          <Button
            disabled={busy}
            label="Find my vault"
            onPress={searchVaults}
          />
        </View>
        {obsidian.mode === 'DAILY' && (
          <>
            <Text style={[styles.body, styles.gapAbove]}>
              Daily notes folder in the vault: {obsidian.dailyFolder}
            </Text>
            <TextInput
              accessibilityLabel="Daily notes folder"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setDailyFolder}
              placeholder="Other daily notes folder"
              placeholderTextColor="#666666"
              style={[styles.input, styles.gapAbove]}
              value={dailyFolder}
            />
            <View style={styles.row}>
              <Button
                disabled={busy || !dailyFolder.trim()}
                label="Use for daily notes"
                onPress={async () => {
                  await save({dailyFolder}, 'Daily notes folder saved.');
                  setDailyFolder('');
                }}
              />
            </View>
          </>
        )}
        <Text style={[styles.body, styles.gapAbove]}>
          Each note holds your question, the answer and a picture of what you
          selected. The plugin only adds to this folder. Getting it to your
          other devices is up to Obsidian or your sync.
        </Text>
      </>
    );
  }
}
