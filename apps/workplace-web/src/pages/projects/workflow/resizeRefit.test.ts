import { describe, expect, it } from 'vitest'

import { resizeRefitAction } from './resizeRefit'

// WP-3147: 서랍이 열린 채 캔버스 크기가 바뀔 때 무엇을 할지 정하는 판정 테스트.
describe('resizeRefitAction', () => {
  it('서랍이 닫혀 있고 만지지 않았으면 처음 맞춤을 다시 한다', () => {
    expect(
      resizeRefitAction({ drawerOpen: false, selectedKey: null, sheetOpen: false, viewTouched: false, lateKey: null }),
    ).toEqual({ kind: 'fit' })
  })

  it('서랍이 닫혀 있어도 사용자가 시야를 옮겼으면 아무것도 하지 않는다', () => {
    expect(
      resizeRefitAction({ drawerOpen: false, selectedKey: null, sheetOpen: false, viewTouched: true, lateKey: null }),
    ).toEqual({ kind: 'none' })
  })

  it('노드 서랍이 열려 있고 만지지 않았으면 맞춘 시야 기준으로 노드를 드러낸다', () => {
    expect(
      resizeRefitAction({ drawerOpen: true, selectedKey: 'triage', sheetOpen: false, viewTouched: false, lateKey: null }),
    ).toEqual({ kind: 'fitReveal', key: 'triage' })
  })

  it('노드 서랍이 열려 있고 시야를 만졌으면 최소 이동으로 노드만 드러낸다', () => {
    expect(
      resizeRefitAction({ drawerOpen: true, selectedKey: 'triage', sheetOpen: false, viewTouched: true, lateKey: null }),
    ).toEqual({ kind: 'reveal', key: 'triage', animate: false })
  })

  it('시트가 열려 있고 막 고른 노드가 있으면(lateKey) 그 노드를 드러낸다', () => {
    expect(
      resizeRefitAction({ drawerOpen: true, selectedKey: 'triage', sheetOpen: true, viewTouched: false, lateKey: 'triage' }),
    ).toEqual({ kind: 'reveal', key: 'triage', animate: true })
  })

  it('노드 서랍을 막 연 직후(lateKey 가 고른 노드)에 시야를 만졌으면 부드럽게 드러낸다', () => {
    expect(
      resizeRefitAction({ drawerOpen: true, selectedKey: 'triage', sheetOpen: false, viewTouched: true, lateKey: 'triage' }),
    ).toEqual({ kind: 'reveal', key: 'triage', animate: true })
  })

  it('시트가 열려 있고 lateKey 가 없으면 아무것도 하지 않는다', () => {
    expect(
      resizeRefitAction({ drawerOpen: true, selectedKey: 'triage', sheetOpen: true, viewTouched: false, lateKey: null }),
    ).toEqual({ kind: 'none' })
  })

  it('개요 서랍이 열려 있으면(고른 노드 없음) 크기 변화로 아무것도 하지 않는다', () => {
    expect(
      resizeRefitAction({ drawerOpen: true, selectedKey: null, sheetOpen: false, viewTouched: false, lateKey: null }),
    ).toEqual({ kind: 'none' })
  })
})
