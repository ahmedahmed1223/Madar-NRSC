import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCopilotCaller } from '../../src/services/copilot';
import { ApiError, apiFetch } from '../../src/services/http';

vi.mock('../../src/services/http', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/http')>(),
  apiFetch: vi.fn(),
}));

const serverKey = '1796987000000.00000000-0000-4000-8000-000000000001';
const nextKey = '1796987001000.00000000-0000-4000-8000-000000000002';
const payload = { mode: 'IDEAS', content: 'مادة اختبار' };

describe('AI request idempotency', () => {
  afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

  it('uses a server-issued key even when the device clock is ahead', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2028-01-01T12:00:00Z'));
    vi.mocked(apiFetch).mockResolvedValueOnce({ data: { key: serverKey } }).mockResolvedValueOnce({ data: 'idea' });
    await expect(createCopilotCaller()(payload, new AbortController().signal)).resolves.toEqual({ data: 'idea' });
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/v1/ai/request-key', expect.objectContaining({ cache: 'no-store' }));
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/v1/ai/copilot', expect.objectContaining({
      headers: expect.objectContaining({ 'Idempotency-Key': serverKey }),
    }));
  });

  it('reuses a key after delivery is uncertain and issues a new one on explicit retry after expiration', async () => {
    const caller = createCopilotCaller();
    const signal = new AbortController().signal;
    vi.mocked(apiFetch).mockResolvedValueOnce({ data: { key: serverKey } })
      .mockRejectedValueOnce(new TypeError('network response lost'))
      .mockRejectedValueOnce(new ApiError(409, 'Expired', 'AI_REQUEST_KEY_EXPIRED'))
      .mockResolvedValueOnce({ data: { key: nextKey } })
      .mockResolvedValueOnce({ data: 'idea' });
    await expect(caller(payload, signal)).rejects.toThrow('network response lost');
    await expect(caller(payload, signal)).rejects.toMatchObject({ code: 'AI_REQUEST_KEY_EXPIRED' });
    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(apiFetch).toHaveBeenNthCalledWith(3, '/api/v1/ai/copilot', expect.objectContaining({
      headers: expect.objectContaining({ 'Idempotency-Key': serverKey }),
    }));
    await expect(caller(payload, signal)).resolves.toEqual({ data: 'idea' });
    expect(apiFetch).toHaveBeenNthCalledWith(5, '/api/v1/ai/copilot', expect.objectContaining({
      headers: expect.objectContaining({ 'Idempotency-Key': nextKey }),
    }));
  });
});
