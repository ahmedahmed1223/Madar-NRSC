import { expect, it } from 'vitest';
import { studioAutosaveKey } from '../../src/components/media/useStudioAutosave';

const edit = { nonce: 'a', revision: 1, editSerial: 1, dirty: true, enabled: true };

it('requires a deliberate first save, an editable connected project and a new change', () => {
  for (const update of [{ revision: 0 }, { editSerial: 0 }, { dirty: false }, { enabled: false }]) {
    expect(studioAutosaveKey({ ...edit, ...update })).toBeNull();
  }
});

it('keeps attempts stable until a new edit, save or session', () => {
  const key = studioAutosaveKey(edit);
  expect(key).toBeTruthy();
  expect(studioAutosaveKey({ ...edit })).toBe(key);
  for (const update of [{ editSerial: 2 }, { revision: 2 }, { nonce: 'b' }]) {
    expect(studioAutosaveKey({ ...edit, ...update })).not.toBe(key);
  }
});
