// WP-2615 내 읽음 전환의 SSE 반향에서 수 키 무효화만 거르는 순수 함수 — 등록·만료·대상 판정.
// 모듈 수준 상태(등록 맵)를 쓰므로 테스트마다 고유한 messageId 를 써 서로 섞이지 않게 한다.
import { describe, expect, it } from 'vitest'

import {
  beginOwnMailMarkAll,
  beginOwnMailRead,
  beginOwnMailReads,
  endOwnMailMarkAll,
  endOwnMailRead,
  endOwnMailReads,
  withoutOwnReadEchoCounts,
} from './mailOwnReadEcho'
import { invalidationTargets, type ResourceChangedPayload } from './resourceInvalidation'

/** 메일 updated 이벤트와 그 규칙이 푼 무효화 대상 — 수 키 3개·상세·연결 이슈·목록이 든다. 내 읽음 전환의 반향은 늘 actorId 가 있다. */
function mailEvent(messageId: number, actorId: number | null | undefined = 7) {
  const p: ResourceChangedPayload = { resource: 'mail', op: 'updated', accountId: 5, messageId, actorId }
  return { p, targets: invalidationTargets(p) }
}

const keysOf = (targets: { queryKey: readonly unknown[] }[]) => targets.map((t) => t.queryKey)

describe('mailOwnReadEcho', () => {
  it('등록한 메일의 반향은 수 키(안 읽은 수·탭 합계·홈 요약 exact)를 빼고 목록·상세·연결 이슈·펼친 대화는 남긴다', () => {
    const { p, targets } = mailEvent(101)
    beginOwnMailRead(101)
    const result = withoutOwnReadEchoCounts(p, targets)
    expect(keysOf(result)).toEqual([['mail-messages', 5], ['mail-message', 101], ['mail', 'linked-issue', 101], ['mail', 'conversation']])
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
    const result = withoutOwnReadEchoCounts(p, targets, 3999)
    expect(result).not.toBe(targets)
    expect(keysOf(result)).toHaveLength(4)

    // 같은 구성의 다른 메일 — 반향이 끝내 3초 안에 오지 않으면 걸러지지 않고, 슬롯도 잊는다.
    const late = mailEvent(109)
    beginOwnMailRead(109)
    endOwnMailRead(109, 1000)
    expect(withoutOwnReadEchoCounts(late.p, late.targets, 4001)).toBe(late.targets)
    // 만료로 지워졌으므로 시각을 되돌려도 다시 걸러지지 않는다.
    expect(withoutOwnReadEchoCounts(late.p, late.targets, 1500)).toBe(late.targets)
  })

  it('진행 중(끝나기 전)에는 시간이 지나도 계속 거른다', () => {
    const { p, targets } = mailEvent(105)
    beginOwnMailRead(105)
    const result = withoutOwnReadEchoCounts(p, targets, Date.now() + 3600_000)
    expect(keysOf(result)).toHaveLength(4)
    expect(keysOf(result)).not.toContainEqual(['mail-unread-summary'])
  })

  it('다른 id 를 끝내도 영향이 없다', () => {
    const a = mailEvent(106)
    const b = mailEvent(107)
    beginOwnMailRead(106)
    beginOwnMailRead(107)
    endOwnMailRead(107, 1000)
    // 106 은 진행 중이라 먼 훗날에도 거른다.
    expect(withoutOwnReadEchoCounts(a.p, a.targets, 1_000_000)).not.toBe(a.targets)
    // 107 은 끝난 뒤 3초 안에서만 거른다.
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 3000)).not.toBe(b.targets)
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 4500)).toBe(b.targets)
  })
})

// WP-2617 일괄·모두 읽음 — 겹친 전환은 참조 계수로, 계정 단위 반향(messageId 없음)은 계정 표지로 거른다.
/**
 * 모두 읽음의 계정 단위 반향 — messageId 없이 accountId·actorId 와 change="read-all" 이 있다(서버 mailReadAllChanged). 이동·휴지통의 계정 단위
 * 반향은 change 가 없다(change 인자에 null).
 */
function accountEvent(accountId: number, actorId: number | null | undefined = 9, change: string | null = 'read-all') {
  const p: ResourceChangedPayload = { resource: 'mail', op: 'updated', accountId, actorId, ...(change != null ? { change } : {}) }
  return { p, targets: invalidationTargets(p) }
}

