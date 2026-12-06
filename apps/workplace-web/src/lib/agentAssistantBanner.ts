import type { AgentResponse } from '../types/agent';

/**
 * 「공통 비서 지정」 배너의 종류 (WP-2480).
 * - 'designate': 지정할 수 있는 에이전트가 있다 — 골라 지정하라고 안내한다.
 * - 'enableFirst': 일반·공통 에이전트는 있지만 모두 사용 중지·외부 실행이라 지금은 지정할 수 없다 —
 *   먼저 사용으로 켜고 외부 실행이면 실행 방식을 내부로 바꾸라고 안내한다(서버는 그렇게 바꾸면 지정을 받아 준다).
 */
export type AssistantDesignationBanner = 'designate' | 'enableFirst';

type BannerAgent = Pick<AgentResponse, 'type' | 'isActive' | 'runtime'>;

/**
 * 「공통 비서 지정」 배너 노출 판정 (WP-2480).
 *
 * 서버(WorkspaceAssistantService.assign)는 개인 비서(type 'PERSONAL', WP-1170)·사용 중지된 에이전트·
 * 외부 실행(runtime 'EXTERNAL') 에이전트의 지정을 거절한다.
 * - 개인 비서는 공통 비서가 될 수 없으므로 후보로 세지 않는다 — 개인 비서만 있으면 배너를 숨긴다.
 * - 사용 중지·외부 실행 에이전트는 설정을 바꾸면 후보가 되므로, 그것만 있으면 숨기지 않고 「먼저 바꾼 뒤 지정」 안내를 보인다
 *   (공통 비서가 없다는 사실은 그대로이므로 사라지면 안 된다 — WP-2480 리뷰 후속).
 * 목록이 아직 없거나(로딩 중·조회 실패) 공통 비서 조회 전이면 후보 유무를 알 수 없으므로 숨긴다.
 * 목록이 한 번 들어온 뒤에는(토글로 새 목록을 받는 동안의 이전 목록 포함) 그 목록으로 판정한다.
 * 재조회가 실패하면 표가 오류 행만 보이므로 호출하는 쪽이 agents 를 undefined 로 넘겨 배너도 숨긴다.
 *
 * @returns 보일 배너 종류, 숨기면 null
 */
export function assistantDesignationBanner(input: {
  /** 에이전트 목록 data(조회 전·첫 조회 실패면 undefined). */
  agents: readonly BannerAgent[] | undefined;
  /** 공통 비서 조회에 데이터가 있는지(ws.data != null). */
  assistantLoaded: boolean;
  assistantAgentUserId: number | null | undefined;
}): AssistantDesignationBanner | null {
  if (input.agents == null || !input.assistantLoaded) return null;
  if (input.assistantAgentUserId != null) return null;
  // 개인 비서를 뺀 일반·공통 에이전트만 후보가 될 수 있다
  const candidates = input.agents.filter((a) => a.type !== 'PERSONAL');
  if (candidates.length === 0) return null;
  return candidates.some(isDesignatableNow) ? 'designate' : 'enableFirst';
}

/** 지금 바로 서버가 공통 비서로 지정해 주는지 — assign 의 거절 조건(사용 중지·외부 실행)을 뒤집는다. 개인 비서는 호출 전에 걸러진다. */
function isDesignatableNow(a: BannerAgent): boolean {
  return a.isActive && a.runtime !== 'EXTERNAL';
}
