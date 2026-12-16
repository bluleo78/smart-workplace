import { describe, expect, it } from 'vitest'

import { httpError } from '@/test/httpError'

import {
  assignHint,
  type AssignPreview,
  canCancelRunningStatus,
  isLimitWaitStatus,
  isQuestionPathNode,
  LIMIT_WAIT_LABEL,
  limitWaitAgentLabel,
  limitWaitCardText,
  limitWaitReasonText,
  limitWaitResumeText,
  limitWaitTitle,
  manualStartWorkflows,
  migrationReasonsOf,
  resolveStartSelection,
  resolveStartWorkflowId,
  startDefaultsEqual,
  type StartOptions,
} from './workflow'

// 질문 단계 판정(WP-2157) — 표준 질문 경로 모양(human_task + returnTo + 결과 answered 뿐)만 true.
describe('isQuestionPathNode', () => {
  it('isQuestionPathNode_standardAskOnly', () => {
    expect(isQuestionPathNode('human_task', 'work', ['answered'])).toBe(true)
    expect(isQuestionPathNode('human_task', 'work', ['answered', 'skip'])).toBe(false)
    expect(isQuestionPathNode('agent_task', 'work', ['answered'])).toBe(false)
    expect(isQuestionPathNode('human_task', null, ['answered'])).toBe(false)
    expect(isQuestionPathNode('human_task', 'work', [])).toBe(false)
  })
})

// 진행 중 실행 취소 가능 상태(WP-2408) — RUNNING·WAITING 만. 멈춘·끝난 실행은 아니다.
describe('canCancelRunningStatus', () => {
  it('canCancelRunningStatus_onlyRunningAndWaiting', () => {
    expect(canCancelRunningStatus('RUNNING')).toBe(true)
    expect(canCancelRunningStatus('WAITING')).toBe(true)
    expect(canCancelRunningStatus('SUSPENDED')).toBe(false)
    expect(canCancelRunningStatus('COMPLETED')).toBe(false)
    expect(canCancelRunningStatus('CANCELED')).toBe(false)
    expect(canCancelRunningStatus(null)).toBe(false)
    expect(canCancelRunningStatus(undefined)).toBe(false)
  })
})

// WP-2402 — 사용 한도 대기 문구
describe('limitWait 문구', () => {
  const reset = '2026-12-05T06:30:00Z'
  // 「오늘」을 고정 — 초기화 시각이 같은 날이면 HH:mm 만, 다른 날이면 날짜가 붙는다(시험은 Asia/Seoul).
  const now = new Date('2026-12-05T03:00:00Z')
  it('label', () => {
    expect(LIMIT_WAIT_LABEL).toBe('사용 한도 대기')
  })
  it('limitWaitAgentLabel_byCount', () => {
    expect(limitWaitAgentLabel([])).toBe('')
    expect(limitWaitAgentLabel(['김에이'])).toBe('김에이')
    expect(limitWaitAgentLabel(['김에이', '이비', '박씨'])).toBe('김에이 외 2명')
  })
  it('limitWaitResumeText_readableOrFallback', () => {
    expect(limitWaitResumeText(reset, now)).toBe('15:30 초기화 뒤 다시 깨움')
    // 다른 날이면 날짜가 붙는다(주간 한도)
    expect(limitWaitResumeText('2026-12-08T06:30:00Z', now)).toBe('12월 8일 15:30 초기화 뒤 다시 깨움')
    // 자정 직후도 「24:05」가 아니라 「00:05」
    expect(limitWaitResumeText('2026-12-05T15:05:00Z', new Date('2026-12-06T03:00:00Z'))).toBe('00:05 초기화 뒤 다시 깨움')
    expect(limitWaitResumeText(null)).toBe('풀리면 다시 깨움')
    expect(limitWaitResumeText(undefined)).toBe('풀리면 다시 깨움')
    expect(limitWaitResumeText('nope')).toBe('풀리면 다시 깨움')
  })
  it('limitWaitTitle', () => {
    expect(limitWaitTitle('개발')).toBe('개발 — 사용 한도 대기')
  })
  it('limitWaitReasonText', () => {
    expect(limitWaitReasonText({ agentNames: ['김에이'], resetsAt: reset }, now)).toBe('담당 AI 김에이 계정 사용 한도 도달 · 15:30 초기화 뒤 다시 깨움')
    expect(limitWaitReasonText({ agentNames: [], resetsAt: null })).toBe('담당 AI 계정 사용 한도 도달 · 풀리면 다시 깨움')
  })
  it('limitWaitCardText', () => {
    expect(limitWaitCardText({ agentNames: ['김에이'], resetsAt: reset }, now)).toBe('사용 한도 대기 — 김에이 계정 · 15:30 초기화 뒤 다시 깨움')
    expect(limitWaitCardText({ agentNames: [], resetsAt: reset }, now)).toBe('사용 한도 대기 — 15:30 초기화 뒤 다시 깨움')
    expect(limitWaitCardText({ agentNames: ['김에이', '이비'], resetsAt: null })).toBe('사용 한도 대기 — 김에이 외 1명 계정 · 풀리면 다시 깨움')
  })
})

