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

  // WP-2619 리뷰 후속 1: 서버는 바뀐 것이 없으면 반향을 보내지 않는다 — 빈 id 로 끝내면 등록을 바로 지워 다른 탭 변경을 삼키지 않는다.
  it('바뀐 것 없음(빈 id)으로 끝낸 ids·all 등록은 유예 없이 지운다', () => {
    const t1 = beginOwnNotificationChange({ kind: 'ids', ids: [12] })
    endOwnNotificationChange(t1, [], 1000)
    expect(isOwnNotificationEcho(ev([12]), 1500)).toBe(false)
    const t2 = beginOwnNotificationChange({ kind: 'all' })
    endOwnNotificationChange(t2, [], 1000)
    expect(isOwnNotificationEcho(ev([]), 1500)).toBe(false)
  })

  // WP-2619 리뷰 후속 2: 'any' 는 시작부터 10초까지만 반향을 통째로 삼킨다.
  it('보관 진행 중 any 등록은 시작 10초 뒤부터 반향을 삼키지 않는다', () => {
    beginOwnNotificationChange({ kind: 'any' }, 1000)
    expect(isOwnNotificationEcho(ev([5]), 11000)).toBe(true)
    expect(isOwnNotificationEcho(ev([6]), 11001)).toBe(false)
  })

  it('상한 뒤 삼키지 않은 반향의 id 도 응답으로 좁힐 때 다시 기다리지 않는다', () => {
    const t = beginOwnNotificationChange({ kind: 'any' }, 0)
    expect(isOwnNotificationEcho(ev([5, 6]), 11000)).toBe(false)
    endOwnNotificationChange(t, [5, 6], 12000)
    // 이미 받은 반향이라 등록이 남지 않는다 — 다른 탭의 같은 id 변경은 반영된다.
    expect(isOwnNotificationEcho(ev([5]), 12500)).toBe(false)
  })

  // WP-2619 리뷰 후속 3: any 갈래로 삼킨 반향에 든 다른 ids 등록의 id 는 받은 것으로 지운다.
  it('any 갈래로 삼킨 반향의 id 는 ids 등록에서도 지워 다음 반향을 또 삼키지 않는다', () => {
    const t1 = beginOwnNotificationChange({ kind: 'ids', ids: [12] }, 0)
    endOwnNotificationChange(t1, undefined, 100)
    const ta = beginOwnNotificationChange({ kind: 'any' }, 100)
    // 12 는 읽음 등록, 13 은 모름 — any 갈래가 삼킨다.
    expect(isOwnNotificationEcho(ev([12, 13]), 200)).toBe(true)
    // 보관이 아무것도 보관하지 않고 끝나 any 등록이 지워진 뒤에도, 12 는 이미 받았으니 다음 12 반향(다른 탭)은 거르지 않는다.
    endOwnNotificationChange(ta, [], 250)
    expect(isOwnNotificationEcho(ev([12]), 300)).toBe(false)
  })
})
