import type { SourceFile, SourceRow } from './import-file';

export function documentGroups(source: SourceFile, referenceField: string): SourceRow[][] {
  const unidentified = source.rows.some(r => !r.values[referenceField]);
  if (unidentified) return [source.rows.map(r => ({ ...r, error: 'Missing document reference prevents reliable grouping.' }))];
  const groups = new Map<string, SourceRow[]>();
  for (const row of source.rows) {
    const key = row.values[referenceField] || `\0missing-${row.row}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}
