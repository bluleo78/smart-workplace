import { describe, expect, test } from 'vitest'

import { reassignScopeOf } from './workflows'

// WP-2698: 담당 바꾸기 범위 판정 — 서버 view 의 reassignScope 를 우선하고, 칸이 없는 옛 서버 응답만 옛 규칙으로 되돌아간다.
describe('reassignScopeOf', () => {
  test('viewScope_ANY_그대로', () => {
    expect(reassignScopeOf('ANY', { roleKey: null })).toBe('ANY')
  })

  test('viewScope_null_옛규칙으로_되돌아가지_않는다', () => {
    expect(reassignScopeOf(null, { roleKey: 'dev' })).toBeNull()
  })

  test('viewScope_없음_역할있으면_ROLE', () => {
    expect(reassignScopeOf(undefined, { roleKey: 'dev' })).toBe('ROLE')
  })

  test('viewScope_없음_직접지정이면_DIRECT', () => {
    expect(reassignScopeOf(undefined, { assignDirect: true })).toBe('DIRECT')
  })

  test('viewScope_없음_역할도_직접지정도_없으면_null', () => {
    expect(reassignScopeOf(undefined, { roleKey: null })).toBeNull()
  })
})
