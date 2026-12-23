import { describe, expect, it } from 'vitest';
import { cutText } from './cut-text.js';

// WP-3250: 프롬프트에 싣는 글 자르기.
describe('cutText', () => {
  it('상한 안이면 그대로, 넘으면 잘라 꼬리를 붙인다', () => {
    expect(cutText('abc', 3, '…')).toBe('abc');
    expect(cutText('abcd', 3, '…')).toBe('abc…');
  });
  it('이모지 한가운데에서 잘리면 반쪽을 남기지 않고, 온전한 이모지는 남긴다', () => {
    expect(cutText('ab😀cd', 3, '…')).toBe('ab…');
    expect(cutText('ab😀cd', 4, '…')).toBe('ab😀…');
  });
});
