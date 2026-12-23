import { describe, expect, it } from 'vitest';
import { cutEvidence, cutText } from './cut-text.js';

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

// WP-3250 근거 글 자르기 — 잘린 주소를 남기지 않되 멀쩡한 글과 주소는 지우지 않는다.
describe('cutEvidence', () => {
  it('상한 안이면 그대로 준다', () => {
    expect(cutEvidence('https://a.example/x', 19, '…')).toBe('https://a.example/x');
  });
  it('주소 한가운데서 잘리면 그 주소를 뺀다(위키 주소의 괄호 포함)', () => {
    expect(cutEvidence('보기 https://a.example/long/path', 20, '…')).toBe('보기 …');
    expect(cutEvidence('보기 https://a.example/Foo_(bar)', 27, '…')).toBe('보기 …');
  });
  it('자른 자리에서 막 끝난 주소는 남긴다', () => {
    expect(cutEvidence('https://a.example/x 뒤의 글', 19, '…')).toBe('https://a.example/x…');
  });
  it('주소 뒤에 띄어쓰기 없이 이어진 글은 지우지 않는다', () => {
    expect(cutEvidence(`参考:https://a.example/、${'文'.repeat(50)}`, 40, '…')).toBe(`参考:https://a.example/、${'文'.repeat(18)}…`);
  });
});
