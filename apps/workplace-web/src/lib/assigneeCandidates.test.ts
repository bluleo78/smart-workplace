import { describe, expect, it } from 'vitest';

import { assigneeCandidates } from './assigneeCandidates';

describe('assigneeCandidates (WP-487)', () => {
  const members = [
    { userId: 1, active: true },
    { userId: 2, active: false },
    { userId: 3 },
  ];

  it('비활성 구성원은 후보에서 뺀다(active 가 없으면 활성으로 본다)', () => {
    expect(assigneeCandidates(members).map((m) => m.userId)).toEqual([1, 3]);
  });

  it('이미 담당 중인 비활성 구성원은 해제할 수 있게 남긴다', () => {
    expect(assigneeCandidates(members, [2]).map((m) => m.userId)).toEqual([1, 2, 3]);
  });

  // WP-2639 — 서버가 개인 프로젝트의 허용 밖 AI 에 assignable=false 를 내린다. 새 지정만 막고 기존 담당은 둔다.
  const withAi = [
    { userId: 1, active: true },
    { userId: 7, active: true, assignable: false },
    { userId: 8, active: true, assignable: true },
    { userId: 9 },
  ];

  it('assignable=false 구성원은 후보에서 뺀다(없거나 true 면 그대로, 순서 유지)', () => {
    expect(assigneeCandidates(withAi).map((m) => m.userId)).toEqual([1, 8, 9]);
  });

  it('이미 담당 중인 assignable=false 구성원은 해제할 수 있게 남긴다', () => {
    expect(assigneeCandidates(withAi, [7]).map((m) => m.userId)).toEqual([1, 7, 8, 9]);
  });

  it('비활성이면서 assignable=false 여도 keepIds 에 없으면 빠진다', () => {
    const both = [{ userId: 5, active: false, assignable: false }];
    expect(assigneeCandidates(both)).toEqual([]);
    expect(assigneeCandidates(both, [5]).map((m) => m.userId)).toEqual([5]);
  });

  // WP-3066 — 서버가 보기 전용(VIEWER) 멤버에 assignable=false 를 내린다. 새 담당 후보에서 빠지고 기존 담당만 남긴다.
  it('보기 전용 멤버(assignable=false)는 후보에서 빠지고 keepIds 면 남는다', () => {
    const viewer = [{ userId: 1, active: true }, { userId: 6, active: true, assignable: false }];
    expect(assigneeCandidates(viewer).map((m) => m.userId)).toEqual([1]);
    expect(assigneeCandidates(viewer, [6]).map((m) => m.userId)).toEqual([1, 6]);
  });

  it('로딩 중이면 빈 목록', () => {
    expect(assigneeCandidates(undefined)).toEqual([]);
  });
});
