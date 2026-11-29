import { beforeEach, describe, expect, it, vi } from 'vitest';
import type APIClient from '@/api/APIClient.js';
import type { DriveFile } from '@/misskey/types.js';
import { fetchNoteFiles } from '@/services/media.js';
import urlToBase64 from '@/utils/url2base64.js';

vi.mock('@/utils/url2base64.js', () => ({
  default: vi.fn(),
}));

const urlToBase64Mock = vi.mocked(urlToBase64);
const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString(
  'base64'
);
const webpBase64 = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WEBP'),
]).toString('base64');
const heicBase64 = Buffer.concat([
  Buffer.alloc(4),
  Buffer.from('ftypheic'),
]).toString('base64');

function apiWithFiles(files: Partial<DriveFile>[]): APIClient['api'] {
  return (async () => ({ files })) as APIClient['api'];
}

describe('fetchNoteFiles', () => {
  beforeEach(() => {
    urlToBase64Mock.mockReset();
  });

  it('skips non-image attachments instead of sending mislabeled thumbnails', async () => {
    const files = await fetchNoteFiles(
      apiWithFiles([
        {
          type: 'video/mp4',
          url: 'https://example.com/video.mp4',
          thumbnailUrl: 'https://example.com/thumbnail.jpg',
        },
      ]),
      'note-1'
    );

    expect(files).toEqual([]);
    expect(urlToBase64Mock).not.toHaveBeenCalled();
  });

  it('uses the detected thumbnail MIME for converted image formats', async () => {
    urlToBase64Mock.mockResolvedValue(jpegBase64);

    const files = await fetchNoteFiles(
      apiWithFiles([
        {
          type: 'image/heic',
          url: 'https://example.com/original.heic',
          thumbnailUrl: 'https://example.com/thumbnail.jpg',
        },
      ]),
      'note-1'
    );

    expect(files).toEqual([{ type: 'image/jpeg', base64: jpegBase64 }]);
    expect(urlToBase64Mock).toHaveBeenCalledWith(
      'https://example.com/thumbnail.jpg'
    );
  });

  it('keeps HEIC originals that Gemini can read when no thumbnail exists', async () => {
    urlToBase64Mock.mockResolvedValue(heicBase64);

    const files = await fetchNoteFiles(
      apiWithFiles([
        {
          type: 'image/heic',
          url: 'https://example.com/original.heic',
        },
      ]),
      'note-1'
    );

    expect(files).toEqual([{ type: 'image/heic', base64: heicBase64 }]);
    expect(urlToBase64Mock).toHaveBeenCalledWith(
      'https://example.com/original.heic'
    );
  });

  it.each(['heim', 'heis'])(
    'keeps HEIC originals with the %s brand',
    async (brand) => {
      const brandBase64 = Buffer.concat([
        Buffer.alloc(4),
        Buffer.from(`ftyp${brand}`),
      ]).toString('base64');
      urlToBase64Mock.mockResolvedValue(brandBase64);

      const files = await fetchNoteFiles(
        apiWithFiles([
          {
            type: 'image/heic',
            url: 'https://example.com/original.heic',
          },
        ]),
        'note-1'
      );

      expect(files).toEqual([{ type: 'image/heic', base64: brandBase64 }]);
    }
  );

  it('drops unknown bytes instead of trusting the Drive metadata', async () => {
    urlToBase64Mock.mockResolvedValue(
      Buffer.from('<html>not an image</html>').toString('base64')
    );

    const files = await fetchNoteFiles(
      apiWithFiles([
        {
          type: 'image/png',
          url: 'https://example.com/not-image.png',
        },
      ]),
      'note-1'
    );

    expect(files).toEqual([]);
  });

  it('corrects the MIME type from thumbnail bytes', async () => {
    urlToBase64Mock.mockResolvedValue(webpBase64);

    const files = await fetchNoteFiles(
      apiWithFiles([
        {
          type: 'image/jpeg',
          url: 'https://example.com/original.jpg',
          thumbnailUrl: 'https://example.com/thumbnail.webp',
        },
      ]),
      'note-1'
    );

    expect(files).toEqual([{ type: 'image/webp', base64: webpBase64 }]);
    expect(urlToBase64Mock).toHaveBeenCalledTimes(1);
    expect(urlToBase64Mock).toHaveBeenCalledWith(
      'https://example.com/thumbnail.webp'
    );
  });

  it('falls back to the original when the thumbnail cannot be used', async () => {
    urlToBase64Mock.mockImplementation((url) =>
      Promise.resolve(url.includes('thumbnail') ? 'AAAA' : jpegBase64)
    );

    const files = await fetchNoteFiles(
      apiWithFiles([
        {
          type: 'image/jpeg',
          url: 'https://example.com/original.jpg',
          thumbnailUrl: 'https://example.com/thumbnail unknown',
        },
      ]),
      'note-1'
    );

    expect(files).toEqual([{ type: 'image/jpeg', base64: jpegBase64 }]);
    expect(urlToBase64Mock).toHaveBeenCalledTimes(2);
    expect(urlToBase64Mock).toHaveBeenLastCalledWith(
      'https://example.com/original.jpg'
    );
  });

  it('fetches multiple images concurrently', async () => {
    let resolveFirst!: (value: string) => void;
    let resolveSecond!: (value: string) => void;
    const first = new Promise<string>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<string>((resolve) => {
      resolveSecond = resolve;
    });
    urlToBase64Mock.mockImplementation((url) =>
      url.endsWith('1.jpg') ? first : second
    );

    const pending = fetchNoteFiles(
      apiWithFiles([
        { type: 'image/jpeg', url: 'https://example.com/1.jpg' },
        { type: 'image/jpeg', url: 'https://example.com/2.jpg' },
      ]),
      'note-1'
    );

    await new Promise((resolve) => setImmediate(resolve));
    expect(urlToBase64Mock).toHaveBeenCalledTimes(2);

    resolveFirst(jpegBase64);
    resolveSecond(jpegBase64);
    await expect(pending).resolves.toHaveLength(2);
  });

  it('limits large attachments to four images', async () => {
    urlToBase64Mock.mockResolvedValue(jpegBase64);

    await fetchNoteFiles(
      apiWithFiles(
        Array.from({ length: 5 }, (_, index) => ({
          type: 'image/jpeg',
          url: `https://example.com/${index}.jpg`,
        }))
      ),
      'note-1'
    );

    expect(urlToBase64Mock).toHaveBeenCalledTimes(4);
  });
});
