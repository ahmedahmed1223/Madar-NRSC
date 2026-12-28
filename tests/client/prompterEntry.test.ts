import { expect, it } from 'vitest';
import { RbacService } from '../../src/services/rbacService';
import { isKnownScreen, parsePath } from '../../src/services/router';
import { matchScreens } from '../../src/shared/commandPalette';
import { sectionOfScreen } from '../../src/shared/navigation';
import type { User } from '../../src/types';

it('links the prompter from the air section and search using the existing role screens', () => {
  const presenter = { id: 'reader', role: 'PRESENTER', isActive: true } as User;
  const writer = { id: 'writer', role: 'JOURNALIST', isActive: true } as User;
  expect(sectionOfScreen('prompter-control')).toBe('air');
  expect(isKnownScreen('prompter-control')).toBe(true);
  expect(parsePath('/prompter-control').view).toBe('prompter-control');
  expect(matchScreens('prompter', key => RbacService.hasPermission(presenter, key)).map(s => s.nav)).toContain('prompter-control');
  expect(RbacService.canOpenScreen(presenter, 'prompter-control')).toBe(true);
  expect(RbacService.canOpenScreen(writer, 'prompter-control')).toBe(false);
  expect(RbacService.canOpenScreen({ ...presenter, isActive: false }, 'prompter-control')).toBe(false);
});
