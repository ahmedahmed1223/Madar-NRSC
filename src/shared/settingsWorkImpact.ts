export type SettingsWorkImpact = {
  tasks: { departmentId: string; open: number; decisions: number; requests: number }[];
  steps: { type: string; count: number; units: number }[];
  flags: { id: string; count: number; ready: number; seconds: number }[];
};

export function branchImpact(rows: SettingsWorkImpact['tasks'], ids: Set<string>) {
  return rows.reduce((total, row) => ids.has(row.departmentId)
    ? { open: total.open + row.open, decisions: total.decisions + row.decisions, requests: total.requests + row.requests }
    : total, { open: 0, decisions: 0, requests: 0 });
}
