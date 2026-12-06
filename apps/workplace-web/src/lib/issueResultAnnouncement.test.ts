// WP-1777: 이슈 목록 결과 건수 안내 문구(issueResultAnnouncement) 단위 테스트.
// 스크린리더가 읽는 문구가 건수에 따라 정확히 바뀌는지 검증한다.
import { describe, expect, it } from 'vitest';

import { allIssuesFailureAnnouncement, allIssuesResultAnnouncement, issueResultAnnouncement } from './issueResultAnnouncement';

describe('issueResultAnnouncement', () => {
  it('건수가 1 이상이면 "이슈 N건" 문구를 반환한다', () => {
    expect(issueResultAnnouncement(12)).toBe('이슈 12건');
    expect(issueResultAnnouncement(1)).toBe('이슈 1건');
  });

  it('건수가 0이면 "조건에 맞는 이슈가 없습니다" 문구를 반환한다', () => {
    expect(issueResultAnnouncement(0)).toBe('조건에 맞는 이슈가 없습니다');
  });

  it('건수를 알 수 없으면(undefined) 빈 문자열을 반환한다', () => {
    expect(issueResultAnnouncement(undefined)).toBe('');
  });
});

describe('allIssuesFailureAnnouncement (WP-2486)', () => {
  it('목록 실패 문구를 돌려준다', () => {
    expect(allIssuesFailureAnnouncement()).toBe('이슈 목록을 불러오지 못했습니다');
  });
});

describe('allIssuesResultAnnouncement (WP-2486)', () => {
  it('0건이면 없음 문구', () => {
    expect(allIssuesResultAnnouncement(0, false)).toBe('조건에 맞는 이슈가 없습니다');
  });
  it('다음 페이지가 없으면 「이슈 N건」', () => {
    expect(allIssuesResultAnnouncement(2, false)).toBe('이슈 2건');
  });
  it('다음 페이지가 더 있으면 「N건 이상」', () => {
    expect(allIssuesResultAnnouncement(50, true)).toBe('이슈 50건 이상');
  });
});
