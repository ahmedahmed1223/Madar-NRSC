import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiImageModels } from '../../src/shared/aiImageModels';
import { generateImage, isImageReference, supportedImageModel } from '../../src/server/aiImageAdapter';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image = 'data:image/png;base64,' + png;
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8APv/Z';
const photo = 'data:image/jpeg;base64,' + jpeg;
const request = {
  provider: 'openai', model: 'gpt-image-2.6-flare', apiKey: 'test-secret', prompt: 'رسم لمعالم المدينة',
  aspect: '4:5' as const, signal: new AbortController().signal,
};
const send = vi.fn<typeof fetch>();
beforeEach(() => {
  send.mockReset();
  vi.stubGlobal('fetch', send);
});
afterEach(() => vi.unstubAllGlobals());

describe('image generation routes', () => {
  it('allows only known image model and provider pairs, with a unique choice per route', () => {
    expect(supportedImageModel('openai', 'gpt-image-2.6-sunburst')).toBe(true);
    expect(supportedImageModel('gemini', 'gemini-3-pro-image')).toBe(true);
    expect(supportedImageModel('gemini', 'gemini-nano-banana-3')).toBe(true);
    expect(supportedImageModel('openrouter', 'google/gemini-3.1-flash-image')).toBe(true);
    expect(supportedImageModel('openai', 'gpt-image-1')).toBe(false);
    expect(supportedImageModel('openai', 'gpt-5')).toBe(false);
    expect(supportedImageModel('openrouter', 'gemini-3-pro-image')).toBe(false);
    expect(supportedImageModel('gemini', 'gemini-3-pro-image-preview')).toBe(false);
    expect(supportedImageModel('custom', 'gpt-image-2.6-flare')).toBe(false);
    expect(new Set(aiImageModels.map(item => item.provider + ':' + item.model)).size).toBe(aiImageModels.length);
  });

  it('sends only the text and requested image options to OpenAI, with no extra calls', async () => {
    send.mockResolvedValue(Response.json({ data: [{ b64_json: png }] }));
    await expect(generateImage(request)).resolves.toBe(image);
    expect(send).toHaveBeenCalledOnce();
    const [url, init = {}] = send.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error', signal: request.signal });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-secret');
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: request.prompt, model: request.model, n: 1, quality: 'medium', size: '1024x1280', output_format: 'png',
    });
  });

  it('uses an inline edit with storage disabled when a photo is present', async () => {
    send.mockResolvedValue(Response.json({ data: [{ b64_json: png }] }));
    expect(await generateImage({ ...request, reference: photo, aspect: '9:16' })).toBe(image);
    const [url, init = {}] = send.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/edits');
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: request.prompt, model: request.model, images: [{ image_url: photo }], store: false,
      n: 1, quality: 'medium', size: '864x1536', output_format: 'png',
    });
  });

  it('asks Nano Banana Pro for an image at the requested aspect and skips reasoning parts', async () => {
    send.mockResolvedValue(Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { thought: true, inlineData: { mimeType: 'image/png', data: png } },
      { text: 'provider comment' },
      { inlineData: { mimeType: 'image/jpeg', data: jpeg } },
    ] } }] }));
    const model = 'gemini-3-pro-image';
    expect(await generateImage({ ...request, provider: 'gemini', model, reference: image, aspect: '1:1' })).toBe(photo);
    const [url, init = {}] = send.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image:generateContent');
    const headers = new Headers(init.headers);
    expect(headers.get('x-goog-api-key')).toBe('test-secret');
    expect(headers.has('authorization')).toBe(false);
    expect(JSON.parse(String(init.body))).toEqual({
      contents: [{ role: 'user', parts: [{ text: request.prompt }, { inlineData: { mimeType: 'image/png', data: png } }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1' } },
    });
  });

  it('uses the dedicated OpenRouter images endpoint with inline-only input and output', async () => {
    send.mockResolvedValue(Response.json({ data: [{ b64_json: png, media_type: 'image/png' }] }));
    const model = 'google/gemini-nano-banana-3';
    expect(await generateImage({ ...request, provider: 'openrouter', model, reference: photo })).toBe(image);
    const [url, init = {}] = send.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/images');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-secret');
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: request.prompt, model, n: 1, aspect_ratio: '4:5', response_format: 'b64_json',
      input_references: [{ type: 'image_url', image_url: { url: photo } }],
    });
  });
});

