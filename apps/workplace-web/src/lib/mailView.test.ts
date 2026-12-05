import { describe, expect, it } from 'vitest'

import type { MailServerFolder } from '@/types/mailFolder'
import type { MailUnreadCounts } from '@/types/mailMessage'

import { mailBreadcrumbItems, mailBreadcrumbText, mailClassificationActive, mailRootRedirect, mailViewHref, resolveMailView, unreadCountForView } from './mailView'

const p = (q: string) => new URLSearchParams(q)
/** 서버 메일함 한 개(기본: 열 수 있는 USER 최상위). */
const mailServerFolder = (o: Partial<MailServerFolder> & { id: number }): MailServerFolder => ({
  displayName: `메일함${o.id}`, parentId: null, role: 'USER', selectable: true, unreadCount: 0, totalCount: 0,
  syncedSince: null, folderSyncedAt: null, permanentDeleteUnsupported: false, ...o,
})

describe('resolveMailView', () => {
  it('?flagged=true = 별표 모아 보기(WP-1742) — 분류·회신필요 없이, 안 읽음 거르기는 이어 간다', () => {
    expect(resolveMailView(p('flagged=true'), true)).toMatchObject({
      kind: 'flagged', apiCategory: '', activeCategory: null, title: '별표', breadcrumb: [{ label: '별표' }],
      unreadOnly: false, unreadToggleVisible: true, folderId: null, key: 'flagged:false',
    })
    expect(resolveMailView(p('flagged=true&unread=true'), false)).toMatchObject({ kind: 'flagged', unreadOnly: true, key: 'flagged:true' })
  })
  it('별표 보기의 messageId 는 딥링크로 보지 않는다 — 앱 안 선택이든 아니든 별표 보기 유지(WP-1742)', () => {
    expect(resolveMailView(p('flagged=true&messageId=9'), true).kind).toBe('flagged')
    expect(resolveMailView(p('flagged=true&messageId=9'), true, { inAppSelection: true }).kind).toBe('flagged')
  })
  it('기본 = 업무(API 에 업무 전달)', () => {
    const v = resolveMailView(p(''), true)
    expect(v).toMatchObject({ kind: 'work', apiCategory: '업무', activeCategory: '업무', title: '업무', breadcrumb: [{ label: '받은편지함', to: 'all' }, { label: '업무' }], unreadToggleVisible: true })
  })
  it('?category=업무 도 같은 보기(옛 링크 호환)', () => {
    expect(resolveMailView(p('category=업무'), true).kind).toBe('work')
  })
  it('?category=all = 전체(API category 없음)', () => {
    expect(resolveMailView(p('category=all'), true)).toMatchObject({ kind: 'all', apiCategory: '', activeCategory: null, title: '받은편지함', breadcrumb: [{ label: '받은편지함' }] })
  })
  it('개별 분류', () => {
    expect(resolveMailView(p('category=개인'), true)).toMatchObject({ kind: 'category', apiCategory: '개인', activeCategory: '개인', title: '개인' })
  })
  it('허용 밖 category 는 기본(업무)', () => {
    expect(resolveMailView(p('category=스팸'), true).kind).toBe('work')
  })
  it('AI 분류 꺼짐: 기본·옛 업무 링크·개별 분류 모두 전체', () => {
    for (const q of ['', 'category=업무', 'category=개인']) {
      expect(resolveMailView(p(q), false)).toMatchObject({ kind: 'all', apiCategory: '', activeCategory: null })
    }
  })
  it('딥링크 ?messageId(category 없음) = 전체 — 분류와 무관하게 목록에 보이게', () => {
    expect(resolveMailView(p('messageId=55'), true)).toMatchObject({ kind: 'all', apiCategory: '', activeCategory: null, title: '받은편지함' })
  })
  it('앱 안 행 열기(열림 마크)로 붙은 messageId 는 딥링크가 아니다 — 업무 보기 유지(WP-218)', () => {
    expect(resolveMailView(p('messageId=55'), true, { inAppSelection: true }).kind).toBe('work')
    expect(resolveMailView(p('messageId=55&category=all'), true, { inAppSelection: true }).kind).toBe('all')
  })
  it('messageId 가 있어도 명시 category·needsReply·sent 는 그대로', () => {
    expect(resolveMailView(p('messageId=55&category=개인'), true).kind).toBe('category')
    expect(resolveMailView(p('messageId=55&category=업무'), true).kind).toBe('work')
    expect(resolveMailView(p('messageId=55&needsReply=true'), true).kind).toBe('needsReply')
    expect(resolveMailView(p('messageId=55&folder=sent'), true).kind).toBe('sent')
  })
  it('회신필요 — 토글 숨김·unreadOnly 무시', () => {
    expect(resolveMailView(p('needsReply=true&unread=true'), true)).toMatchObject({ kind: 'needsReply', unreadOnly: false, unreadToggleVisible: false, title: '회신필요' })
  })
  it('보낸편지함 — 분류·토글 없음', () => {
    expect(resolveMailView(p('folder=sent&category=개인&unread=true'), true)).toMatchObject({ kind: 'sent', apiCategory: '', unreadOnly: false, unreadToggleVisible: false, title: '보낸편지함' })
  })
  // WP-577 임시보관함 — 앱 서버 임시저장 목록. 분류·안 읽음 토글이 없고, 다른 보기와 key 가 겹치지 않는다.
  it('임시보관함 — 분류·토글 없음, 제목 임시보관함', () => {
    expect(resolveMailView(p('folder=drafts&category=개인&unread=true'), true)).toMatchObject({
      kind: 'drafts', apiCategory: '', activeCategory: null, unreadOnly: false, unreadToggleVisible: false, title: '임시보관함', breadcrumb: [{ label: '임시보관함' }], key: 'drafts',
    })
    expect(resolveMailView(p('folder=drafts&messageId=55'), true).kind).toBe('drafts')
  })
  // WP-1787 예약됨 — 앱 서버 예약 목록. 임시보관함과 같은 모양(토글 없음)에 제목만 다르다.
  it('예약됨 — 분류·토글 없음, 제목 예약됨', () => {
    expect(resolveMailView(p('folder=scheduled&category=개인&unread=true'), true)).toMatchObject({
      kind: 'scheduled', apiCategory: '', activeCategory: null, unreadOnly: false, unreadToggleVisible: false, title: '예약됨', breadcrumb: [{ label: '예약됨' }], key: 'scheduled',
    })
  })
  // WP-2392 할 일 제안 — 앱 서버 목록. 분류·토글 없음.
  it('할 일 제안 — 분류·토글 없음, 제목 할 일 제안', () => {
    expect(resolveMailView(p('folder=todos&category=개인&unread=true'), true)).toMatchObject({
      kind: 'todos', apiCategory: '', activeCategory: null, unreadOnly: false, unreadToggleVisible: false, title: '할 일 제안', breadcrumb: [{ label: '할 일 제안' }], key: 'todos',
    })
  })
  it('unread=true 는 key 를 바꾼다', () => {
    expect(resolveMailView(p('unread=true'), true).key).not.toBe(resolveMailView(p(''), true).key)
  })
})

