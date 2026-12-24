// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { memoryStorage, storageKeys } from '@/test/memoryStorage';

import { clearIssueBodyDrafts, issueBodyDraftKey, readIssueBodyDraft, readIssueBodyDraftEntries, readIssueBodyDraftEntry, writeIssueBodyDraftEntries } from './issueBodyDraft';

// 이슈 본문 로컬 초안 — 같은 기기의 다른 사용자·워크스페이스에 보이지 않아야 한다(WP-699).
describe('issueBodyDraftKey', () => {
  it('사용자·워크스페이스마다 다른 키를 쓴다', () => {
    const a = issueBodyDraftKey({ userId: 1, tenantId: 10 }, 'DR', 1);
    expect(a).not.toBe(issueBodyDraftKey({ userId: 2, tenantId: 10 }, 'DR', 1));
    expect(a).not.toBe(issueBodyDraftKey({ userId: 1, tenantId: 11 }, 'DR', 1));
    expect(a).not.toBe(issueBodyDraftKey({ userId: 1, tenantId: 10 }, 'DR', 2));
  });
});

describe('본문 초안 기준 version(WP-2095)', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('기준 version 과 함께 쓰면 entry 로 돌려받고 글만 읽는 함수는 글을 준다', () => {
    writeIssueBodyDraftEntries('k', [{ text: '글', baseVersion: 7 }]);
    expect(readIssueBodyDraftEntry('k')).toEqual({ text: '글', baseVersion: 7 });
    expect(readIssueBodyDraft('k')).toBe('글');
  });
  it('기준 본문도 함께 쓰고 읽는다(version 없이 본문만이어도 JSON)', () => {
    writeIssueBodyDraftEntries('k', [{ text: '글', baseVersion: 7, baseBody: '기준' }]);
    expect(readIssueBodyDraftEntry('k')).toEqual({ text: '글', baseVersion: 7, baseBody: '기준' });
    writeIssueBodyDraftEntries('k2', [{ text: '글', baseBody: '기준' }]);
    expect(readIssueBodyDraftEntry('k2')).toEqual({ text: '글', baseBody: '기준' });
  });
  it('예전 평문 초안은 기준 version 없는 entry 다', () => {
    localStorage.setItem('k', '옛 글');
    expect(readIssueBodyDraftEntry('k')).toEqual({ text: '옛 글' });
  });
});

// WP-3480: 한 키에 글을 여러 개 둔다 — 답하지 않은 옛 초안과 새로 친 글.
describe('본문 초안 여러 개(WP-3480)', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('하나면 지금 형식과 바이트까지 같다', () => {
    writeIssueBodyDraftEntries('k', [{ text: '글' }]);
    expect(localStorage.getItem('k')).toBe('글');
    writeIssueBodyDraftEntries('k', [{ text: '글', baseVersion: 7, baseBody: '기준' }]);
    expect(localStorage.getItem('k')).toBe('{"v":1,"text":"글","baseVersion":7,"baseBody":"기준"}');
    writeIssueBodyDraftEntries('k', [{ text: '글', baseBody: '기준' }]);
    expect(localStorage.getItem('k')).toBe('{"v":1,"text":"글","baseBody":"기준"}');
  });
  it('둘 이상을 쓰고 읽으면 순서와 기준이 같고, 첫 글은 지금 자리에 둔다', () => {
    const entries = [{ text: '옛 글', baseVersion: 5, baseBody: '기준' }, { text: '둘째' }, { text: '새 글', baseVersion: 7 }];
    writeIssueBodyDraftEntries('k', entries);
    expect(readIssueBodyDraftEntries('k')).toEqual(entries);
    expect(readIssueBodyDraftEntry('k')).toEqual(entries[0]);
    expect(JSON.parse(localStorage.getItem('k')!)).toMatchObject({ v: 1, text: '옛 글', more: entries.slice(1) });
  });
  it('첫 글에 기준이 없어도 둘이면 JSON 이고 그대로 읽힌다', () => {
    writeIssueBodyDraftEntries('k', [{ text: '하나' }, { text: '둘' }]);
    expect(readIssueBodyDraftEntries('k')).toEqual([{ text: '하나' }, { text: '둘' }]);
  });
  it('옛 평문·옛 JSON 초안은 길이 1, 없으면 빈 목록이다', () => {
    expect(readIssueBodyDraftEntries('k')).toEqual([]);
    localStorage.setItem('k', '옛 글');
    expect(readIssueBodyDraftEntries('k')).toEqual([{ text: '옛 글' }]);
    localStorage.setItem('k', '{"v":1,"text":"옛 v1","baseVersion":3}');
    expect(readIssueBodyDraftEntries('k')).toEqual([{ text: '옛 v1', baseVersion: 3 }]);
  });
  it.each([
    ['배열이 아닌', '{"text":"x"}', []],
    ['text 없는 항목이 섞인', '[null,3,{"baseVersion":1},{"text":5},{"text":"살아 있는 글"}]', [{ text: '살아 있는 글' }]],
  ])('more 가 %s 값이면 그것만 무시하고 첫 글은 읽는다', (_name, more, rest) => {
    localStorage.setItem('k', `{"v":1,"text":"첫 글","more":${more}}`);
    expect(readIssueBodyDraftEntries('k')).toEqual([{ text: '첫 글' }, ...rest]);
  });
  it('빈 목록을 쓰면 키가 없다', () => {
    localStorage.setItem('k', '옛 글');
    writeIssueBodyDraftEntries('k', []);
    expect(localStorage.getItem('k')).toBeNull();
  });
});

describe('clearIssueBodyDrafts', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('로그아웃 정리 — 본문 초안(예전 형식 키 포함)만 지우고 다른 저장값은 둔다', () => {
    localStorage.setItem(issueBodyDraftKey({ userId: 1, tenantId: 10 }, 'DR', 1), '내 초안');
    localStorage.setItem('issue-body-draft:DR:1', '예전 키 초안');
    localStorage.setItem('theme', 'dark');
    clearIssueBodyDrafts();
    expect(storageKeys(localStorage)).toEqual(['theme']);
  });
});
