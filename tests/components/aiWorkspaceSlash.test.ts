import { expect, it } from 'vitest';
import { matchSlash, slashCommands } from '../../src/components/aiWorkspace/SlashCommands';

it('suggests slash commands only for a lone leading slash token', () => {
  expect(matchSlash('/')).toHaveLength(slashCommands.length);
  expect(matchSlash('/ت').map(([name]) => name)).toEqual(['/تدقيق', '/تحقق', '/تسليم']);
  expect(matchSlash('/تدقيق نص')).toEqual([]);
  expect(matchSlash('نص /تدقيق')).toEqual([]);
});
