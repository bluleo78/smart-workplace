// 대화 묶음 목록 판정(WP-2982) — 묶어 받을 보기·묶음 행 판정·참여자 글·펼침 상태 정리.
import { describe, expect, test } from 'vitest'

import { conversationSummary, summary } from '../../e2e/factories/mail.factory'
import { conversationUnread, expandRow, expandRowIds, isConversationRow, participantLabel, pruneExpanded, shouldGroup } from './mailConversation'

const plain = { flaggedView: false, trashView: false, search: '' }

describe('shouldGroup', () => {
  test('한 통씩이면 어느 보기에서도 묶지 않는다', () => {
    expect(shouldGroup('MESSAGE', plain)).toBe(false)
  })
  test('대화로 묶기면 보통 보기에서 묶는다', () => {
    expect(shouldGroup('CONVERSATION', plain)).toBe(true)
  })
  test('별표 모아 보기·휴지통·검색에서는 묶지 않는다', () => {
    expect(shouldGroup('CONVERSATION', { ...plain, flaggedView: true })).toBe(false)
    expect(shouldGroup('CONVERSATION', { ...plain, trashView: true })).toBe(false)
    expect(shouldGroup('CONVERSATION', { ...plain, search: '견적' })).toBe(false)
  })
})

describe('isConversationRow', () => {
  test('2통 이상 대화만 묶음 행이다', () => {
    expect(isConversationRow(conversationSummary({ conversation: { messageCount: 2 } }))).toBe(true)
    expect(isConversationRow(conversationSummary({ conversation: { messageCount: 1 } }))).toBe(false)
    expect(isConversationRow(summary())).toBe(false)
    expect(isConversationRow(summary({ conversation: null }))).toBe(false)
  })
})

describe('participantLabel', () => {
  test('이름, 없으면 주소, 나는 「나」로 잇는다', () => {
    expect(
      participantLabel([
        { address: 'kim@example.com', name: '김철수', me: false },
        { address: 'lee@example.com', name: null, me: false },
        { address: 'me@example.com', name: '내 계정', me: true },
      ]),
    ).toBe('김철수, lee@example.com, 나')
  })
  test('나는 여러 번 나와도 하나만', () => {
    expect(
      participantLabel([
        { address: 'me@example.com', name: null, me: true },
        { address: 'kim@example.com', name: '김철수', me: false },
        { address: 'me2@example.com', name: '내 별칭', me: true },
      ]),
    ).toBe('나, 김철수')
  })
})

describe('pruneExpanded', () => {
  test('목록에 남은 id 만 유지한다', () => {
    expect([...pruneExpanded(new Set([1, 2, 3]), new Set([3, 4, 1]))]).toEqual([1, 3])
  })
  test('빠진 것이 없으면 같은 집합을 돌려준다(렌더 중 상태 맞추기가 돌지 않게)', () => {
    const s = new Set([1, 2])
    expect(pruneExpanded(s, new Set([2, 1, 5]))).toBe(s)
  })
})

// WP-2982 대화 단위 작업 — 고른 행 id 를 실제로 처리할 메일 id 로 푼다(묶음 행은 지금 메일함의 대화 메일 전부).
describe('expandRowIds', () => {
  const group = conversationSummary({ id: 3, conversation: { folderMessageIds: [3, 2, 1] } })
  const plainRow = summary({ id: 10 })
  test('묶음 행은 folderMessageIds 로, 보통 행은 그대로 — 고른 순서를 지킨다', () => {
    expect(expandRowIds([10, 3], [group, plainRow])).toEqual({ ids: [10, 3, 2, 1], truncated: false })
  })
  test('겹치는 id 는 한 번만 — 처음 나온 자리에 둔다', () => {
    const other = conversationSummary({ id: 2, conversation: { folderMessageIds: [2, 5] } })
    expect(expandRowIds([3, 2, 1], [group, other])).toEqual({ ids: [3, 2, 1, 5], truncated: false })
  })
  test('목록에 없는 id·1통짜리 대화 행은 그대로 둔다', () => {
    const single = conversationSummary({ id: 7, conversation: { messageCount: 1, folderMessageIds: [7, 8] } })
    expect(expandRowIds([99, 7], [single])).toEqual({ ids: [99, 7], truncated: false })
  })
  test('잘린 묶음이 하나라도 있으면 truncated', () => {
    const cut = conversationSummary({ id: 4, conversation: { folderMessageIds: [4], folderMessageTruncated: true } })
    expect(expandRowIds([10, 4], [plainRow, cut]).truncated).toBe(true)
    // 고르지 않은 잘린 묶음은 상관없다.
    expect(expandRowIds([10], [plainRow, cut]).truncated).toBe(false)
  })
})

describe('conversationUnread', () => {
  test('대화 기준 안 읽음이 있으면 그 값, 없으면 이 메일의 읽음으로 정한다', () => {
    expect(conversationUnread(conversationSummary({ seen: true, conversation: { unread: true } }))).toBe(true)
    expect(conversationUnread(conversationSummary({ seen: false, conversation: { unread: false } }))).toBe(false)
    expect(conversationUnread(summary({ seen: false, conversation: null }))).toBe(true)
    expect(conversationUnread(summary({ seen: true, conversation: null }))).toBe(false)
  })
})

describe('expandRow', () => {
  test('묶음 행은 folderMessageIds(겹침 없이)·잘림 여부로, 보통 행·1통짜리 대화는 그 한 통으로 — expandRowIds 와 같다', () => {
    const group = conversationSummary({ id: 3, conversation: { folderMessageIds: [3, 2, 2, 1], folderMessageTruncated: true } })
    const single = conversationSummary({ id: 7, conversation: { messageCount: 1, folderMessageIds: [7, 8] } })
    const plainRow = summary({ id: 10 })
    for (const m of [group, single, plainRow]) expect(expandRow(m)).toEqual(expandRowIds([m.id], [m]))
    expect(expandRow(group)).toEqual({ ids: [3, 2, 1], truncated: true })
    expect(expandRow(plainRow)).toEqual({ ids: [10], truncated: false })
  })
})
