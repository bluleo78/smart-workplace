// WP-2615 내 읽음 전환의 SSE 반향에서 수 키 무효화만 거르는 순수 함수 — 등록·만료·대상 판정.
// 모듈 수준 상태(등록 맵)를 쓰므로 테스트마다 고유한 messageId 를 써 서로 섞이지 않게 한다.
import { describe, expect, it } from 'vitest'

import { beginOwnMailRead, endOwnMailRead, withoutOwnReadEchoCounts } from './mailOwnReadEcho'
import { invalidationTargets, type ResourceChangedPayload } from './resourceInvalidation'

/** 메일 updated 이벤트와 그 규칙이 푼 무효화 대상 — 수 키 3개·상세·연결 이슈·목록이 든다. 내 읽음 전환의 반향은 늘 actorId 가 있다. */
function mailEvent(messageId: number, actorId: number | null | undefined = 7) {
  const p: ResourceChangedPayload = { resource: 'mail', op: 'updated', accountId: 5, messageId, actorId }
  return { p, targets: invalidationTargets(p) }
}

const keysOf = (targets: { queryKey: readonly unknown[] }[]) => targets.map((t) => t.queryKey)

describe('mailOwnReadEcho', () => {
  it('등록한 메일의 반향은 수 키(안 읽은 수·탭 합계·홈 요약 exact)를 빼고 목록·상세·연결 이슈는 남긴다', () => {
    const { p, targets } = mailEvent(101)
    beginOwnMailRead(101)
    const result = withoutOwnReadEchoCounts(p, targets)
    expect(keysOf(result)).toEqual([['mail-messages', 5], ['mail-message', 101], ['mail', 'linked-issue', 101]])
  })

  it('등록하지 않은 메일 id 의 반향은 그대로 돌려준다', () => {
    const { p, targets } = mailEvent(102)
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
  })

  it('등록한 id 여도 actorId 가 null/없는 반향(분류 등 시스템 변경)은 그대로 돌려준다', () => {
    beginOwnMailRead(108)
    const sys = mailEvent(108, null)
    expect(withoutOwnReadEchoCounts(sys.p, sys.targets)).toBe(sys.targets)
    // actorId 키 자체가 없는 payload(기본값 인자에 가려지지 않게 직접 만든다).
    const p: ResourceChangedPayload = { resource: 'mail', op: 'updated', accountId: 5, messageId: 108 }
    const targets = invalidationTargets(p)
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
  })

  it('메일이 아닌 리소스나 messageId 없는 이벤트는 그대로 돌려준다', () => {
    beginOwnMailRead(103)
    const account: ResourceChangedPayload = { resource: 'mail-account', op: 'updated', accountId: 5 }
    const accountTargets = invalidationTargets(account)
    expect(withoutOwnReadEchoCounts(account, accountTargets)).toBe(accountTargets)
    const noId: ResourceChangedPayload = { resource: 'mail', op: 'updated', accountId: 5 }
    const noIdTargets = invalidationTargets(noId)
    expect(withoutOwnReadEchoCounts(noId, noIdTargets)).toBe(noIdTargets)
  })

  it('끝난 뒤 3초 안의 늦은 반향은 거르고 3초가 지나면 걸러지지 않으며 등록도 잊는다', () => {
    const { p, targets } = mailEvent(104)
    beginOwnMailRead(104)
    endOwnMailRead(104, 1000)
    expect(withoutOwnReadEchoCounts(p, targets, 3999)).not.toBe(targets)
    expect(keysOf(withoutOwnReadEchoCounts(p, targets, 3999))).toHaveLength(3)
    expect(withoutOwnReadEchoCounts(p, targets, 4001)).toBe(targets)
    // 만료로 지워졌으므로 시각을 되돌려도 다시 걸러지지 않는다.
    expect(withoutOwnReadEchoCounts(p, targets, 1500)).toBe(targets)
  })

  it('진행 중(끝나기 전)에는 시간이 지나도 계속 거른다', () => {
    const { p, targets } = mailEvent(105)
    beginOwnMailRead(105)
    const result = withoutOwnReadEchoCounts(p, targets, Date.now() + 3600_000)
    expect(keysOf(result)).toHaveLength(3)
    expect(keysOf(result)).not.toContainEqual(['mail-unread-summary'])
  })

  it('다른 id 를 끝내도 영향이 없다', () => {
    const a = mailEvent(106)
    const b = mailEvent(107)
    beginOwnMailRead(106)
    endOwnMailRead(107, 1000)
    // 106 은 진행 중이라 먼 훗날에도 거른다.
    expect(withoutOwnReadEchoCounts(a.p, a.targets, 1_000_000)).not.toBe(a.targets)
    // 107 은 끝난 뒤 3초 안에서만 거른다.
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 3000)).not.toBe(b.targets)
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 4500)).toBe(b.targets)
  })
})
