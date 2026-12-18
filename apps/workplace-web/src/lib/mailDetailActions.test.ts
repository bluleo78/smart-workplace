import { describe, expect, it } from 'vitest'

import { type MailDetailActionAvail, splitMailDetailActions } from './mailDetailActions'

const NONE: MailDetailActionAvail = { archive: false, move: false, trash: false, restore: false, permanentDelete: false, category: false, zoom: false, ai: false }

describe('splitMailDetailActions', () => {
  it('받은편지함 — 밖 5개, 더보기에 나머지를 정해진 순서로 둔다', () => {
    const r = splitMailDetailActions({ ...NONE, archive: true, move: true, trash: true, category: true, zoom: true, ai: true })
    expect(r.outside).toEqual(['reply', 'replyAll', 'forward', 'flag', 'trash'])
    expect(r.more).toEqual(['markUnread', 'archive', 'move', 'category', 'zoom', 'aiReplyDraft', 'aiIssue'])
  })

  it('보낸편지함 — 삭제만 있고 분류가 없으면 더보기는 안 읽음뿐이다', () => {
    const r = splitMailDetailActions({ ...NONE, trash: true })
    expect(r.outside).toEqual(['reply', 'replyAll', 'forward', 'flag', 'trash'])
    expect(r.more).toEqual(['markUnread'])
  })

  it('휴지통 — 밖 끝에 되살리기, 더보기 끝에 완전히 삭제(삭제·보관·옮기기 없음)', () => {
    const r = splitMailDetailActions({ ...NONE, restore: true, permanentDelete: true })
    expect(r.outside).toEqual(['reply', 'replyAll', 'forward', 'flag', 'restore'])
    expect(r.more).toEqual(['markUnread', 'permanentDelete'])
  })

  it('본문이 없고 AI 도 없으면 확대·AI 항목이 빠진다', () => {
    const r = splitMailDetailActions({ ...NONE, archive: true, trash: true })
    expect(r.more).not.toContain('zoom')
    expect(r.more).not.toContain('aiReplyDraft')
    expect(r.more).not.toContain('aiIssue')
  })
})
