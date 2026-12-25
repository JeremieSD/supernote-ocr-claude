import type {AiSettings, AiSettingsChanges, Answer, Assistant, Selection} from '../ask/assistant';
import type {Provider} from '../ask/models';
import type {Placement} from '../ask/placement';

/** An AI provider and an open notebook page that exist only in memory. */
export class FakeAssistant implements Assistant {
  settings: AiSettings = {
    provider: 'ANTHROPIC',
    ANTHROPIC: {hasKey: true, model: null},
    OPENROUTER: {hasKey: false, model: null},
  };
  keyFiles: Provider[] = [];
  selection: Selection = {
    notePath: '/storage/emulated/0/Note/Meeting.note',
    page: 0,
    pageSize: {width: 1920, height: 2560},
    rect: {left: 200, top: 300, right: 1500, bottom: 500},
    occupied: [],
    image: '/data/plugin/lasso.png',
  };
  reply: Answer = {
    text: '<question>What is 6 x 7?</question>\nIt is 42.',
    stopReason: 'end_turn',
    refusal: null,
  };
  /** Set to make a request fail. */
  failure: Error | null = null;
  stillOpen = true;
  readonly inserted: Array<{text: string; place: Placement}> = [];
  cancelled = 0;

  async loadSettings(): Promise<AiSettings> {
    return this.settings;
  }

  async saveSettings({provider, model, key}: AiSettingsChanges): Promise<AiSettings> {
    const chosen = provider ?? this.settings.provider;
    const current = this.settings[chosen];
    this.settings = {
      ...this.settings,
      provider: chosen,
      [chosen]: {
        hasKey: key === undefined ? current.hasKey : key.length > 0,
        model: model ?? current.model,
      },
    };
    return this.settings;
  }

  async importKeys(): Promise<AiSettings & {imported: Provider[]}> {
    for (const provider of this.keyFiles) {
      await this.saveSettings({provider, key: 'imported'});
    }
    return {...this.settings, imported: this.keyFiles};
  }

  async testKey(provider: Provider): Promise<string | null> {
    return this.settings[provider].hasKey ? null : 'No API key saved.';
  }

  async requirePermissions(): Promise<void> {}

  async readSelection(): Promise<Selection> {
    return this.selection;
  }

  async ask(): Promise<Answer> {
    if (this.failure) {
      throw this.failure;
    }
    return this.reply;
  }

  cancel(): void {
    this.cancelled++;
  }

  async countLines(text: string, fontSize: number, width: number): Promise<number> {
    return Math.max(1, Math.ceil((text.length * fontSize * 0.5) / width));
  }

  async isStillOpen(): Promise<boolean> {
    return this.stillOpen;
  }

  async insert(text: string, place: Placement): Promise<void> {
    this.inserted.push({text, place});
  }
}