// WP-2615 후속 — 반향은 내 전환 수만큼만 거르고, 그 밖의 같은 메일 변경(다른 탭·기기·AI)은 통과시킨다.
describe('mailOwnReadEcho 반향 개수 세기 (WP-2615 후속)', () => {
  it('일괄 등록은 같은 id 가 겹쳐도 표를 하나만 받는다', () => {
    const { p, targets } = mailEvent(307)
    beginOwnMailReads([307, 307])
    expect(withoutOwnReadEchoCounts(p, targets)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
    endOwnMailReads([307, 307])
    // 표를 모두 썼으니 끝난 뒤 유예 없이 슬롯이 지워진다.
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
  })

  it('전환 하나는 일치하는 반향 하나만 거르고 같은 메일의 다음 변경은 통과한다', () => {
    const { p, targets } = mailEvent(301)
    beginOwnMailRead(301)
    expect(withoutOwnReadEchoCounts(p, targets)).not.toBe(targets)
    // 내 반향은 이미 왔다 — 진행 중이어도 같은 메일의 두 번째 반향(다른 탭의 읽음 되돌림 등)은 수 키를 그대로 다시 받는다.
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
  })

  it('겹친 전환 둘이면 반향 둘을 거르고 셋째는 통과한다', () => {
    const { p, targets } = mailEvent(302)
    beginOwnMailRead(302)
    beginOwnMailRead(302)
    expect(withoutOwnReadEchoCounts(p, targets)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
  })

  it('내 반향이 응답보다 먼저 왔으면 끝난 뒤 유예 안의 다음 반향은 통과한다(남은 표 없음)', () => {
    const { p, targets } = mailEvent(303)
    beginOwnMailRead(303)
    expect(withoutOwnReadEchoCounts(p, targets, 500)).not.toBe(targets)
    endOwnMailRead(303, 1000)
    expect(withoutOwnReadEchoCounts(p, targets, 1500)).toBe(targets)
  })

  it('반향이 끝난 뒤에 와도 유예 안에서 하나만 거르고 그 뒤 반향은 통과한다', () => {
    const { p, targets } = mailEvent(304)
    beginOwnMailRead(304)
    endOwnMailRead(304, 1000)
    expect(withoutOwnReadEchoCounts(p, targets, 2000)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets, 2500)).toBe(targets)
  })

  it('시작 없이 끝만 불려도 표지를 만들지 않는다', () => {
    const { p, targets } = mailEvent(305)
    endOwnMailRead(305, 1000)
    expect(withoutOwnReadEchoCounts(p, targets, 1500)).toBe(targets)
  })

  it('옛 전환이 남긴 오지 않은 표는 유예가 지난 뒤 새 전환에 이어지지 않는다', () => {
    const { p, targets } = mailEvent(306)
    beginOwnMailRead(306, 500)
    endOwnMailRead(306, 1000) // 반향이 오지 않은 채 유예(4000)가 지났다
    beginOwnMailRead(306, 5000) // 새 전환 — 표는 하나뿐이어야 한다
    expect(withoutOwnReadEchoCounts(p, targets, 5100)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets, 5200)).toBe(targets)
  })

  it('계정 표지도 모두 읽음 하나에 반향 하나만 거른다', () => {
    const { p, targets } = accountEvent(61)
    beginOwnMailMarkAll(61)
    expect(withoutOwnReadEchoCounts(p, targets)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets)).toBe(targets)
  })
})

