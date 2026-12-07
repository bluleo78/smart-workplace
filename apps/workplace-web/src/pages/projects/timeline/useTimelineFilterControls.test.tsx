// 타임라인 필터 훅 — 「미지정」 토글(WP-2376)과 모바일 담당자 facet(목록과 같은 assigneeFacet 재사용) 검증.
// 쿼리 훅은 vi.mock 으로 끊고 MemoryRouter 의 주소(search)로 쓰기 결과를 단언한다.
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { MemberResponse } from '@/types/project';

import { unknownAssigneeIds, useTimelineFilterControls } from './useTimelineFilterControls';

vi.mock('../../../hooks/queries/useLabels', () => ({ useLabels: () => ({ data: [] }) }));
vi.mock('../../../hooks/queries/useMilestones', () => ({ useMilestones: () => ({ data: [] }) }));
vi.mock('../../../hooks/queries/useProjectStatuses', () => ({ useProjectStatusList: () => [] }));
vi.mock('../../../hooks/queries/useProjectMembers', () => ({
  useProjectMembers: () => ({
    data: [
      { userId: 2, username: 'bob', name: '밥' },
      { userId: 3, username: 'carol', name: '캐럴' },
    ],
  }),
}));
// 후보 응답은 참조가 안정적인 상수 — 렌더마다 새 배열이면 facet 메모가 깨져 선택값(주소) 쪽 안정성을 가릴 수 없다.
const reporterOptionsResult = vi.hoisted(() => ({ data: [] as unknown[], pending: false }));
vi.mock('../../../hooks/queries/useIssueReporterOptions', () => ({ REPORTER_OPTION_SIZE: 50, useIssueReporterOptions: () => reporterOptionsResult, useIssueReporterNames: () => ({ data: undefined }) }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 9, username: 'me', name: '나' } }) }));

/** 현재 주소의 search 를 읽는 도우미 — 훅이 쓴 URL 을 단언한다. */
function setup(search: string, opts?: { includeAssignee?: boolean }) {
  let location!: ReturnType<typeof useLocation>;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[`/p/timeline${search}`]}>
      {children}
      <LocationProbe onLocation={(l) => (location = l)} />
    </MemoryRouter>
  );
  const hook = renderHook(() => useTimelineFilterControls('WP', opts), { wrapper });
  return { hook, search: () => location.search };
}

function LocationProbe({ onLocation }: { onLocation: (l: ReturnType<typeof useLocation>) => void }) {
  onLocation(useLocation());
  return null;
}

describe('useTimelineFilterControls 미지정 토글', () => {
  it('toggleUnassigned: 켜면 assignee=null, 아바타 2 를 더하면 assignee=2,null', () => {
    const { hook, search } = setup('');
    act(() => hook.result.current.toggleUnassigned());
    expect(new URLSearchParams(search()).get('assignee')).toBe('null');
    act(() => hook.result.current.toggleAssignee(2));
    expect(new URLSearchParams(search()).get('assignee')).toBe('2,null');
  });

  it('toggleUnassigned: ?assignee=null 에서 끄면 assignee 가 주소에서 빠진다', () => {
    const { hook, search } = setup('?assignee=null');
    act(() => hook.result.current.toggleUnassigned());
    expect(new URLSearchParams(search()).has('assignee')).toBe(false);
  });

  it('toggleAssignee 는 켜진 미지정을 유지한다', () => {
    const { hook, search } = setup('?assignee=null');
    act(() => hook.result.current.toggleAssignee(2));
    expect(new URLSearchParams(search()).get('assignee')).toBe('2,null');
  });
});

describe('useTimelineFilterControls 보고자 facet', () => {
  it('주소의 보고자 조건이 같으면 다시 그려도 보고자 facet 참조가 유지된다(선택값 배열을 매 렌더 새로 만들지 않는다)', () => {
    const { hook } = setup('?reporter=5,6');
    const first = hook.result.current.facets.find((f) => f.key === 'reporter');
    expect(first).toBeTruthy();
    hook.rerender();
    expect(hook.result.current.facets.find((f) => f.key === 'reporter')).toBe(first);
  });
});

describe('useTimelineFilterControls 담당자 facet', () => {
  it('데스크톱의 알 수 없는 담당자 칩 facet 은 항목 목록에 올리지 않는다(menuHidden, WP-2403)', () => {
    const { hook } = setup('?assignee=99999');
    const facet = hook.result.current.facets.find((f) => f.key === 'assignee');
    expect(facet?.menuHidden).toBe(true);
    expect(hook.result.current.filterValue.assignee).toEqual([99999]);
  });

  it('모바일(includeAssignee) facet 은 「미지정」을 포함하고 값이 [none] 이다', () => {
    const { hook } = setup('?assignee=null', { includeAssignee: true });
    const facet = hook.result.current.facets.find((f) => f.key === 'assignee');
    expect(facet?.options.map((o) => o.value)).toContain('none');
    expect(hook.result.current.filterValue.assignee).toEqual(['none']);
  });

  it('모바일 onFilterChange: ?assignee=2,null 에서 2 를 빼면 assignee=null, 미지정까지 빼면 assignee 가 빠진다', () => {
    const { hook, search } = setup('?assignee=2,null', { includeAssignee: true });
    act(() => hook.result.current.onFilterChange({ ...hook.result.current.filterValue, assignee: ['none'] }));
    expect(new URLSearchParams(search()).get('assignee')).toBe('null');
    act(() => hook.result.current.onFilterChange({ ...hook.result.current.filterValue, assignee: [] }));
    expect(new URLSearchParams(search()).has('assignee')).toBe(false);
  });

  it('데스크톱(includeAssignee 기본)은 담당자 facet 을 두지 않는다', () => {
    const { hook } = setup('?assignee=2');
    expect(hook.result.current.facets.some((f) => f.key === 'assignee')).toBe(false);
    expect(hook.result.current.filterValue.assignee).toBeUndefined();
  });
});

// WP-2403 — 구성원이 아닌 담당자 id 판정. 구성원 목록을 모르면(undefined) 판정하지 않아 칩·정리가 로딩 중에 일어나지 않는다.
describe('unknownAssigneeIds', () => {
  const members = [{ userId: 2 }, { userId: 3 }] as MemberResponse[];

  it('구성원에 없는 id 만 돌려준다', () => {
    expect(unknownAssigneeIds([2, 99, 3, 100], members)).toEqual([99, 100]);
  });

  it('구성원 목록을 못 받았으면 빈 배열이다', () => {
    expect(unknownAssigneeIds([99], undefined)).toEqual([]);
  });
});
