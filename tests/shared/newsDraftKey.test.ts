import { describe, expect, it } from 'vitest';
import { newsDraftKey } from '../../src/shared/newsDraftKey';

describe('news draft slot', () => {
  it('preserves server-record and explicit legacy recovery slots', () => {
    expect(newsDraftKey('editor', 'story-1', 'workspace-1')).toBe('nrcs_draft_editor_story-1');
    expect(newsDraftKey('editor')).toBe('nrcs_draft_editor_new');
  });

  it('isolates unsaved references by user and never aliases the legacy slot', () => {
    const keys = [
      newsDraftKey('editor', undefined, 'a'),
      newsDraftKey('editor', undefined, 'b'),
      newsDraftKey('editor2', undefined, 'a'),
      newsDraftKey('editor'),
      newsDraftKey('editor', 'workspace_a'),
      newsDraftKey('editor:a', undefined, 'b'),
      newsDraftKey('editor', undefined, 'a:b'),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
