import { describe, expect, it } from 'vitest';
import { clip, formatEventRange, formatKstShort, headUtf16 } from './text-format.js';

// WP-1375: 지시문 글 다듬기 도우미 — 서로게이트 쌍을 쪼개지 않는 자르기와 KST 짧은 시각.
describe('text-format', () => {
  it('headUtf16 — max 이하면 그대로, 넘으면 앞 max 글자', () => {
    expect(headUtf16('abc', 3)).toBe('abc');
    expect(headUtf16('abcd', 3)).toBe('abc');
  });

  it('headUtf16 — 자르는 자리가 서로게이트 쌍 가운데면 그 쌍 앞에서 자른다', () => {
    expect(headUtf16('ab😀c', 3)).toBe('ab');
  });

  it('clip — 넘으면 앞부분에 「…」, 서로게이트 쌍은 쪼개지 않는다', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('abc…');
    expect(clip('ab😀c', 3)).toBe('ab…');
  });

  it('formatKstShort — UTC 시각을 KST yyyy-MM-dd HH:mm 로, 못 읽으면 원문', () => {
    expect(formatKstShort('2026-11-04T15:30:00Z')).toBe('2026-11-05 00:30');
    expect(formatKstShort('nope')).toBe('nope');
  });

  // WP-3627: 확인 카드의 일정 시각 줄.
  it.each([
    ['같은 날', '2026-06-26T01:00:00Z', '2026-06-26T02:00:00Z', false, '2026-06-26(금) 10:00~11:00 KST'],
    ['자정을 넘김', '2026-06-26T23:00:00+09:00', '2026-06-27T01:00:00+09:00', false, '2026-06-26(금) 23:00 ~ 2026-06-27(토) 01:00 KST'],
    ['종일 하루(한국 자정 저장)', '2026-06-25T15:00:00Z', '2026-06-26T15:00:00Z', true, '2026-06-26(금) 종일'],
    ['종일 하루(M365 — UTC 자정 저장)', '2026-06-26T00:00:00Z', '2026-06-27T00:00:00Z', true, '2026-06-26(금) 종일'],
    ['종일 여러 날', '2026-06-25T15:00:00Z', '2026-06-28T15:00:00Z', true, '2026-06-26(금)~2026-06-28(일) 종일'],
    ['종일 여러 날(끝이 23:59)', '2026-06-26T00:00:00+09:00', '2026-06-28T23:59:00+09:00', true, '2026-06-26(금)~2026-06-28(일) 종일'],
    ['종일인데 끝이 시작과 같음', '2026-06-25T15:00:00Z', '2026-06-25T15:00:00Z', true, '2026-06-26(금) 종일'],
    ['읽을 수 없는 값은 원문', 'x', 'y', false, 'x ~ y'],
  ])('formatEventRange %s', (_n, s, e, allDay, expected) => {
    expect(formatEventRange(s, e, allDay)).toBe(expected);
  });
});
