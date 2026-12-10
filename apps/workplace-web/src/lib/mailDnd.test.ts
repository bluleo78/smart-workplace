// 메일 끌어 옮기기(WP-2542) 순수 규칙 — 끌 묶음·칩 문구·끌 수 있는 보기·낭독 안내.
import { describe, expect, it } from 'vitest'

import type { MailServerFolder } from '@/types/mailFolder'

import { mailServerFolder } from '../../e2e/factories/mail.factory'
import {
  isMailDragged,
  isMailDropData,
  mailDndAnnouncements,
  mailDragEnabled,
  type MailDragItem,
  mailDragItemsFor,
  mailDragLabel,
  mailDropId,
  mailDropKey,
  mailDropState,
} from './mailDnd'
import { mailSubjectText } from './mailSubject'

const m = (id: number, subject: string | null = `제목${id}`): MailDragItem => ({ id, subject })

const FOLDERS: MailServerFolder[] = [
  mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE' }),
  mailServerFolder({ id: 5, displayName: '프로젝트' }),
  mailServerFolder({ id: 6, displayName: '거래처' }),
  mailServerFolder({ id: 7, displayName: '거래처 A', parentId: 6 }),
  mailServerFolder({ id: 8, displayName: '묶음', selectable: false }),
  mailServerFolder({ id: 10, displayName: '묶음 하위', parentId: 8 }),
  mailServerFolder({ id: 9, displayName: 'Deleted Items', role: 'TRASH' }),
]

describe('mailDragItemsFor', () => {
  it('선택 밖 행을 끌면 그 메일 하나만', () => {
    expect(mailDragItemsFor(m(1), [m(2), m(3)])).toEqual([m(1)])
  })
  it('선택된 행을 끌면 선택 전체 — 잡은 메일이 맨 앞', () => {
    expect(mailDragItemsFor(m(3), [m(2), m(3), m(4)])).toEqual([m(3), m(2), m(4)])
  })
})

describe('isMailDragged', () => {
  it('묶음에 든 메일만 끌리는 중, 끌기 없으면 false', () => {
    expect(isMailDragged([m(1), m(2)], 2)).toBe(true)
    expect(isMailDragged([m(1), m(2)], 5)).toBe(false)
    expect(isMailDragged(null, 1)).toBe(false)
  })
})

describe('mailDragLabel', () => {
  it('한 통이면 제목만, 여럿이면 「외 N개」, 제목 없음은 mailSubjectText 표기', () => {
    expect(mailDragLabel([m(1, '납품 일정')])).toBe('「납품 일정」')
    expect(mailDragLabel([m(1, '납품 일정'), m(2), m(3)])).toBe('「납품 일정」 외 2개')
    expect(mailDragLabel([m(1, null)])).toBe(`「${mailSubjectText(null)}」`)
  })
})

describe('mailDragEnabled', () => {
  it.each([
    ['받은편지함(all)', { kind: 'all', folderId: null }, true],
    ['업무(work)', { kind: 'work', folderId: null }, true],
    ['분류(category)', { kind: 'category', folderId: null }, true],
    ['보관 보기', { kind: 'folder', folderId: 1 }, true],
    ['내 메일함 보기', { kind: 'folder', folderId: 5 }, true],
    ['보낸편지함(삭제만 — WP-2625)', { kind: 'sent', folderId: null }, true],
    ['임시보관함', { kind: 'drafts', folderId: null }, false],
    ['예약됨', { kind: 'scheduled', folderId: null }, false],
    ['할 일 제안', { kind: 'todos', folderId: null }, false],
    ['별표 보기', { kind: 'flagged', folderId: null }, false],
    ['휴지통 보기', { kind: 'folder', folderId: 9 }, false],
  ] as const)('%s → %s', (_name, view, expected) => {
    expect(mailDragEnabled(view, FOLDERS)).toBe(expected)
  })
})