// 한도 대기를 보이는 실행 상태(WP-2402) — 실행 중·사람 차례만 true, 멈춤·끝남·모름은 false.
describe('isLimitWaitStatus', () => {
  it('RUNNING·WAITING 만 true', () => {
    expect(isLimitWaitStatus('RUNNING')).toBe(true)
    expect(isLimitWaitStatus('WAITING')).toBe(true)
    expect(isLimitWaitStatus('SUSPENDED')).toBe(false)
    expect(isLimitWaitStatus('COMPLETED')).toBe(false)
    expect(isLimitWaitStatus('CANCELED')).toBe(false)
    expect(isLimitWaitStatus(null)).toBe(false)
    expect(isLimitWaitStatus(undefined)).toBe(false)
  })
})

// 담당 안내 줄 조사(WP-2487) — 워크플로우 이름 받침에 맞춰 「이/가」「을/를」, 한글로 끝나지 않는 이름은 「이(가)」「을(를)」.
describe('assignHint 조사 (WP-2487)', () => {
  const p = (workflowName: string, blocked: boolean): AssignPreview => ({
    start: { workflowId: 1, workflowName, stageName: '개발' },
    blocked: blocked ? { message: 'x' } : null,
    active: false,
    startRoles: [],
  })
  it('받침 있는 한글 이름은 「이」「을」을 쓴다', () => {
    expect(assignHint(p('데모 개발', false), [])?.text).toBe('▶ 지정하면 「데모 개발」이 개발 단계부터 시작됩니다')
    expect(assignHint(p('데모 개발', true), [])?.text).toBe('⚠ 이 담당으로는 「데모 개발」을 시작할 수 없어 저장되지 않습니다 · x')
  })
  it('받침 없는 한글 이름은 「가」「를」을 쓴다', () => {
    expect(assignHint(p('결함 탐색 플로우', false), [])?.text).toBe('▶ 지정하면 「결함 탐색 플로우」가 개발 단계부터 시작됩니다')
    expect(assignHint(p('결함 탐색 플로우', true), [])?.text).toBe('⚠ 이 담당으로는 「결함 탐색 플로우」를 시작할 수 없어 저장되지 않습니다 · x')
  })
  it('한글로 끝나지 않는 영문 이름은 「이(가)」「을(를)」을 쓴다', () => {
    expect(assignHint(p('Bug Flow', false), [])?.text).toBe('▶ 지정하면 「Bug Flow」이(가) 개발 단계부터 시작됩니다')
    expect(assignHint(p('Bug Flow', true), [])?.text).toBe('⚠ 이 담당으로는 「Bug Flow」을(를) 시작할 수 없어 저장되지 않습니다 · x')
  })
})

