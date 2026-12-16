// 에이전트·에이전트 그룹 쿼리 키(WP-2916) — useAgents 와 useAgentGroups 가 서로를 가져오지 않고 함께 쓰도록 따로 둔다.

export const agentKeys = {
  all: ["agents"] as const,
  list: (includePersonal: boolean) => ["agents", { includePersonal }] as const,
  // 상세도 agentKeys.all 아래 — 이름 변경·실행 방식 변경 등 에이전트 변경이 목록과 상세를 함께 다시 읽는다.
  detail: (id: number) => ["agents", "detail", id] as const,
};

export const agentGroupKeys = {
  all: ["agent-groups"] as const,
};
