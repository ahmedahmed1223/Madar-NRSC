import {
  aiImageModels, aiImageOutputBytes, aiImagePromptLimit, aiImageReferenceBytes, aiImageReferenceChars,
} from '../shared/aiImageModels';

export function supportedImageModel(provider: string, model: string): boolean {
  return aiImageModels.some(item => item.provider === provider && item.model === model);
}

type ImageRequest = {
  provider: string;
  model: string;
  apiKey: string;
  prompt: string;
  reference?: string;
  aspect: '1:1' | '4:5' | '9:16';
  signal: AbortSignal;
};

const sizes = { '1:1': '1024x1024', '4:5': '1024x1280', '9:16': '864x1536' };
const jsonLimit = 12 * 1024 * 1024;
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const withinBounds = (width: number, height: number) =>
  width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16_777_216;

// Check the frame dimensions without decoding pixels. Accept baseline, extended
// sequential and progressive JPEG, skipping variable-length metadata segments.
function jpegFrame(bytes: Buffer) {
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    const size = bytes.readUInt16BE(at + 2);
    if (size < 2 || at + size + 2 > bytes.length || marker === 0xda) return false;
    if (marker >= 0xc0 && marker <= 0xc2) {
      return size >= 8 && withinBounds(bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5));
    }
    at += size + 2;
  }
  return false;
}

function imageType(data: unknown, limit: number) {
  if (typeof data !== 'string' || data.length > Math.ceil(limit / 3) * 4 || data.length % 4) return;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== data) return;
  if (bytes.length >= 57 && bytes.subarray(0, 16).equals(pngHeader) && bytes.subarray(-12).equals(pngEnd) &&
      withinBounds(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return 'image/png';
  if (jpegFrame(bytes)) return 'image/jpeg';
}

function readReference(value: string) {
  if (typeof value !== 'string' || value.length > aiImageReferenceChars) return;
  const prefix = /^data:(image\/(?:png|jpeg));base64,/.exec(value);
  if (!prefix) return;
  const data = value.slice(prefix[0].length);
  const mimeType = imageType(data, aiImageReferenceBytes);
  if (mimeType && mimeType === prefix[1]) return { mimeType, data };
}

export function isImageReference(value: string): boolean {
  return !!readReference(value);
}

function buildRequest({ provider, model, aspect, prompt, reference }: ImageRequest) {
  const photo = reference === undefined ? undefined : readReference(reference);
  if (reference !== undefined && !photo) throw new Error('الصورة المرجعية غير صالحة.');
  if (provider === 'gemini') {
    return {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }, ...(photo ? [{ inlineData: photo }] : [])] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } },
      },
    };
  }
  if (provider === 'openrouter') {
    return {
      url: 'https://openrouter.ai/api/v1/images',
      body: {
        model, prompt, aspect_ratio: aspect, n: 1, response_format: 'b64_json',
        ...(model.startsWith('openai/') && { quality: 'medium', output_format: 'png' }),
        ...(photo && { input_references: [{ type: 'image_url', image_url: { url: reference } }] }),
      },
    };
  }
  return {
    url: 'https://api.openai.com/v1/images/' + (photo ? 'edits' : 'generations'),
    body: {
      model, prompt, size: sizes[aspect], n: 1, quality: 'medium', output_format: 'png',
      ...(photo && { images: [{ image_url: reference }], store: false }),
    },
  };
}

type ImageResponse = {
  error?: unknown;
  data?: { b64_json?: string; media_type?: string }[];
  promptFeedback?: { blockReason?: string };
  candidates?: {
    finishReason?: string;
    content?: { parts?: { thought?: boolean; inlineData?: { mimeType: string; data: string } }[] };
  }[];
};

async function readResponse(response: Response, signal: AbortSignal): Promise<ImageResponse> {
  if (response.status !== 200 || response.redirected || !response.body ||
      Number(response.headers.get('content-length')) > jsonLimit ||
      !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => {});
    throw new Error();
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > jsonLimit) throw new Error();
      text += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    return JSON.parse(text + decoder.decode());
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function outputImage(result: ImageResponse, provider: string) {
  if (result.error || result.promptFeedback?.blockReason) throw new Error();
  let data: string | undefined;
  let declaredType: string | undefined;
  if (provider === 'gemini') {
    const candidate = result.candidates?.[0];
    if (candidate?.finishReason !== 'STOP') throw new Error();
    const inline = candidate.content?.parts?.find(part => !part.thought && part.inlineData)?.inlineData;
    if (!inline?.mimeType) throw new Error();
    data = inline.data;
    declaredType = inline.mimeType;
  } else {
    if (!Array.isArray(result.data) || result.data.length !== 1) throw new Error();
    data = result.data[0].b64_json;
    declaredType = result.data[0].media_type;
  }
  const mimeType = imageType(data, aiImageOutputBytes);
  if (!mimeType || (declaredType !== undefined && declaredType !== mimeType)) throw new Error();
  return 'data:' + mimeType + ';base64,' + data;
}

export async function generateImage(input: ImageRequest): Promise<string> {
  const { provider, model, apiKey, prompt, aspect, signal } = input;
  if (!supportedImageModel(provider, model) || !Object.hasOwn(sizes, aspect) ||
      !apiKey?.trim() || !prompt?.trim() || prompt.length > aiImagePromptLimit) {
    throw new Error('طلب توليد الصورة غير صالح.');
  }
  signal.throwIfAborted();
  const { url, body } = buildRequest(input);
  try {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal,
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json',
        ...(provider === 'gemini' ? { 'x-goog-api-key': apiKey } : { Authorization: 'Bearer ' + apiKey }),
      },
      body: JSON.stringify(body),
    });
    return outputImage(await readResponse(response, signal), provider);
  } catch {
    // Fetch and JSON errors can contain private provider headers or body text.
    signal.throwIfAborted();
    throw new Error('لم يقدّم مزوّد الصور صورة صالحة.');
  }
}
