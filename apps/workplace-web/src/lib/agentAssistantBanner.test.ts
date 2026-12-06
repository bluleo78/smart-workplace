import { describe, expect, it } from 'vitest';

import { shouldShowAssistantDesignationBanner } from './agentAssistantBanner';

/** 목록 항목 — 판정이 보는 칸만(유형·사용 여부·실행 방식). 기본은 사용 중·내부 실행. */
const agentOf = (
  type: 'REGULAR' | 'PERSONAL' | 'WORKSPACE',
  o: { isActive?: boolean; runtime?: 'INTERNAL' | 'EXTERNAL' } = {},
) => ({ type, isActive: true, runtime: 'INTERNAL' as const, ...o });

/** 기본 입력: 일반 에이전트 1명·목록 조회 성공·공통 비서 조회됨·미지정 → 배너 노출. */
const base = {
  agentsLoaded: true,
  agents: [agentOf('REGULAR')],
  assistantLoaded: true,
  assistantAgentUserId: null as number | null | undefined,
};

describe('shouldShowAssistantDesignationBanner (WP-2480)', () => {
  it('일반 에이전트 1명·조회 성공·미지정이면 true', () => {
    expect(shouldShowAssistantDesignationBanner(base)).toBe(true);
  });
  it('목록 로딩 중이면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, agentsLoaded: false, agents: undefined })).toBe(false);
  });
  it('목록 조회 실패(agentsLoaded false)면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, agentsLoaded: false })).toBe(false);
  });
  it('개인 비서만 있으면 false', () => {
    expect(
      shouldShowAssistantDesignationBanner({ ...base, agents: [agentOf('PERSONAL'), agentOf('PERSONAL')] }),
    ).toBe(false);
  });
  it('개인 비서 + REGULAR 1명이면 true', () => {
    expect(
      shouldShowAssistantDesignationBanner({ ...base, agents: [agentOf('PERSONAL'), agentOf('REGULAR')] }),
    ).toBe(true);
  });
  it('WORKSPACE 1명만 있어도 true', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, agents: [agentOf('WORKSPACE')] })).toBe(true);
  });
  it('공통 비서가 지정돼 있으면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, assistantAgentUserId: 5 })).toBe(false);
  });
  it('공통 비서 조회 전이면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, assistantLoaded: false })).toBe(false);
  });
  it('빈 목록이면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, agents: [] })).toBe(false);
  });
  // 서버가 거절하는 에이전트만 있으면 지정할 수 없다 — 사용 중지·외부 실행(WorkspaceAssistantService.assign).
  it('사용 중지된 에이전트만 있으면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, agents: [agentOf('REGULAR', { isActive: false })] })).toBe(false);
  });
  it('외부 실행(EXTERNAL) 에이전트만 있으면 false', () => {
    expect(shouldShowAssistantDesignationBanner({ ...base, agents: [agentOf('REGULAR', { runtime: 'EXTERNAL' })] })).toBe(false);
  });
  it('거절되는 에이전트 사이에 지정 가능한 에이전트가 하나 있으면 true', () => {
    const agents = [agentOf('REGULAR', { isActive: false }), agentOf('REGULAR', { runtime: 'EXTERNAL' }), agentOf('REGULAR')];
    expect(shouldShowAssistantDesignationBanner({ ...base, agents })).toBe(true);
  });
});
