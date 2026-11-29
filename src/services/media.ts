import type APIClient from '@/api/APIClient.js';
import type { DriveFile, Note } from '@/misskey/types.js';
import urlToBase64 from '@/utils/url2base64.js';

export type Base64File = {
  type: string;
  base64: string;
  url?: string;
};

type NoteWithFiles = Partial<Note>;

export type FetchNoteFilesOptions = {
  /** 取得したファイル URL を結果に含めるか */
  includeUrl?: boolean;
  /** 画像 MIME タイプを正規化するか */
  normalizeImageType?: boolean;
  /** ログ出力（省略可） */
  log?: (message: string) => void;
};

const MIME_ALIASES: Record<string, string> = {
  'image/x-webp': 'image/webp',
  'image/jpg': 'image/jpeg',
};

const SUPPORTED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const MAX_FILES = 4;
const MAX_CONCURRENT_FETCHES = 2;

function normalizeImageType(type: string): string {
  return MIME_ALIASES[type] ?? type;
}

function canonicalImageType(type: string): string {
  return normalizeImageType(type.toLowerCase());
}

function detectImageType(base64: string): string | null {
  const bytes = Buffer.from(base64.slice(0, 32), 'base64');
  if (bytes.length < 4) return null;

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.toString('ascii', 0, 4) === 'GIF8') {
    return 'image/gif';
  }
  return null;
}

function pickImageFileInfo(
  file: DriveFile,
  shouldNormalize: boolean
): { type?: string; url?: string; requiresConvertedThumbnail: boolean } {
  const rawType = typeof file?.type === 'string' ? file.type : undefined;
  if (!rawType) return { requiresConvertedThumbnail: false };

  const canonicalType = canonicalImageType(rawType);
  if (
    !canonicalType.startsWith('image/') ||
    canonicalType === 'image/svg+xml'
  ) {
    return { requiresConvertedThumbnail: false };
  }

  const outputType = shouldNormalize ? canonicalType : rawType;
  const originalUrl =
    typeof file?.url === 'string' && file.url ? file.url : undefined;
  const thumbnailUrl =
    typeof file?.thumbnailUrl === 'string' && file.thumbnailUrl
      ? file.thumbnailUrl
      : undefined;

  // 対応形式の原本は MIME と実体が一致するため原本を使う。
  // HEIC/AVIF 等は LLM が扱えない可能性が高いので、変換済みサムネイルを試す。
  if (SUPPORTED_IMAGE_TYPES.has(canonicalType)) {
    return {
      type: outputType,
      url: originalUrl ?? thumbnailUrl,
      requiresConvertedThumbnail: false,
    };
  }

  return {
    type: outputType,
    url: thumbnailUrl ?? originalUrl,
    requiresConvertedThumbnail: thumbnailUrl != null,
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index]);
      }
    })
  );

  return results;
}

/**
 * ノートに添付された画像を base64 化して返す。
 *
 * aichat / imagen で同じ処理が重複していたため共通化した。
 * 1ファイルの取得失敗は他のファイルを止めない。
 */
export async function fetchNoteFiles(
  api: APIClient['api'],
  noteId: string,
  options: FetchNoteFilesOptions = {}
): Promise<Base64File[]> {
  const {
    includeUrl = false,
    normalizeImageType: shouldNormalize,
    log,
  } = options;

  const note = await api<NoteWithFiles>('notes/show', { noteId });
  if (!note?.files?.length) return [];

  const files = note.files.slice(0, MAX_FILES);
  const results = await mapWithConcurrency(
    files,
    MAX_CONCURRENT_FETCHES,
    async (file): Promise<Base64File | null> => {
      const { type, url, requiresConvertedThumbnail } = pickImageFileInfo(
        file,
        Boolean(shouldNormalize)
      );
      if (!type || !url) return null;

      try {
        log?.(`fileUrl: ${url}`);
        const base64 = await urlToBase64(url);
        const detectedType = detectImageType(base64);
        const canonicalType = canonicalImageType(type);
        const resolvedType = detectedType ?? canonicalType;

        // 変換済みサムネイルを使う場合は実体の MIME を優先し、
        // 判別できない/未対応なら誤った MIME のまま LLM へ送らない。
        if (!SUPPORTED_IMAGE_TYPES.has(canonicalImageType(resolvedType))) {
          return null;
        }
        if (requiresConvertedThumbnail && detectedType == null) {
          return null;
        }

        return includeUrl
          ? { type: resolvedType, base64, url }
          : { type: resolvedType, base64 };
      } catch (err) {
        log?.(
          `Failed to fetch note file: ${err instanceof Error ? err.message : String(err)}`
        );
        return null;
      }
    }
  );

  return results.filter((file): file is Base64File => file != null);
}
