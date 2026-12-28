import { describe, expect, it } from 'vitest';
import {
  initialValues, liveState, matchesTake, normalizeFeedback, stateData, transitionTarget, validControl,
} from '../../scripts/graphics-lab/operatorStates.mjs';

const tool = { id: 'score', name: 'النتيجة', fields: [
  { key: 'goals', type: 'integer', required: true, minimum: 0, maximum: 10 },
  { key: 'speed', type: 'number', minimum: 0.5, maximum: 2 },
  { key: 'mark', type: 'boolean' },
  { key: 'side', type: 'string', enum: ['home', 'away'], minLength: 1, maxLength: 8 },
  { key: 'note', type: 'string', minLength: 0, maxLength: 4 },
] };
const guest = { id: 'guest', slotId: 'strap', tools: [tool], fields: [
  { key: 'person', minLength: 1, maxLength: 12, required: true },
  { key: 'role', minLength: 0, maxLength: 16, required: false },
] };
const catalog = {
  slots: [{ id: 'strap', stateIds: ['guest', 'headline'] }, { id: 'ticker', stateIds: ['crawl'] }],
  states: [guest,
    { id: 'headline', slotId: 'strap', fields: [{ key: 'title', minLength: 1, maxLength: 32, required: true }] },
    { id: 'crawl', slotId: 'ticker', fields: [{ key: 'text', minLength: 1, maxLength: 32, required: true }] },
  ],
};
const design = { catalog };
const strap = { slotId: 'strap', stateId: 'guest', status: 'on' };
const ticker = { slotId: 'ticker', stateId: 'crawl', status: 'on' };
const off = { slotId: 'ticker', stateId: null, status: 'off' };
const loop = { slotId: 'ticker', groupId: 'Headlines', paused: false };
const raw = { slots: [strap, ticker], loops: [loop] };
const copy = { person: 'سارة', role: 'مراسلة' };
const current = {
  feedback: raw,
  slots: { strap: { stateId: strap.stateId, data: copy }, ticker: { stateId: ticker.stateId, data: { text: 'خبر' } } },
};

describe('reviewed targets', () => {
  it('patches the current state, including an explicit empty optional field', () => {
    const data = { person: 'مريم', role: '' };
    const patch = transitionTarget(catalog, current, 'strap', 'guest', data);
    expect(patch).toEqual({ id: 'transition.patch', payload: { slotId: 'strap', stateId: 'guest', data } });
    expect(validControl(design, current, patch)).toBe(true);
    expect(validControl(design, current, { ...patch, id: 'transition.take' })).toBe(false);
    const next = liveState(design, current, 'control', patch, raw);
    expect(next.slots).toEqual({ ...current.slots, strap: { stateId: 'guest', data } });
    expect(current.slots.strap.data.role).toBe('مراسلة');
  });

  it('takes a different state, with no automatic startup of a second lane', () => {
    const data = { title: 'العنوان' };
    const take = transitionTarget(catalog, current, 'strap', 'headline', data);
    expect(take.id).toBe('transition.take');
    expect(validControl(design, current, take)).toBe(true);
    expect(validControl(design, current, { ...take, id: 'transition.patch' })).toBe(false);
    expect(initialValues(take.payload)).toEqual({ slots: { strap: { stateId: 'headline', data } } });
    expect(matchesTake(current, take.payload)).toBe(false);
    const changed = { slots: [{ ...strap, stateId: 'headline' }, ticker] };
    const next = liveState(design, current, 'control', take, changed);
    expect(matchesTake(next, take.payload)).toBe(true);
    expect(validControl(design, next, take)).toBe(false);
    expect(next.slots).toEqual({ ...current.slots, strap: { stateId: 'headline', data } });
  });

  it.each([
    {}, { person: '' }, { person: '  سارة' }, { person: 'أ\nب' }, { person: 'X'.repeat(13) },
    { person: 17 }, { person: 'سارة', title: 'حقل حالة أخرى' },
  ])('rejects invalid or out-of-scope text data %j', data => {
    expect(stateData(guest, data)).toBe(false);
    expect(() => transitionTarget(catalog, current, 'strap', 'guest', data)).toThrow();
  });

  it('rejects a stale patch after a switch, disallowed state/slot pairs and uncertain output', () => {
    const patch = transitionTarget(catalog, current, 'strap', 'guest', copy);
    const changed = { feedback: { slots: [{ ...strap, stateId: 'headline' }, ticker] } };
    expect(validControl(design, changed, patch)).toBe(false);
    expect(validControl(design, { ...current, uncertain: true }, patch)).toBe(false);
    expect(validControl(design, current, { ...patch, payload: { ...patch.payload, slotId: 'ticker' } })).toBe(false);
    expect(() => transitionTarget(catalog, current, 'ticker', 'guest', copy)).toThrow();
    expect(() => transitionTarget(catalog, current, 'missing', 'guest', copy)).toThrow();
  });

  it.each(['transition.out', 'transition.clear'])('requires one active lane for %s', id => {
    const output = { feedback: { slots: [strap, off] } };
    expect(validControl(design, output, { id, payload: { slotId: 'strap' } })).toBe(true);
    for (const payload of [{}, { slotId: 'other' }, { slotId: 'ticker' }, { slotId: 'strap', all: true }]) {
      expect(validControl(design, output, { id, payload })).toBe(false);
    }
  });

  it('scopes loop controls to the reported lane and pause state', () => {
    const payload = { slotId: 'ticker', groupId: 'Headlines' };
    expect(validControl(design, current, { id: 'loop.pause', payload })).toBe(true);
    expect(validControl(design, current, { id: 'loop.resume', payload })).toBe(false);
    expect(validControl(design, current, { id: 'loop.next', payload: { ...payload, slotId: 'strap' } })).toBe(false);
    expect(validControl(design, current, { id: 'loop.next', payload: { ...payload, groupId: 'unknown' } })).toBe(false);
  });
});