describe('mailViewHref', () => {
  it('업무는 쿼리 없음, 전체는 all, 토글 유지', () => {
    expect(mailViewHref(3, 'work', false)).toBe('/mail/3')
    expect(mailViewHref(3, 'all', true)).toBe('/mail/3?category=all&unread=true')
    // WP-1742 별표 모아 보기
    expect(mailViewHref(3, 'flagged', false)).toBe('/mail/3?flagged=true')
    expect(mailViewHref(3, 'flagged', true)).toBe('/mail/3?flagged=true&unread=true')
    expect(mailViewHref(3, '개인', false)).toBe('/mail/3?category=%EA%B0%9C%EC%9D%B8')
  })
})

describe('unreadCountForView', () => {
  const counts = {
    classificationActive: true,
    inbox: 40,
    byCategory: { 업무: 7, 개인: 3, 알림: 2, 프로모션: 1, 뉴스레터: 5 },
    needsReply: 4,
  } satisfies MailUnreadCounts
  const view = (q: string) => resolveMailView(p(q), true)

  it('work = 업무 버킷', () => expect(unreadCountForView(view(''), counts)).toBe(7))
  it('all = 받은편지함 전체', () => expect(unreadCountForView(view('category=all'), counts)).toBe(40))
  it('category = 해당 분류', () => expect(unreadCountForView(view('category=개인'), counts)).toBe(3))
  it('flagged = 모름(null) — 계수의 flagged 는 별표 수지 안 읽은 수가 아니다(WP-1742)', () =>
    expect(unreadCountForView(view('flagged=true'), counts)).toBeNull())
  it('needsReply = 회신필요 수', () => expect(unreadCountForView(view('needsReply=true'), counts)).toBe(4))
  it('sent = 0', () => expect(unreadCountForView(view('folder=sent'), counts)).toBe(0))
  it('drafts = 0', () => expect(unreadCountForView(view('folder=drafts'), counts)).toBe(0))
  it('scheduled = 0', () => expect(unreadCountForView(view('folder=scheduled'), counts)).toBe(0))
  it('todos = 0', () => expect(unreadCountForView(view('folder=todos'), counts)).toBe(0))
})

