import { describe, expect, it } from 'vitest'

import { canCancelRunningStatus, isQuestionPathNode } from './workflow'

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