describe('mailOwnReadEcho 참조 계수·계정 표지 (WP-2617)', () => {
  it('겹친 두 전환 중 먼저 끝나도 뒤 전환이 진행 중이면 계속 거른다', () => {
    const { p, targets } = mailEvent(201)
    beginOwnMailRead(201)
    beginOwnMailRead(201)
    endOwnMailRead(201, 1000)
    expect(withoutOwnReadEchoCounts(p, targets, 1_000_000)).not.toBe(targets)
    endOwnMailRead(201, 2000)
    expect(withoutOwnReadEchoCounts(p, targets, 4999)).not.toBe(targets)
    expect(withoutOwnReadEchoCounts(p, targets, 5001)).toBe(targets)
  })

  it('계정 단위 표지: 내 모두 읽음 반향의 수 키와 목록 키를 거른다', () => {
    const { p, targets } = accountEvent(7)
    beginOwnMailMarkAll(7)
    const result = withoutOwnReadEchoCounts(p, targets)
    expect(result).not.toBe(targets)
    // 목록(`['mail-messages', 7]`)도 뺀다 — 모두 읽음이 끝나며 직접 다시 받는다. 펼친 대화(WP-2982)는 그 경로가 받지 않아 남긴다.
    expect(keysOf(result)).toEqual([['mail', 'conversation']])
    expect(keysOf(targets)).toContainEqual(['mail-messages', 7])
    expect(keysOf(targets).length).toBeGreaterThan(1)
  })

  it('계정 단위 표지가 있어도 change 가 없는(이동·휴지통 등) 계정 단위 반향은 거르지 않는다', () => {
    beginOwnMailMarkAll(51)
    const moved = accountEvent(51, 9, null)
    expect(withoutOwnReadEchoCounts(moved.p, moved.targets)).toBe(moved.targets)
    const other = accountEvent(51, 9, 'notify-mode')
    expect(withoutOwnReadEchoCounts(other.p, other.targets)).toBe(other.targets)
  })

  it('메일 id 표지의 반향은 목록 키를 남긴다(수 키만 거른다)', () => {
    const { p, targets } = mailEvent(52)
    beginOwnMailRead(52)
    expect(keysOf(withoutOwnReadEchoCounts(p, targets))).toContainEqual(['mail-messages', 5])
  })

  it('계정 단위 표지는 다른 계정·actorId 없음·messageId 있는 반향을 거르지 않는다', () => {
    beginOwnMailMarkAll(21)
    const other = accountEvent(8)
    expect(withoutOwnReadEchoCounts(other.p, other.targets)).toBe(other.targets)
    const sys = accountEvent(21, null)
    expect(withoutOwnReadEchoCounts(sys.p, sys.targets)).toBe(sys.targets)
    const withId = mailEvent(222) // accountId 5 — 계정 21 표지와도, 메일 id 등록과도 무관
    expect(withoutOwnReadEchoCounts(withId.p, withId.targets)).toBe(withId.targets)
    const pOnAcct: ResourceChangedPayload = { resource: 'mail', op: 'updated', accountId: 21, messageId: 223, actorId: 9 }
    const tOnAcct = invalidationTargets(pOnAcct)
    expect(withoutOwnReadEchoCounts(pOnAcct, tOnAcct)).toBe(tOnAcct)
  })

  it('메일 id 키와 계정 키는 섞이지 않는다', () => {
    // 앞 테스트가 계정 7 표지를 열어 둔 채라 다른 id(41·42)를 쓴다 — 모듈 수준 상태가 섞이지 않게.
    beginOwnMailRead(41)
    const acct = accountEvent(41)
    expect(withoutOwnReadEchoCounts(acct.p, acct.targets)).toBe(acct.targets)
    beginOwnMailMarkAll(42)
    const msg = mailEvent(42)
    expect(withoutOwnReadEchoCounts(msg.p, msg.targets)).toBe(msg.targets)
  })

  it('계정 표지도 끝난 뒤 3초 안에서만 거르고 겹친 두 번째가 진행 중이면 계속 거른다', () => {
    const a = accountEvent(31)
    beginOwnMailMarkAll(31)
    endOwnMailMarkAll(31, 1000)
    expect(withoutOwnReadEchoCounts(a.p, a.targets, 3999)).not.toBe(a.targets)
    expect(withoutOwnReadEchoCounts(a.p, a.targets, 4001)).toBe(a.targets)

    const b = accountEvent(32)
    beginOwnMailMarkAll(32)
    beginOwnMailMarkAll(32)
    endOwnMailMarkAll(32, 1000)
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 1_000_000)).not.toBe(b.targets)
    endOwnMailMarkAll(32, 2000)
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 4999)).not.toBe(b.targets)
    expect(withoutOwnReadEchoCounts(b.p, b.targets, 5001)).toBe(b.targets)
  })

  it('슬롯이 많이 쌓이면 begin 에서 만료된 슬롯만 쓸어내고 진행 중인 슬롯은 남긴다', () => {
    // 반향이 오지 않은 채 유예가 지난 슬롯 250개(시각 1000 에 끝남 — 실제 시각보다 훨씬 이전) + 진행 중 슬롯 1개.
    beginOwnMailRead(6999)
    for (let i = 0; i < 250; i++) {
      beginOwnMailRead(7000 + i)
      endOwnMailRead(7000 + i, 1000)
    }
    // 문턱을 넘은 begin 이 만료 슬롯을 지운다 — 시각 1500 은 슬롯이 남았다면 유예(4000) 안이라 걸렀을 텐데 더는 거르지 않는다.
    const old = mailEvent(7000)
    beginOwnMailRead(9000)
    expect(withoutOwnReadEchoCounts(old.p, old.targets, 1500)).toBe(old.targets)
    // 진행 중 슬롯은 남는다.
    const live = mailEvent(6999)
    expect(withoutOwnReadEchoCounts(live.p, live.targets, Date.now() + 3600_000)).not.toBe(live.targets)
  })
})
