import { describe, expect, it } from 'vitest';
import { rawDataToString } from '../src/modules/earthquake_warning/socket.js';
import { stringifyError } from '../src/services/errors.js';

describe('stringifyError', () => {
  it('keeps Error#toString output', () => {
    expect(stringifyError(new TypeError('boom'))).toBe('TypeError: boom');
  });

  it('serializes plain objects as JSON', () => {
    expect(stringifyError({ code: 'NO_SUCH_NOTE', id: 'x' })).toBe(
      '{"code":"NO_SUCH_NOTE","id":"x"}'
    );
  });

  it('falls back when JSON serialization fails or yields nothing', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(stringifyError(circular)).toBe('[object Object]');
    expect(stringifyError({ toJSON: () => undefined })).toBe('[object Object]');
    expect(stringifyError({ big: 1n })).toBe('[object Object]');
  });

  it('stringifies primitives', () => {
    expect(stringifyError('oops')).toBe('oops');
    expect(stringifyError(undefined)).toBe('undefined');
    expect(stringifyError(42)).toBe('42');
  });
});

describe('rawDataToString', () => {
  it('decodes Buffer, ArrayBuffer and fragmented Buffer[] as UTF-8', () => {
    const text = '{"type":"地震🍵"}';
    const buffer = Buffer.from(text);
    expect(rawDataToString(buffer)).toBe(text);
    expect(
      rawDataToString(
        buffer.buffer.slice(
          buffer.byteOffset,
          buffer.byteOffset + buffer.byteLength
        )
      )
    ).toBe(text);
    expect(rawDataToString([buffer.subarray(0, 13), buffer.subarray(13)])).toBe(
      text
    );
  });
});
