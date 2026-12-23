// 멈춘 까닭 문구(WP-2246·WP-3035) — rule 은 UNRESPONSIVE 로 두고 cause(OFFLINE)로 머리말·제목을 가르는 순수 변환.
import { describe, expect, it } from 'vitest'

import { actionRequiredTitle } from './agentWork'
import { isUnassignedCause, OFFLINE_LABEL, suspendReasonText, UNASSIGNED_LABEL, UNRESPONSIVE_LABEL, unresponsiveLabel } from './suspendReason'

describe('suspendReasonText', () => {
  it('UNRESPONSIVE 는 「담당 AI 반응 없음 — 설명」', () => {
    expect(suspendReasonText({ rule: 'UNRESPONSIVE', message: '30분 동안' })).toBe(`${UNRESPONSIVE_LABEL} — 30분 동안`)
  })
  it('cause OFFLINE 이면 「담당 AI 오프라인 — 설명」', () => {
    expect(suspendReasonText({ rule: 'UNRESPONSIVE', cause: 'OFFLINE', message: '담당 AI 봇 2시간째 오프라인' })).toBe(`${OFFLINE_LABEL} — 담당 AI 봇 2시간째 오프라인`)
  })
  it('cause 가 PICKUP·null·없음이면 기존 머리말', () => {
    expect(suspendReasonText({ rule: 'UNRESPONSIVE', cause: 'PICKUP', message: 'x' })).toBe('담당 AI 반응 없음 — x')
    expect(suspendReasonText({ rule: 'UNRESPONSIVE', cause: null, message: 'x' })).toBe('담당 AI 반응 없음 — x')
  })
  it('차단·실패는 message 그대로, 메시지가 없으면 null', () => {
    expect(suspendReasonText({ rule: 'BLOCKED', message: '막힘' })).toBe('막힘')
    expect(suspendReasonText({ rule: 'UNRESPONSIVE', cause: 'OFFLINE', message: null })).toBeNull()
  })
})

describe('unresponsiveLabel · actionRequiredTitle', () => {
  it('OFFLINE 만 오프라인 머리말', () => {
    expect(unresponsiveLabel('OFFLINE')).toBe('담당 AI 오프라인')
    expect(unresponsiveLabel('SILENCE')).toBe('담당 AI 반응 없음')
    expect(unresponsiveLabel(undefined)).toBe('담당 AI 반응 없음')
  })
  it('제목은 cause OFFLINE 일 때만 오프라인을 덧붙인다', () => {
    expect(actionRequiredTitle('개발')).toBe('개발 — 조치 필요')
    expect(actionRequiredTitle('개발', 'PICKUP')).toBe('개발 — 조치 필요')
    expect(actionRequiredTitle('개발', 'OFFLINE')).toBe('개발 — 조치 필요 — 담당 AI 오프라인')
  })
})

// WP-3243 — 담당 없음: AI 작업 단계 담당이 0명이라 멈춘 실행. 말머리·제목이 「담당 없음」.
describe('담당 없음 까닭 (WP-3243)', () => {
  it('UNASSIGNED 상수·판정', () => {
    expect(UNASSIGNED_LABEL).toBe('담당 없음')
    expect(isUnassignedCause('UNASSIGNED')).toBe(true)
    expect(isUnassignedCause('OFFLINE')).toBe(false)
    expect(isUnassignedCause(null)).toBe(false)
    expect(unresponsiveLabel('UNASSIGNED')).toBe('담당 없음')
  })
  it('까닭 줄은 「담당 없음 — 설명」', () => {
    expect(suspendReasonText({ rule: 'UNRESPONSIVE', cause: 'UNASSIGNED', message: '봇 가 …' })).toBe('담당 없음 — 봇 가 …')
  })
  it('제목은 「노드 — 조치 필요 — 담당 없음」', () => {
    expect(actionRequiredTitle('개발', 'UNASSIGNED')).toBe('개발 — 조치 필요 — 담당 없음')
  })
})