// WP-961 서버 메일함 보기(?box=<id>) — 보관·내 메일함.
describe('서버 메일함 보기', () => {
  const folders: MailServerFolder[] = [
    mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 2 }),
    mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 0 }),
    mailServerFolder({ id: 6, displayName: '견적', parentId: 5, unreadCount: null }),
  ]
  it('?box=6 = folder 보기 — 분류·회신필요 없음, 토글 보임, 경로 breadcrumb', () => {
    expect(resolveMailView(p('box=6&category=개인&needsReply=true'), true, { folders })).toMatchObject({
      kind: 'folder', folderId: 6, apiCategory: '', activeCategory: null, unreadToggleVisible: true,
      // 사이드바 구역 이름 「내 메일함」은 장소가 아니라 경로에 넣지 않는다 — 상위 메일함은 그 메일함으로 가는 링크(WP-979).
      title: '견적', breadcrumb: [{ label: '프로젝트', to: { folderId: 5 } }, { label: '견적' }],
    })
  })
  it('열 수 없는 묶음 메일함은 경로에 글자로만 남는다(링크 없음)', () => {
    const nested = [...folders, mailServerFolder({ id: 8, displayName: '묶음', selectable: false }), mailServerFolder({ id: 9, displayName: '하위', parentId: 8 })]
    expect(resolveMailView(p('box=9'), true, { folders: nested }).breadcrumb).toEqual([{ label: '묶음' }, { label: '하위' }])
  })
  it('보관은 서버 이름과 무관하게 「보관」', () => {
    expect(resolveMailView(p('box=1'), true, { folders })).toMatchObject({ kind: 'folder', title: '보관', breadcrumb: [{ label: '보관' }] })
  })
  it('휴지통은 서버 이름(Deleted Items 등)과 무관하게 「휴지통」(WP-1681)', () => {
    const withTrash = [...folders, mailServerFolder({ id: 20, displayName: 'Deleted Items', role: 'TRASH' })]
    expect(resolveMailView(p('box=20'), true, { folders: withTrash })).toMatchObject({ kind: 'folder', title: '휴지통', breadcrumb: [{ label: '휴지통' }] })
  })
  it('목록 로딩 전 — 자리표시 제목, key 는 목록과 무관(id 기반)', () => {
    const before = resolveMailView(p('box=6'), true)
    expect(before).toMatchObject({ kind: 'folder', folderId: 6, title: '메일함' })
    expect(before.key).toBe(resolveMailView(p('box=6'), true, { folders }).key)
    expect(before.key).not.toBe(resolveMailView(p('box=5'), true).key)
    expect(resolveMailView(p('box=6&unread=true'), true)).toMatchObject({ unreadOnly: true, key: 'folder:6:true' })
  })
  it('딥링크 messageId 가 있어도 메일함 보기 유지, 분류 꺼짐과 무관', () => {
    expect(resolveMailView(p('box=6&messageId=9'), true).kind).toBe('folder')
    expect(resolveMailView(p('box=6'), false).kind).toBe('folder')
  })
  it('잘못된 box 값은 무시(기본 보기)', () => {
    for (const q of ['box=abc', 'box=0', 'box=-1', 'box=1.5']) expect(resolveMailView(p(q), true).kind).toBe('work')
  })
  it('folder=sent 가 box 보다 앞선다', () => {
    expect(resolveMailView(p('folder=sent&box=6'), true).kind).toBe('sent')
  })
  it('다른 보기는 folderId null', () => {
    for (const q of ['', 'category=all', 'needsReply=true', 'folder=sent', 'folder=drafts']) {
      expect(resolveMailView(p(q), true).folderId).toBeNull()
    }
  })
  it('mailViewHref — ?box, 토글 유지', () => {
    expect(mailViewHref(3, { folderId: 6 }, false)).toBe('/mail/3?box=6')
    expect(mailViewHref(3, { folderId: 6 }, true)).toBe('/mail/3?box=6&unread=true')
  })
  it('unreadCountForView — 그 메일함 안 읽은 수, 모르면 null(0 아님)', () => {
    const counts: MailUnreadCounts = { classificationActive: true, inbox: 9, byCategory: { 업무: 1, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 }, needsReply: 0 }
    expect(unreadCountForView(resolveMailView(p('box=1'), true), counts, folders)).toBe(2)
    expect(unreadCountForView(resolveMailView(p('box=5'), true), counts, folders)).toBe(0)
    expect(unreadCountForView(resolveMailView(p('box=6'), true), counts, folders)).toBeNull()
    expect(unreadCountForView(resolveMailView(p('box=1'), true), counts)).toBeNull()
  })
})

