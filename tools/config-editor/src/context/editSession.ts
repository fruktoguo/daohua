import type { AllGameConfigFiles, ConfigFileName } from '../types/config';

/** 固定发出时的内容，保存途中允许继续编辑。新建首项没有来源时优先沿用原表，避免把旧分表迁到默认文件。 */
export function prepareChanges(
  configs: AllGameConfigFiles, original: AllGameConfigFiles, names: ConfigFileName[],
): Partial<AllGameConfigFiles> {
  const files: Partial<AllGameConfigFiles> = structuredClone(Object.fromEntries(names.map(name => [name, configs[name]])));
  for (const name of names) {
    const rows = files[name];
    const baseline = original[name];
    if (!Array.isArray(rows) || !Array.isArray(baseline)) continue;
    const missing = rows.filter(row => row._sourceFile === undefined);
    if (!missing.length) continue;
    const defaultSource = rows.find(row => row._sourceFile)?._sourceFile
      ?? baseline[0]?._sourceFile ?? name.slice(0, -5) + '/default.json';
    for (const row of missing) {
      row._sourceFile = baseline.find(saved => saved.id === row.id)?._sourceFile ?? defaultSource;
    }
  }
  return files;
}

/** 只确认本次发出的版本，保留新修改的同表以及请求范围以外的表。 */
export function remainingChanges(
  current: Set<ConfigFileName>, sent: ConfigFileName[], edited: Set<ConfigFileName>,
): Set<ConfigFileName> {
  const pending = new Set(current);
  for (const file of sent) {
    if (!edited.has(file)) pending.delete(file);
  }
  return pending;
}
