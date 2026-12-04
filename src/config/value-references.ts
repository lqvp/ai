/**
 * 設定値中の `${config:path.to.value}` / `${env:NAME}` 参照を解決する。
 * MCP接続設定とSentry redactionで同じ解決結果を使うために共有する。
 */

const CONFIG_REFERENCE_PATTERN =
  /\$\{config:([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\}/g;
const ENV_REFERENCE_PATTERN = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function resolveConfigReference(root: unknown, path: string): string {
  try {
    let value: unknown = root;
    for (const part of path.split('.')) {
      if (!isObject(value)) return '';
      value = value[part];
    }
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export function resolveValueReferences(value: string, root: unknown): string {
  return value
    .replace(CONFIG_REFERENCE_PATTERN, (_match, path: string) =>
      resolveConfigReference(root, path)
    )
    .replace(
      ENV_REFERENCE_PATTERN,
      (_match, name: string) => process.env[name] ?? ''
    );
}

/** 値に含まれる参照名（config path / env名）を列挙する。 */
export function listValueReferenceNames(value: string): string[] {
  return [
    ...[...value.matchAll(CONFIG_REFERENCE_PATTERN)].map((match) => match[1]),
    ...[...value.matchAll(ENV_REFERENCE_PATTERN)].map((match) => match[1]),
  ];
}
