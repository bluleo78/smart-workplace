// WP-2918 담당자 구역 나누기·검색 순수 함수 테스트.
import { describe, expect, it } from 'vitest';

import {
  agentGroupLookup,
  ASSIGNEE_SECTION_HEADING_CLASS,
  type AssigneeSectionMember,
  assigneeSectionsForQuery,
  assigneeSectionTestId,
  isAssigneeSearch,
  matchesAssigneeQuery,
  splitAssigneeSections,
} from './assigneeSections';

const human = (userId: number, name = `사람${userId}`): AssigneeSectionMember => ({
  userId,
  name,
  username: `h${userId}`,
  kind: 'HUMAN',
});
const ai = (
  userId: number,
  group?: { id: number; name: string; sortOrder: number } | null,
): AssigneeSectionMember => ({
  userId,
  name: `AI${userId}`,
  username: `ai${userId}`,
  kind: 'AGENT',
  agentGroup: group,
});
const A = { id: 1, name: 'A', sortOrder: 0 };
const B = { id: 2, name: 'B', sortOrder: 1 };

describe('splitAssigneeSections', () => {
  it('사람 → 그룹(sortOrder) → 그룹 없음 순으로 나누고 구역 안은 입력 순이다', () => {
    const input = [human(1), ai(10, B), human(2), ai(11, A), ai(12), ai(13, B)];
    const sections = splitAssigneeSections(input);
    expect(sections.map((s) => s.key)).toEqual(['human', 'group-1', 'group-2', 'ungrouped']);
    expect(sections.map((s) => s.heading)).toEqual(['사람', 'AI · A', 'AI · B', 'AI · 그룹 없음']);
    expect(sections.map((s) => s.members.map((m) => m.userId))).toEqual([[1, 2], [11], [10, 13], [12]]);
  });

  it('AI 에 그룹이 하나도 없으면 「AI」 한 구역이다', () => {
    const sections = splitAssigneeSections([ai(1), ai(2, null)]);
    expect(sections).toEqual([{ key: 'ai', heading: 'AI', members: [ai(1), ai(2, null)] }]);
  });

  it('사람이 없으면 사람 구역이 없다', () => {
    expect(splitAssigneeSections([ai(1, A)]).map((s) => s.key)).toEqual(['group-1']);
  });

  it('sortOrder 가 같은 두 그룹은 처음 나온 순이다', () => {
    const X = { id: 7, name: 'X', sortOrder: 3 };
    const Y = { id: 3, name: 'Y', sortOrder: 3 };
    const sections = splitAssigneeSections([ai(1, X), ai(2, Y)]);
    expect(sections.map((s) => s.key)).toEqual(['group-7', 'group-3']);
  });

  it('빈 입력은 빈 배열이다', () => {
    expect(splitAssigneeSections([])).toEqual([]);
  });

  it('kind 가 없으면 사람으로 본다', () => {
    const sections = splitAssigneeSections([{ userId: 1, name: '무종류' }]);
    expect(sections.map((s) => s.key)).toEqual(['human']);
  });
});

describe('matchesAssigneeQuery', () => {
  it('이름·username·그룹명에 대소문자 무시 부분 일치한다', () => {
    const m = { ...ai(5, { id: 1, name: 'Dev Team', sortOrder: 0 }), name: 'Helper' };
    expect(matchesAssigneeQuery(m, 'help')).toBe(true);
    expect(matchesAssigneeQuery(m, 'AI5')).toBe(true);
    expect(matchesAssigneeQuery(m, 'dev tea')).toBe(true);
    expect(matchesAssigneeQuery(m, 'zzz')).toBe(false);
  });

  it('빈 검색어·공백뿐인 검색어는 모두 맞는다', () => {
    expect(matchesAssigneeQuery(human(1), '')).toBe(true);
    expect(matchesAssigneeQuery(human(1), '  ')).toBe(true);
  });

  // 리뷰 후속: 이름과 아이디를 이어 친 검색(「김개발 kim」)도 맞아야 한다 — 칸마다 따로 맞추면 「결과 없음」이 된다.
  it('이름·username·그룹명을 이어 친 검색어도 맞는다', () => {
    const m = { ...human(3, '김개발'), username: 'kim' };
    expect(matchesAssigneeQuery(m, '김개발 kim')).toBe(true);
    expect(matchesAssigneeQuery(m, 'kim  김개발')).toBe(true);
    expect(matchesAssigneeQuery(m, '김개발 lee')).toBe(false);
    const g = { ...ai(5, { id: 1, name: 'Dev Team', sortOrder: 0 }), name: 'Helper' };
    expect(matchesAssigneeQuery(g, 'ai5 dev')).toBe(true);
  });

  it('그룹 없는 AI 에 그룹명 질의는 맞지 않는다', () => {
    expect(matchesAssigneeQuery(ai(1), 'Dev')).toBe(false);
  });
});

describe('isAssigneeSearch', () => {
  it('공백뿐이면 검색이 아니다', () => {
    expect(isAssigneeSearch('')).toBe(false);
    expect(isAssigneeSearch('   ')).toBe(false);
    expect(isAssigneeSearch(' a ')).toBe(true);
  });
});

describe('assigneeSectionTestId·ASSIGNEE_SECTION_HEADING_CLASS', () => {
  it('구역 key 로 testid 를 만든다', () => {
    expect(assigneeSectionTestId('human')).toBe('assignee-section-human');
    expect(assigneeSectionTestId('group-3')).toBe('assignee-section-group-3');
  });
  it('머리말 클래스는 기존 값 그대로다', () => {
    expect(ASSIGNEE_SECTION_HEADING_CLASS).toBe('px-2 pt-2 pb-1 text-xs font-semibold text-muted-foreground');
  });
});

describe('assigneeSectionsForQuery', () => {
  const members = [human(1), ai(2, A), ai(3)];
  it('검색어가 없으면 구역으로 나눈다', () => {
    expect(assigneeSectionsForQuery(members, '').map((s) => s.key)).toEqual(['human', 'group-1', 'ungrouped']);
  });
  it('공백뿐인 검색어도 검색이 아니라 구역으로 나눈다', () => {
    expect(assigneeSectionsForQuery(members, '  ').map((s) => s.key)).toEqual(['human', 'group-1', 'ungrouped']);
  });
  it('검색 중이면 머리말 없는 평평한 한 구역이고 입력 순을 지킨다(거르지 않는다)', () => {
    expect(assigneeSectionsForQuery(members, 'a')).toEqual([{ key: 'flat', heading: '', members }]);
  });
  it('구성원이 없어도 검색 중이면 빈 flat 구역 하나다', () => {
    expect(assigneeSectionsForQuery([], 'x')).toEqual([{ key: 'flat', heading: '', members: [] }]);
  });
});

describe('agentGroupLookup', () => {
  it('userId 로 그룹을 찾고, 없거나 그룹이 없으면 null', () => {
    const find = agentGroupLookup([
      { userId: 1 },
      { userId: 2, agentGroup: A },
      { userId: 3, agentGroup: null },
    ]);
    expect(find(2)).toEqual(A);
    expect(find(1)).toBeNull();
    expect(find(3)).toBeNull();
    expect(find(99)).toBeNull();
  });
  it('목록이 없으면 늘 null', () => {
    expect(agentGroupLookup(undefined)(1)).toBeNull();
  });
  it('같은 userId 가 둘이면 먼저 나온 행을 쓴다', () => {
    const find = agentGroupLookup([{ userId: 1, agentGroup: A }, { userId: 1, agentGroup: B }]);
    expect(find(1)).toEqual(A);
  });
});
