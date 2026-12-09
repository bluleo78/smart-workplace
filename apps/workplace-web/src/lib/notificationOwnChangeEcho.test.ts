// WP-2619 내 알림 읽음·보관 변경의 SSE 자기 반향 판정 — 등록·만료·id 매칭.
import { beforeEach, describe, expect, it } from 'vitest'

import {
  beginOwnNotificationChange,
  endOwnNotificationChange,
  isOwnNotificationEcho,
  resetOwnNotificationChanges,
} from './notificationOwnChangeEcho'
import type { ResourceChangedPayload } from './resourceInvalidation'

const ev = (ids: number[] | undefined, extra: Partial<ResourceChangedPayload> = {}): ResourceChangedPayload => ({
  resource: 'notification',
  op: 'updated',
  ids,
  actorId: 7,
  ...extra,
})

describe('notificationOwnChangeEcho', () => {
  beforeEach(() => resetOwnNotificationChanges())

  it('등록이 없으면 거르지 않는다', () => {
    expect(isOwnNotificationEcho(ev([12]))).toBe(false)
  })

  it('ids 등록 진행 중 같은 id 반향은 거른다', () => {
    beginOwnNotificationChange({ kind: 'ids', ids: [12] })
    expect(isOwnNotificationEcho(ev([12]))).toBe(true)
  })

  it('다른 id 가 섞인 반향은 거르지 않는다', () => {
    beginOwnNotificationChange({ kind: 'ids', ids: [12] })
    expect(isOwnNotificationEcho(ev([12, 13]))).toBe(false)
  })

  it('끝난 뒤 3초 안은 거르고 3초 넘으면 거르지 않는다', () => {
    const t = beginOwnNotificationChange({ kind: 'ids', ids: [12] })
    endOwnNotificationChange(t, undefined, 1000)
    expect(isOwnNotificationEcho(ev([12]), 3999)).toBe(true)
    expect(isOwnNotificationEcho(ev([12]), 4001)).toBe(false)
  })

  it('all 등록은 ids 가 빈 반향만 거른다', () => {
    beginOwnNotificationChange({ kind: 'all' })
    expect(isOwnNotificationEcho(ev([5]))).toBe(false)
    expect(isOwnNotificationEcho(ev(undefined))).toBe(true)
  })

  it('any 등록은 ids 와 상관없이 거르고, end 에서 ids 로 좁힌다', () => {
    const t = beginOwnNotificationChange({ kind: 'any' })
    expect(isOwnNotificationEcho(ev([5]))).toBe(true)
    endOwnNotificationChange(t, [7])
    expect(isOwnNotificationEcho(ev([5]))).toBe(false)
    expect(isOwnNotificationEcho(ev([7]))).toBe(true)
  })

  it('actorId 없음·created·deleted·다른 자원은 거르지 않는다', () => {
    beginOwnNotificationChange({ kind: 'any' })
    expect(isOwnNotificationEcho(ev([1], { actorId: null }))).toBe(false)
    expect(isOwnNotificationEcho(ev([1], { actorId: undefined }))).toBe(false)
    expect(isOwnNotificationEcho(ev([1], { op: 'created' }))).toBe(false)
    expect(isOwnNotificationEcho(ev([1], { op: 'deleted' }))).toBe(false)
    expect(isOwnNotificationEcho(ev([1], { resource: 'mail' }))).toBe(false)
  })

  // WP-2619 리뷰: 반향은 다른 탭의 같은 변경과 모양이 같다 — 한 변경의 반향은 한 번만 걸러 유예 중 다른 탭의 변경은 반영되게 한다.
  it('ids 등록은 같은 id 반향을 한 번만 거른다(두 번째는 다른 탭의 변경)', () => {
    const t1 = beginOwnNotificationChange({ kind: 'ids', ids: [12] })
    endOwnNotificationChange(t1, undefined, 1000)
    expect(isOwnNotificationEcho(ev([12]), 1500)).toBe(true)
    expect(isOwnNotificationEcho(ev([12]), 1600)).toBe(false)
  })

  it('all 등록은 ids 없는 반향을 한 번만 거른다', () => {
    const t1 = beginOwnNotificationChange({ kind: 'all' })
    expect(isOwnNotificationEcho(ev([]), 500)).toBe(true)
    endOwnNotificationChange(t1, undefined, 1000)
    expect(isOwnNotificationEcho(ev([]), 1500)).toBe(false)
  })

  it('되돌리기처럼 반향이 묶음으로 나뉘어 와도 id 마다 한 번씩 거른다', () => {
    beginOwnNotificationChange({ kind: 'ids', ids: [1, 2, 3] })
    expect(isOwnNotificationEcho(ev([1, 2]))).toBe(true)
    expect(isOwnNotificationEcho(ev([3]))).toBe(true)
    expect(isOwnNotificationEcho(ev([1]))).toBe(false)
  })

  it('보관 진행 중 이미 거른 id 는 응답으로 좁힐 때 다시 기다리지 않는다', () => {
    const t1 = beginOwnNotificationChange({ kind: 'any' })
    expect(isOwnNotificationEcho(ev([5, 6]), 500)).toBe(true)
    endOwnNotificationChange(t1, [5, 6], 1000)
    expect(isOwnNotificationEcho(ev([5]), 1500)).toBe(false)
  })

  it('보관 진행 중에도 ids 없는 반향(다른 탭의 모두 읽음)은 거르지 않는다', () => {
    beginOwnNotificationChange({ kind: 'any' })
    expect(isOwnNotificationEcho(ev([]))).toBe(false)
  })
})
