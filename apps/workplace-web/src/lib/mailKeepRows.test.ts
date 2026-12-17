import { describe, expect, it } from 'vitest'

import type { EmailMessageSummary } from '@/types/mailMessage'

import { markSeenInKept, mergeKeptRows, withKeptRow, withOpenRow } from './mailKeepRows'

const row = (id: number, receivedAt: string, seen = false): EmailMessageSummary => ({
  id, accountId: 1, threadId: `t${id}`, fromAddress: 'a@b', fromName: null, subject: `s${id}`, snippet: null,
  receivedAt, seen, flagged: false, hasAttachment: false, aiCategory: null, aiNeedsReply: null, categoryPending: false,
})

describe('mergeKeptRows', () => {
  it('재조회 결과에 빠진 "연 메일"을 이전 행으로 되살려 수신 시각 순으로 끼운다', () => {
    const kept = new Map([[2, row(2, '2026-10-03T02:00:00Z', true)]])
    const next = [row(3, '2026-10-03T03:00:00Z'), row(1, '2026-10-03T01:00:00Z')]
    expect(mergeKeptRows(next, kept)?.map((r) => r.id)).toEqual([3, 2, 1])
  })
  it('유지 대상이 아니면 그대로', () => {
    const next = [row(1, '2026-10-03T01:00:00Z')]
    expect(mergeKeptRows(next, new Map())?.map((r) => r.id)).toEqual([1])
  })
  it('next 가 undefined(로딩)면 undefined', () => {
    expect(mergeKeptRows(undefined, new Map([[1, row(1, '2026-10-03T01:00:00Z')]]))).toBeUndefined()
  })
  it('이미 있으면 새 데이터를 쓴다(중복 없음)', () => {
    const kept = new Map([[1, row(1, '2026-10-03T01:00:00Z')]])
    const next = [row(1, '2026-10-03T01:00:00Z', true)]
    const out = mergeKeptRows(next, kept)
    expect(out).toHaveLength(1)
    expect(out?.[0].seen).toBe(true)
  })
  // WP-2982 대화 묶음 — 같은 대화가 서버 목록에 다른 대표로 있으면 옛 대표 사본을 되살리지 않는다.
  const conv = (r: EmailMessageSummary, folderMessageIds: number[]): EmailMessageSummary => ({
    ...r,
    conversation: { messageCount: folderMessageIds.length, participants: [], unread: true, folderMessageIds, folderMessageTruncated: false },
  })
  it('대표가 바뀐 같은 대화(사본 id 가 서버 묶음의 메일)면 사본을 버린다', () => {
    const kept = new Map([[3, conv(row(3, '2026-10-03T03:00:00Z', true), [3, 2, 1])]])
    const next = [conv(row(2, '2026-10-03T02:00:00Z'), [2])]
    expect(mergeKeptRows(next, kept)?.map((r) => r.id)).toEqual([2])
  })
  it('서버 행이 사본 묶음의 메일이면(서버 쪽 folderMessageIds 가 잘렸어도) 사본을 버린다', () => {
    const kept = new Map([[3, conv(row(3, '2026-10-03T03:00:00Z', true), [3, 2, 1])]])
    const next = [conv(row(2, '2026-10-03T02:00:00Z'), [])]
    expect(mergeKeptRows(next, kept)?.map((r) => r.id)).toEqual([2])
  })
  it('다른 대화의 사본은 그대로 되살린다', () => {
    const kept = new Map([[3, conv(row(3, '2026-10-03T03:00:00Z', true), [3, 1])]])
    const next = [conv(row(5, '2026-10-03T05:00:00Z'), [5, 4])]
    expect(mergeKeptRows(next, kept)?.map((r) => r.id)).toEqual([5, 3])
  })
  it('같은 대화의 사본이 둘이면 나중에 넣은(지금) 사본 하나만 되살린다', () => {
    // C(3) 를 열어 남긴 사본 뒤에 B(2) 를 읽어 남긴 사본 — 서버가 대화를 뺐어도 한 줄이어야 한다.
    const kept = new Map([
      [3, conv(row(3, '2026-10-03T03:00:00Z', true), [3, 2, 1])],
      [2, conv(row(2, '2026-10-03T02:00:00Z', true), [2, 1])],
    ])
    expect(mergeKeptRows([], kept)?.map((r) => r.id)).toEqual([2])
  })
})

describe('markSeenInKept', () => {
  const kept = new Map([
    [1, row(1, '2026-10-03T01:00:00Z')],
    [2, row(2, '2026-10-03T02:00:00Z')],
  ])
  it("'all' 이면 모든 유지 행의 seen 을 바꾸고 원본은 건드리지 않는다", () => {
    const out = markSeenInKept(kept, 'all', true)
    expect([...out.values()].map((r) => r.seen)).toEqual([true, true])
    expect(out).not.toBe(kept)
    expect(kept.get(1)?.seen).toBe(false)
  })
  it('ids 에 있는 행만 바꾸고 없는 id 는 새로 넣지 않는다', () => {
    const out = markSeenInKept(kept, [2, 9], true)
    expect(out.get(1)?.seen).toBe(false)
    expect(out.get(2)?.seen).toBe(true)
    expect(out.has(9)).toBe(false)
  })
})

describe('withOpenRow', () => {
  it('열린 행을 끼운 새 Map — 원본은 건드리지 않는다', () => {
    const kept = new Map<number, EmailMessageSummary>()
    const open = row(2, '2026-10-03T02:00:00Z')
    const out = withOpenRow(kept, open)
    expect(out?.get(2)).toBe(open)
    expect(kept.size).toBe(0)
    expect(withOpenRow(undefined, open)?.get(2)).toBe(open)
  })
  it('이미 유지 중이면 유지 스냅샷이 우선(열린 행으로 덮지 않는다)', () => {
    const kept = new Map([[2, row(2, '2026-10-03T02:00:00Z', true)]])
    expect(withOpenRow(kept, row(2, '2026-10-03T02:00:00Z'))).toBe(kept)
  })
  it('열린 행이 없으면 그대로', () => {
    const kept = new Map<number, EmailMessageSummary>()
    expect(withOpenRow(kept, undefined)).toBe(kept)
  })
})

describe('withKeptRow', () => {
  const conv = (r: EmailMessageSummary, folderMessageIds: number[]): EmailMessageSummary => ({
    ...r,
    conversation: { messageCount: folderMessageIds.length, participants: [], unread: false, folderMessageIds, folderMessageTruncated: false },
  })
  it('같은 대화의 옛 사본을 빼고 새 사본을 넣는다(다른 행은 그대로, 원본은 건드리지 않는다)', () => {
    const kept = new Map([
      [3, conv(row(3, '2026-10-03T03:00:00Z', true), [3, 2, 1])],
      [9, row(9, '2026-10-03T09:00:00Z', true)],
    ])
    const out = withKeptRow(kept, 2, conv(row(2, '2026-10-03T02:00:00Z', true), [2, 1]))
    expect([...out.keys()]).toEqual([9, 2])
    expect([...kept.keys()]).toEqual([3, 9])
  })
  it('같은 id 면 값만 바꾼다', () => {
    const kept = new Map([[3, row(3, '2026-10-03T03:00:00Z')]])
    expect(withKeptRow(kept, 3, row(3, '2026-10-03T03:00:00Z', true)).get(3)?.seen).toBe(true)
  })
})
