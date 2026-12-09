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
  /** 1ノートから取得する画像数の上限 */
  maxFiles?: number;
  /** ログ出力（省略可） */
  log?: (message: string) => void;
};

type ImageFileInfo = {
  declaredType: string;
  originalUrl?: string;
  thumbnailUrl?: string;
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

function canonicalImageType(type: string): string {
  return MIME_ALIASES[type.toLowerCase()] ?? type.toLowerCase();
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
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') {
    const brand = bytes.toString('ascii', 8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (
      brand === 'heic' ||
      brand === 'heix' ||
      brand === 'hevc' ||
      brand === 'hevx' ||
      brand === 'heim' ||
      brand === 'heis'
    ) {
      return 'image/heic';
    }
    if (brand === 'mif1' || brand === 'msf1') return 'image/heif';
  }
  return null;
}

function pickImageFileInfo(file: DriveFile): ImageFileInfo | null {
  const rawType = typeof file?.type === 'string' ? file.type : undefined;
  if (!rawType) return null;

  const declaredType = canonicalImageType(rawType);
  if (!declaredType.startsWith('image/') || declaredType === 'image/svg+xml') {
    return null;
  }

  return {
    declaredType,
    originalUrl:
      typeof file?.url === 'string' && file.url ? file.url : undefined,
    thumbnailUrl:
      typeof file?.thumbnailUrl === 'string' && file.thumbnailUrl
        ? file.thumbnailUrl
        : undefined,
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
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

function resolveImageType(base64: string): string | null {
  const detectedType = detectImageType(base64);
  if (detectedType && SUPPORTED_IMAGE_TYPES.has(detectedType)) {
    return detectedType;
  }
  return null;
}

async function fetchImageFile(
  file: ImageFileInfo,
  includeUrl: boolean,
  log?: (message: string) => void
): Promise<Base64File | null> {
  const attempts: string[] = [];

  if (file.thumbnailUrl && file.thumbnailUrl !== file.originalUrl) {
    attempts.push(file.thumbnailUrl);
  }
  if (file.originalUrl) {
    attempts.push(file.originalUrl);
  } else if (file.thumbnailUrl && attempts.length === 0) {
    attempts.push(file.thumbnailUrl);
  }

  for (const attempt of attempts) {
    try {
      log?.(`fileUrl: ${attempt}`);
      const base64 = await urlToBase64(attempt);
      const type = resolveImageType(base64);
      if (type == null) continue;

      return includeUrl ? { type, base64, url: attempt } : { type, base64 };
    } catch (err) {
      log?.(
        `Failed to fetch note file: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return null;
}

/**
 * DriveFile一覧に含まれる画像を base64 化して返す。
 * 1ファイルの取得失敗は他のファイルを止めない。
 */
export async function fetchImageFiles(
  driveFiles: readonly DriveFile[],
  options: FetchNoteFilesOptions = {}
): Promise<Base64File[]> {
  const { includeUrl = false, maxFiles = MAX_FILES, log } = options;

  const files = driveFiles
    .map((file) => pickImageFileInfo(file))
    .filter((file): file is ImageFileInfo => file != null)
    .slice(0, maxFiles);

  const results = await mapWithConcurrency(
    files,
    MAX_CONCURRENT_FETCHES,
    (file) => fetchImageFile(file, includeUrl, log)
  );

  return results.filter((file): file is Base64File => file != null);
}

/**
 * ノートに添付された画像を base64 化して返す。
 *
 * aichat で同じ処理が重複していたため共通化した。
 * 1ファイルの取得失敗は他のファイルを止めない。
 */
export async function fetchNoteFiles(
  api: APIClient['api'],
  noteId: string,
  options: FetchNoteFilesOptions = {}
): Promise<Base64File[]> {
  const note = await api<NoteWithFiles>('notes/show', { noteId });
  if (!note?.files?.length) return [];
  return fetchImageFiles(note.files, options);
}