describe('image adapter safeguards', () => {
  it('rejects mismatched, oversized or malformed references and accepts inline JPEG and PNG', () => {
    expect(isImageReference(photo)).toBe(true);
    expect(isImageReference(image)).toBe(true);
    const giant = Buffer.from(png, 'base64');
    giant.writeUInt32BE(60_000, 16);
    for (const value of [
      'https://example.org/p.png', 'data:image/svg+xml;base64,' + png,
      'data:image/png;base64,' + jpeg, photo + '!', image.slice(0, -4),
      'data:image/png;base64,' + giant.toString('base64'), image + 'A'.repeat(2_796_204),
    ]) expect(isImageReference(value)).toBe(false);
  });

  it('rejects invalid input and cancelled requests before fetching', async () => {
    for (const invalid of [
      { provider: 'custom' }, { model: 'gemini-3-pro-image' }, { model: 'gpt-image-2/../models' },
      { prompt: '  ' }, { prompt: 'a'.repeat(2_001) }, { apiKey: '' }, { reference: '' },
      { reference: 'https://example.org/asset' }, { signal: AbortSignal.abort() },
    ]) await expect(generateImage({ ...request, ...invalid })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('never follows returned URLs or leaks raw errors, credentials or payloads', async () => {
    send.mockResolvedValueOnce(Response.json({ data: [{ url: 'https://example.org/output.png' }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: Buffer.from('<svg/>').toString('base64') }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: png, media_type: 'image/jpeg' }] }))
      .mockResolvedValueOnce(Response.json({ error: 'private' }, { status: 403 }))
      .mockResolvedValueOnce(new Response('private', { headers: { 'Content-Type': 'application/json' } }))
      .mockRejectedValueOnce(new Error('test-secret private'));
    for (let i = 0; i < 6; i++) {
      await expect(generateImage(request)).rejects.toThrow(/^((?!private|test-secret|example\.org).)+$/);
    }
    expect(send).toHaveBeenCalledTimes(6);
  });

  it('rejects blocked or unfinished Gemini candidates even if they contain image bytes', async () => {
    for (const finishReason of ['IMAGE_SAFETY', 'MAX_TOKENS']) {
      send.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason,
        content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }] }));
      await expect(generateImage({ ...request, provider: 'gemini', model: 'gemini-3-pro-image' })).rejects.toThrow();
    }
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('cancels an oversized stream even when content-length understates it', async () => {
    const cancel = vi.fn();
    let remaining = 14;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (remaining-- > 0) controller.enqueue(new Uint8Array(1024 * 1024));
        else controller.close();
      },
      cancel,
    });
    send.mockResolvedValue(new Response(stream, { headers: { 'content-type': 'application/json', 'content-length': '10' } }));
    await expect(generateImage(request)).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects a decoded image over 8 MiB even when its JSON fits the response budget', async () => {
    const bytes = Buffer.from(png, 'base64');
    const padded = Buffer.concat([bytes.subarray(0, -12), Buffer.alloc(8_388_609 - bytes.length), bytes.subarray(-12)]);
    send.mockResolvedValue(Response.json({ data: [{ b64_json: padded.toString('base64') }] }));
    await expect(generateImage(request)).rejects.toThrow();
  });

  it('stops reading when the caller aborts after the response begins', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull() { controller.abort(); },
      cancel,
    }, { highWaterMark: 0 });
    send.mockResolvedValue(new Response(stream, { headers: { 'content-type': 'application/json' } }));
    await expect(generateImage({ ...request, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
