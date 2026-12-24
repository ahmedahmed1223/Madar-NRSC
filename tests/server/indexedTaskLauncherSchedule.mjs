// Predeclared balanced order for the three query kinds and save/search arms.
// Each full 18-round block uses every permutation once per query kind.
// Staggering query offsets by two also balances the 12- and 6-round remainders.
export const warmupRounds = 18;
const orders = [
  ['save-only', 'incumbent', 'indexed'],
  ['save-only', 'indexed', 'incumbent'],
  ['incumbent', 'save-only', 'indexed'],
  ['incumbent', 'indexed', 'save-only'],
  ['indexed', 'save-only', 'incumbent'],
  ['indexed', 'incumbent', 'save-only'],
];

export function buildRehearsalSchedule(rounds) {
  function block(count, warmup) {
    return Array.from({ length: count }, (_, id) => {
      const queryIndex = id % 3;
      const permutation = (Math.floor(id / 3) + 2 * queryIndex) % orders.length;
      return { id, queryIndex, warmup, order: [...orders[permutation]] };
    });
  }
  return [...block(warmupRounds, true), ...block(rounds, false)];
}