// 옮기기 422(호환 안 됨)의 까닭 목록 — 다른 오류는 null.
describe('migrationReasonsOf', () => {
  it('migrationReasonsOf_incompatible_returnsReasons', () => {
    const reasons = [{ code: 'CURRENT_NODE_MISSING', nodeKey: 'work', label: '작업', message: '지금 단계 「작업」가 버전 3에 없음' }]
    const e = httpError(422, { message: 'x', errors: { code: 'WORKFLOW_MIGRATE_INCOMPATIBLE', reasons } })
    expect(migrationReasonsOf(e)).toEqual(reasons)
  })
  it('migrationReasonsOf_otherError_null', () => {
    expect(migrationReasonsOf(httpError(409, { message: 'x', errors: { code: 'WORKFLOW_STALE' } }))).toBeNull()
    expect(migrationReasonsOf(new Error('x'))).toBeNull()
  })
})

// 시작 창 선택 계산(WP-2912) — 수동 시작 정의 거르기, 낡은 선택 버리기, 일반 구성원 managerOnly 제외, 기본 단계 폴백, 기본 담당.
describe('manualStartWorkflows', () => {
  it('manualStartWorkflows_onlyEnabledPublishedManual', () => {
    const w = (id: number, extra: object = {}) => ({ id, name: 'n' + id, enabled: true, activeVersionNo: 1, manualStart: true, ...extra }) as never
    const list = [w(1), w(2, { manualStart: false }), w(3, { enabled: false }), w(4, { activeVersionNo: null })]
    expect(manualStartWorkflows(list).map((x) => x.id)).toEqual([1])
    expect(manualStartWorkflows(undefined)).toEqual([])
  })
})

describe('resolveStartWorkflowId', () => {
  it('resolveStartWorkflowId_staleFallsBackToFirst', () => {
    expect(resolveStartWorkflowId([{ id: 3 }, { id: 4 }], 4)).toBe(4)
    expect(resolveStartWorkflowId([{ id: 3 }, { id: 4 }], 9)).toBe(3)
    expect(resolveStartWorkflowId([{ id: 3 }], null)).toBe(3)
    expect(resolveStartWorkflowId([], 3)).toBeNull()
  })
})

