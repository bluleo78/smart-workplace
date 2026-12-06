import type { AgentResponse } from '../types/agent';

/**
 * 「공통 비서 지정」 배너 노출 판정 (WP-2480).
 *
 * 서버(WorkspaceAssistantService.assign)는 개인 비서(type 'PERSONAL', WP-1170)·사용 중지된 에이전트·
 * 외부 실행(runtime 'EXTERNAL') 에이전트의 지정을 거절한다. 그래서 지정 후보는 이 셋이 아닌 에이전트뿐이며,
 * 후보가 없으면 배너를 보여도 할 수 있는 일이 없다.
 * 또 목록이 로딩 중이거나 조회에 실패한 상태에서는 후보 유무를 알 수 없으므로 숨긴다.
 *
 * true ⇔ 목록 조회 성공 && 후보 1개 이상 && 공통 비서 조회됨 && 미지정.
 */
export function shouldShowAssistantDesignationBanner(input: {
  /** 에이전트 목록 조회 성공 여부(agents.isSuccess). */
  agentsLoaded: boolean;
  agents: readonly Pick<AgentResponse, 'type' | 'isActive' | 'runtime'>[] | undefined;
  /** 공통 비서 조회에 데이터가 있는지(ws.data != null). */
  assistantLoaded: boolean;
  assistantAgentUserId: number | null | undefined;
}): boolean {
  if (!input.agentsLoaded || !input.assistantLoaded) return false;
  // 서버가 받아 주는 후보(개인 비서·사용 중지·외부 실행 제외)가 하나라도 있어야 한다
  const hasDesignable = (input.agents ?? []).some(isDesignatableAgent);
  return hasDesignable && input.assistantAgentUserId == null;
}

/** 서버가 공통 비서로 지정해 주는 에이전트인지 — assign 의 거절 조건(개인 비서·사용 중지·외부 실행)을 그대로 뒤집는다. */
function isDesignatableAgent(a: Pick<AgentResponse, 'type' | 'isActive' | 'runtime'>): boolean {
  return a.type !== 'PERSONAL' && a.isActive && a.runtime !== 'EXTERNAL';
}
