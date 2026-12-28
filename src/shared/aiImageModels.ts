export const aiImageReferenceBytes = 2 * 1024 * 1024;
export const aiImageReferenceChars = 'data:image/jpeg;base64,'.length + 4 * Math.ceil(aiImageReferenceBytes / 3);
export const aiImageOutputBytes = 8 * 1024 * 1024;
export const aiImagePromptLimit = 2_000;

// Stable image IDs only. The same routes must accept both text and a reference
// image, plus 1:1, 4:5 and 9:16 in OpenRouter's /api/v1/images/models catalog.
const openai = [
  { provider: 'openai', model: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
  { provider: 'openai', model: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  { provider: 'openai', model: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare' },
  { provider: 'openai', model: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst' },
  { provider: 'openai', model: 'gpt-image-2', label: 'GPT Image 2 · حتى 10 فبراير 2027' },
] as const;
const gemini = [
  { provider: 'gemini', model: 'gemini-nano-banana-3', label: 'Nano Banana 3' },
  { provider: 'gemini', model: 'gemini-3-pro-image', label: 'Nano Banana Pro' },
  { provider: 'gemini', model: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1' },
  { provider: 'gemini', model: 'gemini-3.1-flash-image', label: 'Nano Banana 2' },
  { provider: 'gemini', model: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite' },
  { provider: 'gemini', model: 'gemini-2.5-flash-image', label: 'Nano Banana · حتى 15 مارس 2027' },
] as const;

export const aiImageModels = [
  ...openai,
  ...gemini,
  ...openai.map(({ model, label }) => ({
    provider: 'openrouter', model: `openai/${model}`, label: 'OpenRouter · ' + label,
  } as const)),
  ...gemini.map(({ model, label }) => ({
    provider: 'openrouter', model: `google/${model}`, label: 'OpenRouter · ' + label,
  } as const)),
] as const;
