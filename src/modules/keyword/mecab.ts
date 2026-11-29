import { once } from 'node:events';
import { text as streamText } from 'node:stream/consumers';
import { spawn } from 'child_process';
import { EOL } from 'os';

/**
 * MeCab を実行して形態素解析結果を返す。
 *
 * 以前は memory-streams で標準出力をバッファリングしていたが、
 * Node 標準の stream/consumers で置き換えた。
 */
export async function mecab(
  text: string,
  mecabPath = 'mecab',
  dic?: string
): Promise<string[][]> {
  const args: string[] = [];
  if (dic) args.push('-d', dic);

  const lines = await cmd(
    mecabPath,
    args,
    `${text.replace(/[\n\s\t]/g, ' ')}\n`
  );

  const results: string[][] = [];

  for (const line of lines) {
    if (line === 'EOS') break;
    if (line === '') continue;

    const [word, value = ''] = line.split('\t');
    const array = value.split(',');
    array.unshift(word);
    results.push(array);
  }

  return results;
}

export async function cmd(
  command: string,
  args: string[],
  stdin: string,
  timeoutMs = 10_000
): Promise<string[]> {
  const child = spawn(command, args);
  let timeout!: NodeJS.Timeout;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      reject(new Error(`mecab timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timeout.unref();
  });

  try {
    // spawn 失敗 (コマンドが存在しない等) や stdin の EPIPE で
    // Promise が滞留しないよう 'error' イベントでも解決させる
    const childFailed = new Promise<never>((_, reject) => {
      child.on('error', reject);
      child.stdin.on('error', reject);
    });

    const stdoutPromise = streamText(child.stdout);
    const stderrPromise = streamText(child.stderr);
    stdoutPromise.catch(() => undefined);
    stderrPromise.catch(() => undefined);

    child.stdin.write(stdin);
    child.stdin.end();

    const [exitCode] = (await Promise.race([
      once(child, 'close'),
      childFailed,
      timedOut,
    ])) as [number | null];
    const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);

    if (exitCode !== 0) {
      throw new Error(
        `mecab exited with code ${exitCode ?? 'unknown'}: ${stderr.trim()}`
      );
    }

    return stdout.split(EOL);
  } finally {
    clearTimeout(timeout);
  }
}
