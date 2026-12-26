import { CURRENT_VERSION } from '../../src/content/whatsNew';

// Always cross a major boundary, including 9 → 10, without moving the test target by hand.
export const newerVersion = `${Number(CURRENT_VERSION.split('.')[0]) + 1}.0.0`;
