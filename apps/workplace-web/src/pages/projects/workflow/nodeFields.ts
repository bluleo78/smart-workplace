/**
 * 노드 서랍이 고치는 칸(노드 이름 제외). onError 는 「조치 필요 시」(WP-2091, 옛 막혔을 때).
 * 공통 지시(use)·질문 경로 줄임(ask)은 서랍에서 뺐다(WP-2179) — YAML 의 그 칸은 그대로 두고 화면에서만 그리지 않는다.
 */
export type PanelField = 'role' | 'requires' | 'instructions' | 'outcomes' | 'outputs' | 'maxVisits' | 'onError'

/**
 * 노드 종류별로 패널에 보일 칸 — 서버 스키마(packages/mcp-tools-shared/src/workflow-schema.json 의 x-nodeTypes)와 맞춘다.
 * 서버가 허용하지 않는 칸을 보이면 쓰는 순간 NODE_FIELD_NOT_ALLOWED 로 게시가 막히므로, 표에 없는 칸은 그리지 않는다.
 * 이름(name)은 모든 종류가 허용해 늘 보이고, 표에 없는 종류는 이름만 보인다.
 * 스키마와의 일치는 nodeFields.test.ts 가 지킨다.
 */
export const NODE_FIELDS: Record<string, ReadonlySet<PanelField>> = {
  start: new Set(),
  end: new Set(),
  // decision 의 conditions·default 는 칸 표가 아닌 전용 「조건」 절(DecisionConditionsSection, WP-2181)이 고친다 — 공통 칸은 이름만
  decision: new Set(),
  agent_task: new Set(['role', 'requires', 'instructions', 'outcomes', 'outputs', 'maxVisits', 'onError']),
  // human_task 는 requires 를 허용하지 않는다(사람에게 로컬 저장소 능력은 의미가 없다)
  human_task: new Set(['role', 'instructions', 'outcomes', 'outputs', 'maxVisits', 'onError']),
}

/**
 * 출력 유형의 화면 이름(WP-2179) — YAML 값(string·number·boolean·url·choice)은 그대로 쓰고 화면에만 한국어로 보인다.
 * choice 「선택」(WP-2181)은 정해진 항목(options) 중 하나를 내는 값 — 커스텀 필드 SELECT 의 말과 같다.
 */
export const OUTPUT_TYPE_LABEL: Record<string, string> = { string: '텍스트', number: '숫자', boolean: '체크박스', url: 'URL', choice: '선택' }

/**
 * 탭(설정·흐름·실행)을 갖는 일하는 노드 종류(WP-2179) — 노드 서랍은 이 종류만 탭으로 그리고(그 밖 start·decision·end 는 종류별 내용만),
 * 시작 단계는 새 조건의 기본 도착으로 이 종류를 먼저 고른다.
 */
export const WORKING_TYPES: ReadonlySet<string> = new Set(['agent_task', 'human_task'])

/** 노드·결과·출력 표시 이름의 최대 글자 수 — 서버 워크플로우 스키마의 name 길이 한도(40)와 같다. */
export const WORKFLOW_NAME_MAX = 40