// WP-979 데스크톱 헤더 경로 항목 — 상위 단계는 링크, 검색 중이면 「검색 결과」 모드를 마지막에.
describe('mailBreadcrumbItems', () => {
  const folders: MailServerFolder[] = [
    mailServerFolder({ id: 5, displayName: '프로젝트' }),
    mailServerFolder({ id: 6, displayName: '견적', parentId: 5 }),
  ]
  const items = (q: string, searching: boolean) =>
    mailBreadcrumbItems(resolveMailView(p(q), true, { folders }), 3, p(q), searching)

  it('메일함 — 상위 메일함은 그 메일함 링크(안 읽음 토글 유지), 현재는 링크 없음', () => {
    expect(items('box=6&unread=true', false)).toEqual([
      { key: 0, label: '프로젝트', title: '프로젝트', to: '/mail/3?box=5&unread=true' },
      { key: 1, label: '견적', title: '견적', to: undefined },
    ])
  })
  it('분류 보기 — 받은편지함은 전체 보기 링크', () => {
    expect(items('category=개인', false).map((c) => [c.label, c.to])).toEqual([['받은편지함', '/mail/3?category=all'], ['개인', undefined]])
  })
  it('검색 중 — 검색한 메일함은 검색어·열린 메일을 지운 그 보기 링크, 마지막은 「검색 결과」', () => {
    const got = items('box=6&unread=true&q=견적&messageId=9', true)
    expect(got.map((c) => [c.label, c.to])).toEqual([
      ['프로젝트', '/mail/3?box=5&unread=true'],
      ['견적', '/mail/3?box=6&unread=true'],
      ['검색 결과', undefined],
    ])
    expect(got[2].testId).toBe('mail-breadcrumb-search')
  })
  it('검색 중 기본 보기 — 쿼리가 없으면 계정 주소로', () => {
    expect(items('q=a', true).map((c) => c.to)).toEqual(['/mail/3?category=all', '/mail/3', undefined])
  })
  it('mailBreadcrumbText — 같은 순서의 한 줄 글자', () => {
    expect(mailBreadcrumbText(resolveMailView(p('box=6'), true, { folders }))).toBe('프로젝트 › 견적')
  })
})

describe('mailClassificationActive (WP-1674)', () => {
  it('안 읽은 수가 있으면 그 값이 기준이다 — 계정 목록 값보다 앞선다', () => {
    expect(mailClassificationActive({ classificationActive: false }, { classificationActive: true })).toBe(false)
    expect(mailClassificationActive({ classificationActive: true }, { classificationActive: false })).toBe(true)
  })
  it('안 읽은 수가 오기 전에는 계정 목록 값을 쓴다', () => {
    expect(mailClassificationActive(undefined, { classificationActive: false })).toBe(false)
    expect(mailClassificationActive(undefined, { classificationActive: true })).toBe(true)
  })
  it('둘 다 없으면(옛 서버·계정 없음) 활성으로 본다', () => {
    expect(mailClassificationActive(undefined, {})).toBe(true)
    expect(mailClassificationActive(undefined, null)).toBe(true)
    expect(mailClassificationActive(undefined, undefined)).toBe(true)
  })
})

describe('mailRootRedirect', () => {
  it('할 일 화면(?folder=todos)은 첫 계정 아래 같은 탭으로 옮긴다(WP-2394 회신 대기 지연 알림)', () => {
    expect(mailRootRedirect(7, p('folder=todos&tab=accepted'))).toBe('/mail/7?folder=todos&tab=accepted')
    expect(mailRootRedirect(7, p('folder=todos'))).toBe('/mail/7?folder=todos')
  })

  it('그 밖에는 쿼리 없이 첫 계정 받은편지함으로 간다', () => {
    expect(mailRootRedirect(7, p(''))).toBe('/mail/7')
    expect(mailRootRedirect(7, p('folder=sent&draftId=3'))).toBe('/mail/7')
  })
})