describe('mailDndAnnouncements', () => {
  it('집기·놓기 안내는 한국어 라벨, 원시 id 를 읽지 않는다', () => {
    const ann = mailDndAnnouncements(() => [m(1, '납품 일정'), m(2), m(3)])
    const active = { id: 'mail-drag-1', data: { current: m(1, '납품 일정') }, rect: { current: { initial: null, translated: null } } }
    const start = ann.onDragStart?.({ active } as never)
    const end = ann.onDragEnd?.({ active, over: null } as never)
    expect(String(start)).toContain('「납품 일정」 외 2개')
    expect(String(end)).toContain('「납품 일정」 외 2개')
    expect(String(end)).toContain('옮기지 않았습니다')
    expect(String(ann.onDragEnd?.({ active, over: { id: 'mail-drop-trash', data: { current: {} } } } as never))).toContain('놓았습니다')
    expect(String(start)).not.toContain('mail-drag-')
    expect(String(end)).not.toContain('mail-drag-')
  })

  describe('끝 안내는 놓은 곳이 허용 대상일 때만 「놓았습니다」', () => {
    const active = { id: 'mail-drag-1', data: { current: m(1, '납품 일정') }, rect: { current: { initial: null, translated: null } } }
    const allowedData = { target: { kind: 'ARCHIVE' }, name: '보관' }
    const blockedData = { target: { kind: 'INBOX' }, name: '받은편지함' }
    const ann = mailDndAnnouncements(
      () => [m(1, '납품 일정')],
      (data) => data === allowedData,
    )
    it('허용 대상 → 놓았습니다', () => {
      expect(String(ann.onDragEnd?.({ active, over: { id: 'a', data: { current: allowedData } } } as never))).toContain('놓았습니다')
    })
    it('막힌 대상 → 옮기지 않았습니다', () => {
      const text = String(ann.onDragEnd?.({ active, over: { id: 'b', data: { current: blockedData } } } as never))
      expect(text).toContain('옮기지 않았습니다')
      expect(text).not.toContain('놓았습니다')
    })
    it('over 없음 → 옮기지 않았습니다', () => {
      expect(String(ann.onDragEnd?.({ active, over: null } as never))).toContain('옮기지 않았습니다')
    })
  })
})

describe('mailDropState', () => {
  const INBOX = { kind: 'INBOX' } as const
  const ARCHIVE = { kind: 'ARCHIVE' } as const
  const TRASH = { kind: 'TRASH' } as const
  const folder = (folderId: number) => ({ kind: 'FOLDER', folderId }) as const

  it('보낸편지함(WP-2625) — 휴지통만 놓을 수 있고 받은편지함·보관·내 메일함은 막힌다', () => {
    const view = { kind: 'sent', folderId: null } as const
    expect(mailDropState(true, TRASH, view, FOLDERS)).toBe('allowed')
    expect(mailDropState(true, INBOX, view, FOLDERS)).toBe('blocked')
    expect(mailDropState(true, ARCHIVE, view, FOLDERS)).toBe('blocked')
    expect(mailDropState(true, folder(5), view, FOLDERS)).toBe('blocked')
  })

  it('끌기가 없으면 idle', () => {
    expect(mailDropState(false, INBOX, { kind: 'all', folderId: null }, FOLDERS)).toBe('idle')
  })
  it('받은편지함 계열 보기에서는 받은편지함이 막히고 보관·휴지통·내 메일함은 허용', () => {
    for (const kind of ['work', 'category'] as const) {
      const view = { kind, folderId: null }
      expect(mailDropState(true, INBOX, view, FOLDERS)).toBe('blocked')
      expect(mailDropState(true, ARCHIVE, view, FOLDERS)).toBe('allowed')
      expect(mailDropState(true, TRASH, view, FOLDERS)).toBe('allowed')
      expect(mailDropState(true, folder(5), view, FOLDERS)).toBe('allowed')
    }
  })
  it('내 메일함 보기에서는 그 메일함만 막히고 그 하위는 허용', () => {
    const view = { kind: 'folder', folderId: 6 } as const
    expect(mailDropState(true, folder(6), view, FOLDERS)).toBe('blocked')
    expect(mailDropState(true, folder(7), view, FOLDERS)).toBe('allowed')
    expect(mailDropState(true, INBOX, view, FOLDERS)).toBe('allowed')
  })
  it('보관 보기에서는 보관이 막힌다', () => {
    expect(mailDropState(true, ARCHIVE, { kind: 'folder', folderId: 1 }, FOLDERS)).toBe('blocked')
  })
  it('묶음 메일함(selectable=false)은 막힌다', () => {
    expect(mailDropState(true, folder(8), { kind: 'all', folderId: null }, FOLDERS)).toBe('blocked')
  })
})

describe('mailDropKey·mailDropId·isMailDropData', () => {
  it('대상별 키와 데이터 판정', () => {
    expect(mailDropKey({ kind: 'INBOX' })).toBe('inbox')
    expect(mailDropKey({ kind: 'FOLDER', folderId: 5 })).toBe('folder-5')
    expect(mailDropId({ kind: 'TRASH' })).toBe('mail-drop-trash')
    expect(isMailDropData({ target: { kind: 'INBOX' }, name: '받은편지함' })).toBe(true)
    expect(isMailDropData({ folderId: 1 })).toBe(false)
  })
})
