import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCsv } from './index.ts';

test('parses quoted fields with commas, doubled quotes, and line breaks', () => {
  const csv = 'Week 6,"Tempo, then ""loop""",x\r\n"line 1\n\nline 2",,"5x(1’ jg + 5’ walk)"';
  assert.deepEqual(parseCsv(csv), [
    ['Week 6', 'Tempo, then "loop"', 'x'],
    ['line 1\n\nline 2', '', '5x(1’ jg + 5’ walk)'],
  ]);
});

test('accepts LF or CRLF records and ignores a final line break', () => {
  assert.deepEqual(parseCsv('a,b\nc,d\r\n'), [
    ['a', 'b'],
    ['c', 'd'],
  ]);
  assert.deepEqual(parseCsv(',\r\n\r\n'), [['', ''], ['']]);
  assert.deepEqual(parseCsv(''), []);
});

test('keeps a bare carriage return inside a field and rejects an unterminated quote', () => {
  assert.deepEqual(parseCsv('a\rb,c'), [['a\rb', 'c']]);
  assert.throws(() => parseCsv('a,"b\nc'), /quoted field/u);
});