describe('resolveStartSelection', () => {
  const u = (id: number) => ({ id, username: 'u' + id, name: 'u' + id, kind: 'HUMAN' as const })
  const n = (key: string, candidates: ReturnType<typeof u>[], managerOnly = false) => ({ key, name: key, type: 'task', roleKey: 'dev', managerOnly, candidates })
  const opts = (extra: Partial<StartOptions> = {}): StartOptions => ({
    workflowId: 3,
    manager: true,
    nodes: [n('dev', [u(11), u(12)]), n('review', [u(13)], true)],
    defaultNode: 'dev',
    defaultAssigneeIds: [11],
    ...extra,
  })

  it('resolveStartSelection_noDataIsEmpty', () => {
    const s = resolveStartSelection(undefined, null, undefined)
    expect(s.nodes).toEqual([])
    expect(s.nodeKey).toBeNull()
    expect(s.assigneeIds).toEqual([])
    expect(s.assigneeId).toBeNull()
  })

  it('resolveStartSelection_defaultsFollowServer', () => {
    const s = resolveStartSelection(opts(), null, undefined)
    expect(s.nodeKey).toBe('dev')
    expect(s.assigneeIds).toEqual([11])
    expect(s.assigneePicked).toBe(false)
  })

  it('resolveStartSelection_memberDropsManagerOnlyAndFallsBackToFirstAllowedNode', () => {
    const o = opts({ manager: false, defaultNode: 'review', defaultAssigneeIds: [13] })
    const s = resolveStartSelection(o, null, undefined)
    expect(s.nodes.map((x) => x.key)).toEqual(['dev'])
    expect(s.nodeKey).toBe('dev')
    // 기본 단계가 아니므로 서버 기본 담당(13) 이 아니라 후보 첫 사람
    expect(s.assigneeIds).toEqual([11])
    // 낡은 고른 단계(관리자 전용)는 버린다
    expect(resolveStartSelection(opts({ manager: false }), 'review', undefined).nodeKey).toBe('dev')
  })

  it('resolveStartSelection_backToDefaultNodeUsesFirstCandidate', () => {
    const o = opts({ defaultAssigneeIds: [] })
    expect(resolveStartSelection(o, null, undefined).assigneeIds).toEqual([])
    // A→B→A: 기본 단계로 돌아와도 사람이 바꾼 것이라 후보 첫 사람
    expect(resolveStartSelection(o, 'dev', undefined).assigneeIds).toEqual([11])
  })

  it('resolveStartSelection_stalePickedAssigneeDropped', () => {
    expect(resolveStartSelection(opts(), null, 12).assigneeIds).toEqual([12])
    expect(resolveStartSelection(opts(), null, 12).assigneePicked).toBe(true)
    const s = resolveStartSelection(opts(), null, 99)
    expect(s.assigneeIds).toEqual([11])
    expect(s.assigneePicked).toBe(false)
  })

  it('resolveStartSelection_multipleDefaultAssignees', () => {
    const s = resolveStartSelection(opts({ defaultAssigneeIds: [11, 12] }), null, undefined)
    expect(s.assigneeIds).toEqual([11, 12])
    expect(s.assigneeId).toBe(11)
    expect(s.extraAssignees).toBe(1)
    // 직접 고르면 한 명만
    expect(resolveStartSelection(opts({ defaultAssigneeIds: [11, 12] }), null, 12).extraAssignees).toBe(0)
  })

  // WP-2912 리뷰 후속 — 서버 기본 담당 중 지금 후보에 없는 사람(낡은 기본값)은 보내지 않는다.
  it('resolveStartSelection_defaultAssigneesFilteredByCandidates', () => {
    const s = resolveStartSelection(opts({ defaultAssigneeIds: [11, 99] }), null, undefined)
    expect(s.assigneeIds).toEqual([11])
    expect(s.extraAssignees).toBe(0)
    // 모두 빠졌으면 대기열(빈 담당)이 아니라 후보 첫 사람
    expect(resolveStartSelection(opts({ defaultAssigneeIds: [99] }), null, undefined).assigneeIds).toEqual([11])
  })

  it('startDefaultsEqual_comparesNodeAssigneesAndRuleStart', () => {
    expect(startDefaultsEqual(opts({ ruleStart: true }), opts({ ruleStart: true }))).toBe(true)
    expect(startDefaultsEqual(opts({ ruleStart: true }), opts({ ruleStart: true, defaultNode: 'review' }))).toBe(false)
    expect(startDefaultsEqual(opts({ ruleStart: true }), opts({ ruleStart: true, defaultAssigneeIds: [12] }))).toBe(false)
    expect(startDefaultsEqual(opts({ ruleStart: true }), opts({ ruleStart: false }))).toBe(false)
    expect(startDefaultsEqual(opts(), undefined)).toBe(false)
  })

  // WP-2912 리뷰 후속 — 기본값 그대로이고 서버가 규칙 시작과 같다고 할 때만 ruleDefault(인자 없이 시작).
  it('resolveStartSelection_ruleDefaultOnlyWhenUntouchedAndServerSaysSo', () => {
    expect(resolveStartSelection(opts({ ruleStart: true }), null, undefined).ruleDefault).toBe(true)
    // 옛 서버·규칙 매치 없음
    expect(resolveStartSelection(opts(), null, undefined).ruleDefault).toBe(false)
    expect(resolveStartSelection(opts({ ruleStart: false }), null, undefined).ruleDefault).toBe(false)
    // 단계를 바꿈(기본 단계로 되돌려도 사람이 고른 것)·담당을 바꿈
    expect(resolveStartSelection(opts({ ruleStart: true }), 'dev', undefined).ruleDefault).toBe(false)
    expect(resolveStartSelection(opts({ ruleStart: true }), null, 12).ruleDefault).toBe(false)
    // 일반 구성원이라 기본 단계가 빠져 다른 단계로 폴백
    expect(resolveStartSelection(opts({ ruleStart: true, manager: false, defaultNode: 'review' }), null, undefined).ruleDefault).toBe(false)
    // 기본 담당이 후보로 걸러져 줄었다
    expect(resolveStartSelection(opts({ ruleStart: true, defaultAssigneeIds: [11, 99] }), null, undefined).ruleDefault).toBe(false)
  })
})
