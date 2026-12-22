import { describe, expect, it } from 'vitest';
import { escapeClosingTags } from './prompt-escape.js';

describe('escapeClosingTags', () => {
  it('고른 태그의 닫는 태그만 대소문자 없이 막는다', () => {
    expect(escapeClosingTags('a </note> b </NOTES> </other>', ['note', 'notes'])).toBe(
      'a <\\/note> b <\\/NOTES> </other>',
    );
  });

  it('여는 태그와 일반 글은 그대로 둔다', () => {
    expect(escapeClosingTags('<note> x < / note', ['note'])).toBe('<note> x < / note');
  });
});
