/** ログ出力用に任意の throw 値を文字列化する。 */
export function errorToString(error: unknown): string {
  if (error instanceof Error) return error.toString();
  if (typeof error === 'object' && error !== null) {
    try {
      return JSON.stringify(error);
    } catch {
      return Object.prototype.toString.call(error);
    }
  }
  return String(
    error as string | number | bigint | boolean | symbol | undefined
  );
}
