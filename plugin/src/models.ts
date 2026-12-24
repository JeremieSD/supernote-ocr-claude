export type Provider = 'ANTHROPIC' | 'OPENROUTER';

type Model = {id: string; label: string};

/** Models that can read images. The first one is the default. */
export const MODELS: Record<Provider, Model[]> = {
  ANTHROPIC: [
    {id: 'claude-opus-5-6', label: 'Claude Opus 5.6'},
    {id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (cheaper)'},
    {id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)'},
  ],
  OPENROUTER: [
    {id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5'},
    {id: 'qwen/qwen3.7-flash', label: 'Qwen 3.7 Flash (cheapest)'},
    {id: 'openai/gpt-6-luna', label: 'GPT-6 Luna'},
    {
      id: 'google/gemini-3.5-flash-lite',
      label: 'Gemini 3.5 Flash Lite',
    },
    {id: 'anthropic/claude-sonnet-5.6', label: 'Claude Sonnet 5.6'},
  ],
};

export const PROVIDERS: {id: Provider; label: string}[] = [
  {id: 'ANTHROPIC', label: 'Anthropic'},
  {id: 'OPENROUTER', label: 'OpenRouter'},
];

export const defaultModel = (provider: Provider): string =>
  MODELS[provider][0].id;