describe('authored action controls', () => {
  const ordinary = { tools: [tool] };
  const command = (data: unknown) => ({ id: 'template.action', payload: {
    slotId: 'strap', stateId: 'guest', actionId: 'score', data,
  } });
  const single = (data: unknown) => ({ id: 'graphic.action', payload: { actionId: 'score', data } });

  it('requires an exact active template, command and lane even for valid input', () => {
    const data = { goals: 0, speed: 1.25, mark: false, side: 'away', note: '' };
    const request = command(data);
    expect(validControl(design, current, request)).toBe(true);
    expect(validControl(ordinary, current, single(data))).toBe(true);
    expect(validControl(design, current, single(data))).toBe(false);
    expect(validControl(ordinary, current, request)).toBe(false);
    expect(validControl(design, { feedback: { slots: [{ ...strap, stateId: 'headline' }, ticker] } }, request)).toBe(false);
    for (const id of ['missing', 'constructor', 'toString', 'transition.unknown']) {
      expect(validControl(design, current, { ...request, id })).toBe(false);
    }
    for (const change of [{ slotId: 'ticker' }, { stateId: 'headline' }, { actionId: 'missing' }, { extra: true }]) {
      expect(validControl(design, current, { ...request, payload: { ...request.payload, ...change } })).toBe(false);
    }
  });

  it.each([
    [undefined], [null], ['text'], [1], [false], [[]], [{}], [{ goals: '1' }], [{ goals: 0.25 }],
    [{ goals: -1 }], [{ goals: 11 }], [{ goals: 1, speed: Number.NaN }], [{ goals: 1, speed: Infinity }],
    [{ goals: 1, speed: 2.01 }], [{ goals: 1, speed: 0 }], [{ goals: 1, mark: 1 }],
    [{ goals: 1, side: 'left' }], [{ goals: 1, note: '12345' }], [{ goals: 1, note: '\0' }],
    [{ goals: 1, note: {} }], [{ goals: 1, unlisted: true }],
  ])('refuses malformed, extra or out-of-bounds arguments at both entry points (%#)', data => {
    expect(validControl(design, current, command(data))).toBe(false);
    expect(validControl(ordinary, current, single(data))).toBe(false);
  });
});

describe('output feedback and recovery', () => {
  it('accepts complete on/off status and drops private copy and inactive loop data', () => {
    const result = normalizeFeedback(design, {
      slots: [{ ...strap, data: { secret: 'private' } }, off], loops: [loop], error: 'private',
    });
    expect(result.slots).toMatchObject([{ slotId: 'strap', stateId: 'guest' }, { slotId: 'ticker', stateId: null }]);
    expect(result.loops).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it.each([
    ['absent', undefined], ['missing list', {}], ['empty', { slots: [] }], ['partial', { slots: [strap] }],
    ['extra', { slots: [strap, ticker, off] }], ['duplicate', { slots: [strap, strap] }],
    ['unknown slot', { slots: [strap, { ...ticker, slotId: 'unknown' }] }],
    ['unknown state', { slots: [strap, { ...ticker, stateId: 'unknown' }] }],
    ['wrong lane', { slots: [strap, { ...ticker, stateId: 'guest' }] }],
    ['missing status', { slots: [strap, { slotId: 'ticker', stateId: 'crawl' }] }],
    ['error', { slots: [strap, { ...off, status: 'error' }] }],
    ['pending', { slots: [strap, { ...ticker, status: 'pending' }] }],
    ['on without state', { slots: [strap, { ...off, status: 'on' }] }],
    ['off with state', { slots: [strap, { ...ticker, status: 'off' }] }],
  ])('rejects %s feedback instead of inferring success or removal', (_, feedback) => {
    expect(() => normalizeFeedback(design, feedback)).toThrow();
  });

  it('retains the last acknowledged text on failed command feedback, never across states', () => {
    const failed = { id: 'failed' };
    const untrusted = { slots: [{ ...strap, data: { person: 'غير معتمد' } }, ticker] };
    expect(liveState(design, current, 'control', failed, untrusted).slots).toEqual(current.slots);
    const changed = { slots: [{ ...strap, stateId: 'headline' }, ticker] };
    const recovered = liveState(design, current, 'control', failed, changed);
    expect(recovered.slots).toEqual({ strap: { stateId: 'headline', data: undefined }, ticker: current.slots.ticker });
  });
});
