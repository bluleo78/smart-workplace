// WP-873 issueFilterParams — 완료일 기간 토큰이 서버 closedFrom/closedTo(KST 날짜) 로 풀려 실린다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseFilters, withDefaultIssueScope } from '@/lib/issueFilters';

import { client } from './client';
import { getIssueGroupCounts, issueFilterParams, searchIssues } from './issues';

const EMPTY = parseFilters(new URLSearchParams());

describe('issueFilterParams — closedIn', () => {
  beforeEach(() => {
    // 2026-10-23(금) 정오 KST 로 시계 고정 — 프리셋은 호출 시점 기준으로 풀린다.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-23T12:00:00+09:00'));
  });
  afterEach(() => vi.useRealTimers());

  it('프리셋은 호출 시점의 날짜 범위로 풀어 보낸다', () => {
    const p = issueFilterParams({ ...EMPTY, closedIn: 'last-week' });
    expect(p.get('closedFrom')).toBe('2026-10-12');
    expect(p.get('closedTo')).toBe('2026-10-18');
    expect(p.has('closedIn')).toBe(false);
  });

  it('직접 지정은 그대로 보낸다', () => {
    const p = issueFilterParams({ ...EMPTY, closedIn: '2026-09-01~2026-09-05' });
    expect(p.get('closedFrom')).toBe('2026-09-01');
    expect(p.get('closedTo')).toBe('2026-09-05');
  });

  it('closedIn 이 없으면 보내지 않는다', () => {
    const p = issueFilterParams(EMPTY);
    expect(p.has('closedFrom')).toBe(false);
    expect(p.has('closedTo')).toBe(false);
  });
});

// WP-933: 구성요소 필터는 서버에 component=id,…,none 으로 실린다(URL 과 같은 표현).
describe('issueFilterParams — component', () => {
  it('id 와 「구성요소 없음」을 component 한 키로 보낸다', () => {
    expect(issueFilterParams({ ...EMPTY, componentIds: [3, 5], componentNone: true }).get('component')).toBe('3,5,none');
    expect(issueFilterParams(EMPTY).has('component')).toBe(false);
  });
});

// WP-2636: AI 위임 필터는 aiDelegation=only|exclude 로 실리고, 없으면 보내지 않는다.
describe('issueFilterParams — aiDelegation', () => {
  it('only·exclude 를 그대로 보낸다', () => {
    expect(issueFilterParams({ ...EMPTY, aiDelegation: 'only' }).get('aiDelegation')).toBe('only');
    expect(issueFilterParams({ ...EMPTY, aiDelegation: 'exclude' }).get('aiDelegation')).toBe('exclude');
    expect(issueFilterParams(EMPTY).has('aiDelegation')).toBe(false);
  });
});

// WP-888: 수정 버전·영향 버전 필터는 각각 fixVersion·affectsVersion 으로 실린다(id,…,none).
describe('issueFilterParams — 버전', () => {
  it('두 필터를 각자의 키로 보낸다', () => {
    const p = issueFilterParams({ ...EMPTY, fixVersionIds: [3], fixVersionNone: true, affectsVersionIds: [8] });
    expect(p.get('fixVersion')).toBe('3,none');
    expect(p.get('affectsVersion')).toBe('8');
    expect(issueFilterParams(EMPTY).has('fixVersion')).toBe(false);
    expect(issueFilterParams(EMPTY).has('affectsVersion')).toBe(false);
  });
});

// WP-1238: 정렬은 목록 검색(searchIssues)에만 실린다 — checklist 정렬(order)과는 함께 보내지 않고, 그룹 총계에도 보내지 않는다.
// WP-1692 에픽 필터(parent) 요청 — descendants=true 로 손자 하위 태스크까지 거르고, 기본 범위 excludeSubtasks 는 따른다.
describe('issueFilterParams — 에픽 필터 descendants', () => {
  it('parentNumber 가 있으면 parent·descendants=true 를 싣고 topLevel·excludeEpics 는 싣지 않는다', () => {
    const p = issueFilterParams({ ...EMPTY, parentNumber: 7, topLevel: true, excludeEpics: true });
    expect(p.get('parent')).toBe('7');
    expect(p.get('descendants')).toBe('true');
    expect(p.has('topLevel')).toBe(false);
    expect(p.has('excludeEpics')).toBe(false);
    expect(p.has('excludeSubtasks')).toBe(false);
  });

  it('parentNumber 와 excludeSubtasks 면 excludeSubtasks=true 도 싣는다', () => {
    const p = issueFilterParams({ ...EMPTY, parentNumber: 7, excludeSubtasks: true });
    expect(p.get('parent')).toBe('7');
    expect(p.get('descendants')).toBe('true');
    expect(p.get('excludeSubtasks')).toBe('true');
  });

  it('parentNumber 가 없으면 예전 그대로 — excludeSubtasks 만 싣고 descendants 는 없다', () => {
    const p = issueFilterParams({ ...EMPTY, parentNumber: null, excludeSubtasks: true });
    expect(p.get('excludeSubtasks')).toBe('true');
    expect(p.has('descendants')).toBe(false);
    expect(p.has('parent')).toBe(false);
  });
});

