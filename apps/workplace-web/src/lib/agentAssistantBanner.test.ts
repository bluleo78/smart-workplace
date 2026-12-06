import { describe, expect, it } from 'vitest';

import { assistantDesignationBanner } from './agentAssistantBanner';

/** 목록 항목 — 판정이 보는 칸만(유형·사용 여부·실행 방식). 기본은 사용 중·내부 실행. */
const agentOf = (
  type: 'REGULAR' | 'PERSONAL' | 'WORKSPACE',
  o: { isActive?: boolean; runtime?: 'INTERNAL' | 'EXTERNAL' } = {},
) => ({ type, isActive: true, runtime: 'INTERNAL' as const, ...o });

/** 기본 입력: 일반 에이전트 1명·목록 있음·공통 비서 조회됨·미지정 → 지정 배너. */
const base = {
  agents: [agentOf('REGULAR')] as ReturnType<typeof agentOf>[] | undefined,
  assistantLoaded: true,
  assistantAgentUserId: null as number | null | undefined,
};

describe('assistantDesignationBanner (WP-2480)', () => {
  it('일반 에이전트 1명·미지정이면 지정 배너', () => {
    expect(assistantDesignationBanner(base)).toBe('designate');
  });
  it('목록이 아직 없으면(로딩 중·첫 조회 실패) 숨김', () => {
    expect(assistantDesignationBanner({ ...base, agents: undefined })).toBeNull();
  });
  it('개인 비서만 있으면 숨김', () => {
    expect(assistantDesignationBanner({ ...base, agents: [agentOf('PERSONAL'), agentOf('PERSONAL')] })).toBeNull();
  });
  it('개인 비서 + REGULAR 1명이면 지정 배너', () => {
    expect(assistantDesignationBanner({ ...base, agents: [agentOf('PERSONAL'), agentOf('REGULAR')] })).toBe('designate');
  });
  it('WORKSPACE 1명만 있어도 지정 배너', () => {
    expect(assistantDesignationBanner({ ...base, agents: [agentOf('WORKSPACE')] })).toBe('designate');
  });
  it('공통 비서가 지정돼 있으면 숨김', () => {
    expect(assistantDesignationBanner({ ...base, assistantAgentUserId: 5 })).toBeNull();
  });
  it('공통 비서가 지정돼 있으면 사용 중지만 있어도 숨김', () => {
    expect(
      assistantDesignationBanner({ ...base, agents: [agentOf('REGULAR', { isActive: false })], assistantAgentUserId: 5 }),
    ).toBeNull();
  });
  it('공통 비서 조회 전이면 숨김', () => {
    expect(assistantDesignationBanner({ ...base, assistantLoaded: false })).toBeNull();
  });
  it('빈 목록이면 숨김', () => {
    expect(assistantDesignationBanner({ ...base, agents: [] })).toBeNull();
  });
  // 서버가 거절하지만 설정을 바꾸면 지정할 수 있는 에이전트만 있으면 숨기지 않고 「먼저 바꾼 뒤 지정」 안내(리뷰 후속).
  it('사용 중지된 에이전트만 있으면 먼저 바꾸라는 배너', () => {
    expect(assistantDesignationBanner({ ...base, agents: [agentOf('REGULAR', { isActive: false })] })).toBe('enableFirst');
  });
  it('외부 실행(EXTERNAL) 에이전트만 있으면 먼저 바꾸라는 배너', () => {
    expect(assistantDesignationBanner({ ...base, agents: [agentOf('REGULAR', { runtime: 'EXTERNAL' })] })).toBe('enableFirst');
  });
  it('개인 비서 + 사용 중지 에이전트면 먼저 바꾸라는 배너', () => {
    expect(
      assistantDesignationBanner({ ...base, agents: [agentOf('PERSONAL'), agentOf('WORKSPACE', { isActive: false })] }),
    ).toBe('enableFirst');
  });
  it('거절되는 에이전트 사이에 지정 가능한 에이전트가 하나 있으면 지정 배너', () => {
    const agents = [agentOf('REGULAR', { isActive: false }), agentOf('REGULAR', { runtime: 'EXTERNAL' }), agentOf('REGULAR')];
    expect(assistantDesignationBanner({ ...base, agents })).toBe('designate');
  });
});