// WP-2346 — URL → 기본 범위 → 요청 파라미터까지 이어서: 하위 태스크 기본 노출이면 에픽 필터에도 excludeSubtasks 가 가지 않고, subtasks=off 면 간다.
describe('issueFilterParams — 하위 태스크 표시 토글(URL 부터)', () => {
  const sent = (qs: string) => issueFilterParams(withDefaultIssueScope(parseFilters(new URLSearchParams(qs))));

  it('에픽 필터(parent)는 descendants=true 이고 기본(하위 태스크 표시)에선 excludeSubtasks 를 보내지 않는다', () => {
    const p = sent('parent=7');
    expect(p.get('parent')).toBe('7');
    expect(p.get('descendants')).toBe('true');
    expect(p.has('excludeSubtasks')).toBe(false);
  });

  it('에픽 필터에 subtasks=off 면 descendants=true 와 함께 excludeSubtasks=true 를 보낸다', () => {
    const p = sent('parent=7&subtasks=off');
    expect(p.get('descendants')).toBe('true');
    expect(p.get('excludeSubtasks')).toBe('true');
  });

  it('에픽 필터가 아닌 기본 목록은 subtasks=off 일 때만 excludeSubtasks=true 를 보낸다', () => {
    expect(sent('').has('excludeSubtasks')).toBe(false);
    expect(sent('subtasks=off').get('excludeSubtasks')).toBe('true');
    // subtasks=off 는 API 요청에 따로 실리지 않는다(서버는 excludeSubtasks 만 안다).
    expect(sent('subtasks=off').has('subtasks')).toBe(false);
  });
});

describe('searchIssues — 정렬', () => {
  afterEach(() => vi.restoreAllMocks());
  const sentQuery = () => {
    const spy = vi.spyOn(client, 'get').mockResolvedValue({ data: { items: [], nextCursor: null, hasMore: false, groups: [] } });
    return () => new URL(`http://x${spy.mock.calls.at(-1)![0] as string}`).searchParams;
  };

  it('고른 정렬을 sort·direction 으로 보내고, 다음 페이지(cursor)에도 같이 싣는다', async () => {
    const q = sentQuery();
    await searchIssues('WP', { ...EMPTY, sort: 'dueDate', direction: 'asc' }, 'c-1');
    expect(q().get('sort')).toBe('dueDate');
    expect(q().get('direction')).toBe('asc');
    expect(q().get('cursor')).toBe('c-1');
  });

  it('정렬이 없으면 보내지 않는다 — 서버 기본(수정일 내림차순) 그대로', async () => {
    const q = sentQuery();
    await searchIssues('WP', EMPTY, null);
    expect(q().has('sort')).toBe(false);
    expect(q().has('direction')).toBe(false);
  });

  it('checklist 정렬(order)과 함께면 sort·direction 을 싣지 않는다(서버 계약상 배타)', async () => {
    const q = sentQuery();
    await searchIssues('WP', { ...EMPTY, sort: 'priority', direction: 'desc' }, null, 100, { order: 'checklist', mode: 'status' });
    expect(q().get('order')).toBe('checklist');
    expect(q().has('sort')).toBe(false);
    expect(q().has('direction')).toBe(false);
  });

  it('closedLast 주입값이면 closedLast=true 를 보내고, checklist 정렬(order)과는 함께 보내지 않는다(WP-2103)', async () => {
    const q = sentQuery();
    await searchIssues('WP', { ...EMPTY, closedLast: true }, null);
    expect(q().get('closedLast')).toBe('true');
    await searchIssues('WP', { ...EMPTY, closedLast: true }, null, 100, { order: 'checklist', mode: 'status' });
    expect(q().has('closedLast')).toBe(false);
    await searchIssues('WP', EMPTY, null);
    expect(q().has('closedLast')).toBe(false);
  });

  it('그룹 총계엔 정렬을 보내지 않는다', async () => {
    const q = sentQuery();
    await getIssueGroupCounts('WP', { ...EMPTY, sort: 'status', direction: 'asc' }, 'priority');
    expect(q().has('sort')).toBe(false);
  });
});

// WP-1478: 오래 멈춤·기다리는 중은 서버에 stale=true·waiting=true 로 실린다(개요와 같은 조건 함수).
describe('issueFilterParams — 오래 멈춤·기다리는 중', () => {
  it('켠 조건만 보낸다', () => {
    const p = issueFilterParams({ ...EMPTY, stale: true, waiting: true });
    expect(p.get('stale')).toBe('true');
    expect(p.get('waiting')).toBe('true');
    expect(issueFilterParams(EMPTY).has('stale')).toBe(false);
    expect(issueFilterParams(EMPTY).has('waiting')).toBe(false);
  });
});

// WP-2320: 보고자 필터는 서버에 reporter=id CSV 로 실린다.
describe('issueFilterParams — 보고자', () => {
  it('reporter 를 id CSV 로 보낸다', () => {
    const f = parseFilters(new URLSearchParams('reporter=3,7'));
    expect(issueFilterParams(f).get('reporter')).toBe('3,7');
    expect(issueFilterParams(EMPTY).has('reporter')).toBe(false);
    // facet 을 바꾸면 facetValueToFilters 가 빈 배열을 쓴다 — 빈 값 reporter= 가 나가지 않아야 한다.
    expect(issueFilterParams({ ...EMPTY, reporterIds: [] }).has('reporter')).toBe(false);
  });
});

// WP-2342: MR 상태 필터는 서버에 mrState=CSV 로 실린다.
describe('issueFilterParams — MR 상태', () => {
  it('mrState 를 CSV 로 보내고, 없거나 빈 배열이면 보내지 않는다', () => {
    expect(issueFilterParams({ ...EMPTY, mrStates: ['MERGED'] }).get('mrState')).toBe('MERGED');
    expect(issueFilterParams({ ...EMPTY, mrStates: ['OPENED', 'NONE'] }).get('mrState')).toBe('OPENED,NONE');
    expect(issueFilterParams(EMPTY).has('mrState')).toBe(false);
    expect(issueFilterParams({ ...EMPTY, mrStates: [] }).has('mrState')).toBe(false);
  });
});
