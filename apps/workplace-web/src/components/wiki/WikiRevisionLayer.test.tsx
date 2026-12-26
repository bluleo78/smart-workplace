// 노트 버전 기록 층(WikiRevisionLayer + useWikiRevisionHistory + 패널·바) 화면 테스트 — WP-2429(wiki-revisions E2E 에서 옮김).
// 동기화 서버가 필요한 건 `canRestore`(편집 가능) 와 `selectionBlocked`(AI 작성 중)가 WikiEditor 에서 오는 부분뿐이라, 여기선 두 값을 props 로 직접 준다.
// 두 값이 실제 에디터 상태에서 이어지는 배선(역할 → 복원 버튼, AI 작성 → 판 고르기 막힘)은 E2E 에 남는다.
// renderScreen 의 rerender 는 공급자 트리를 다시 만들어 상태를 초기화하므로, 바뀌는 입력은 Harness 상태와 setter 로 준다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useEffect, useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { handleWikiEvent } from '@/hooks/useWikiStream'
import { renderScreen } from '@/test/renderScreen'

import type { WikiRevisionList as WikiRevisionListData } from '../../types/wiki'
import { useWikiRevisionHistory } from './useWikiRevisionHistory'
import { WikiRevisionLayer } from './WikiRevisionLayer'

const PAGE = 282
const TITLE = '10월 1주차 스프린트 리뷰'
const KIM = { id: 2, name: '김철수' }
const LEE = { id: 5, name: '이영희' }
const PARK = { id: 3, name: '박민수' }
const CHOI = { id: 6, name: '최수진 (플랫폼개발팀 · 백엔드 파트 리드)' }
const iso = (s: string) => new Date(s).toISOString()
const item = (version: number, at: string, editors: { id: number; name: string }[]) => ({
  version, title: TITLE, editedAt: iso(at), createdAt: iso(at), reason: 'SESSION' as const, editors, aiActor: null,
})
const LIST: WikiRevisionListData = {
  current: { version: 7, editedAt: iso('2026-10-07T14:50:00+09:00'), editors: [KIM, PARK, LEE] },
  items: [item(6, '2026-10-07T14:32:00+09:00', [LEE]), item(5, '2026-10-07T14:05:00+09:00', [KIM, PARK]), item(4, '2026-10-07T11:20:00+09:00', [LEE])],
}
/** v6(맨 위 판) 본문 — v5 대비 "CRDT 없이 병합으로" 가 "Yjs" 로 바뀌고 마지막 문단이 더해졌다. */
const V6 = ['## 결정 사항', '노트 동시 편집은 Yjs 로 간다.', '모바일 이슈 상세는 다음 사이클로 이월한다.', '배포 체크리스트에 인그레스 타임아웃을 추가한다.'].join('\n\n')
const V5 = ['## 결정 사항', '노트 동시 편집은 CRDT 없이 병합으로 간다.', '모바일 이슈 상세는 다음 사이클로 이월한다.'].join('\n\n')
const V4 = ['## 결정 사항', '아직 정하지 않았다.'].join('\n\n')
const BODIES: Record<number, string> = { 6: V6, 5: V5, 4: V4 }

/** 바깥에서 AI 작성 중(selectionBlocked)을 바꾸는 setter 를 담는 상자 — rerender 대신 상태로 바꾼다. */
const blockedSetter: { current: (b: boolean) => void } = { current: () => {} }

/** 에디터 대신 아무것도 없는 본문 칸을 두고, 훅·레이어를 WikiEditor 와 같은 배선(getLiveDoc=null, liveReady)으로 묶는다. */
function Harness({ canRestore, blocked = false, isMobile = false }: { canRestore: boolean; blocked?: boolean; isMobile?: boolean }) {
  const [b, setB] = useState(blocked)
  useEffect(() => {
    blockedSetter.current = setB
  }, [])
  const revisions = useWikiRevisionHistory(PAGE, () => null, { liveReady: true, selectionBlocked: b, accessLost: false })
  return (
    <WikiRevisionLayer revisions={revisions} pageId={PAGE} isMobile={isMobile} canRestore={canRestore}>
      <div data-testid="wiki-editor-scroll" />
    </WikiRevisionLayer>
  )
}

/** 버전 기록 API 목 — 복원 POST 응답과 호출 기록, 목록을 바꾸는 setList 를 돌려준다. */
function open(query: string, opts: { canRestore?: boolean; blocked?: boolean; restoreStatus?: number; isMobile?: boolean } = {}) {
  let list = LIST
  const restores: number[] = []
  const view = renderScreen(<Harness canRestore={opts.canRestore ?? true} blocked={opts.blocked} isMobile={opts.isMobile} />, {
    path: `/wiki/spaces/1/pages/${PAGE}${query}`,
    handlers: [
      http.get(`/api/v1/wiki/pages/${PAGE}/revisions`, () => HttpResponse.json(list)),
      http.get(`/api/v1/wiki/pages/${PAGE}/revisions/:v`, ({ params }) => {
        const found = list.items.find((i) => i.version === Number(params.v))
        return HttpResponse.json({ ...found, body: BODIES[Number(params.v)] ?? '' })
      }),
      http.post(`/api/v1/wiki/pages/${PAGE}/revisions/:v/restore`, ({ params }) => {
        restores.push(Number(params.v))
        return HttpResponse.json({ status: opts.restoreStatus ?? 500, message: '권한이 없습니다' }, { status: opts.restoreStatus ?? 500 })
      }),
      http.get('/api/v1/wiki/pages/:id/mentions', () => HttpResponse.json([])),
    ],
  })
  return { ...view, restores, setList: (next: WikiRevisionListData) => { list = next } }
}
const row = (v: number | 'current') => screen.getByTestId(`wiki-revision-item-${v}`)
const li = (v: number | 'current') => row(v).closest('li')!

afterEach(() => {
  vi.useRealTimers()
})

describe('복원', () => {
  test('복원이 거절되면(403) 서버 사유 토스트만 뜨고 성공 토스트·미리보기 닫힘은 없다', async () => {
    const { user, restores, location } = open('?history=1&rev=4', { restoreStatus: 403 })
    await user.click(await screen.findByTestId('wiki-revision-restore'))
    // 서버 사유(message)를 그대로 보인다(handleApiError).
    expect(await screen.findByText('권한이 없습니다')).toBeInTheDocument()
    expect(restores).toEqual([4])
    expect(screen.queryByText(/버전으로 복원했어요/)).not.toBeInTheDocument()
    // 미리보기는 그대로 — 바·선택 줄·주소의 rev 가 남는다.
    expect(screen.getByTestId('wiki-revision-bar')).toBeInTheDocument()
    expect(row(4)).toHaveAttribute('aria-current', 'true')
    expect(location()).toMatch(/[?&]rev=4/)
    expect(await screen.findByTestId('wiki-revision-preview')).toHaveTextContent('아직 정하지 않았다.')
  })

  test('편집 권한이 없으면(canRestore=false) 미리보기와 닫기는 있고 복원 버튼은 없다', async () => {
    open('?history=1&rev=5', { canRestore: false })
    const bar = await screen.findByTestId('wiki-revision-bar')
    // 바 문구는 목록이 도착해야 채워진다.
    await waitFor(() => expect(bar).toHaveTextContent('14:05 버전 미리보기'))
    expect(await screen.findByTestId('wiki-revision-preview')).toHaveTextContent('CRDT 없이 병합으')
    expect(within(bar).getByTestId('wiki-revision-close')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-revision-restore')).not.toBeInTheDocument()
  })

  test('편집 권한이 있으면 같은 미리보기에 복원 버튼이 보인다 — 위 테스트가 거짓 통과가 아님을 보인다', async () => {
    open('?history=1&rev=5')
    expect(await screen.findByTestId('wiki-revision-restore')).toBeInTheDocument()
  })
})

describe('모바일 전체화면 미리보기의 복원 버튼', () => {
  // mobile/wiki-revisions 에서 옮김 — 모바일 층(WikiRevisionMobile)은 데스크톱 바와 따로 canRestore 를 가른다.
  test('편집 권한이 없으면(뷰어) 전체화면 미리보기는 보이고 하단 복원 버튼은 없다', async () => {
    open('?history=1&rev=5', { canRestore: false, isMobile: true })
    const preview = await screen.findByTestId('wiki-revision-mobile-preview')
    await waitFor(() => expect(within(preview).getByTestId('mobile-back-title')).toHaveTextContent('14:05 버전'))
    expect(await screen.findByTestId('wiki-revision-preview')).toHaveTextContent('CRDT 없이 병합으')
    expect(within(preview).queryByTestId('wiki-revision-restore')).not.toBeInTheDocument()
  })

  test('편집 권한이 있으면 같은 미리보기 아래에 복원 버튼이 있다 — 위 테스트가 거짓 통과가 아님을 보인다', async () => {
    open('?history=1&rev=5', { isMobile: true })
    const preview = await screen.findByTestId('wiki-revision-mobile-preview')
    expect(await within(preview).findByTestId('wiki-revision-restore')).toBeInTheDocument()
  })
})

describe('AI 작성 중 판 고르기 막힘', () => {
  test('이전 버전은 비활성(사유 안내)이고 현재 버전만 눌리며, 눌러도 미리보기·rev 주소가 생기지 않는다', async () => {
    const { location } = open('?history=1', { blocked: true })
    expect(await screen.findByTestId('wiki-revision-blocked')).toHaveTextContent('AI 작성 중에는 이전 버전을 볼 수 없습니다')
    expect(row(5)).toBeDisabled()
    expect(row(5)).toHaveAttribute('aria-description', 'AI 작성 중에는 이전 버전을 볼 수 없습니다')
    expect(row('current')).toBeEnabled()
    // 비활성 버튼은 눌리지 않는다 — 브라우저가 클릭을 버리는 것까지 흉내 내려 이벤트를 직접 보낸다.
    fireEvent.click(row(5))
    expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument()
    expect(location()).not.toMatch(/rev=/)
  })

  test('막힌 동안엔 주소에 rev 가 있어도 미리보기 없음이고, AI 가 끝나 풀리면 그 판 미리보기가 보인다', async () => {
    open('?history=1&rev=5', { blocked: true })
    await screen.findByTestId('wiki-revision-blocked')
    expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument()
    act(() => blockedSetter.current(false))
    const bar = await screen.findByTestId('wiki-revision-bar')
    await waitFor(() => expect(bar).toHaveTextContent('14:05 버전 미리보기'))
    expect(screen.queryByTestId('wiki-revision-blocked')).not.toBeInTheDocument()
  })
})

// 미리보기만 닫히고 목록이 남으면 누른 단추가 사라진다(WP-3555) — 보던 판의 줄로, 못 돌리면 목록의 닫기 단추로 초점을 돌린다.
// 초점 링(:focus-visible)과 inert 가 풀린 뒤의 초점은 실제 브라우저가 본다(E2E wiki-revisions 데스크톱·모바일).
describe('미리보기만 닫힐 때 초점', () => {
  const barGone = () => waitFor(() => expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument())
  const panelClose = () => screen.getByTestId('wiki-revision-panel-close')

  test('바의 「닫기」로 닫으면 마지막에 보던 판의 줄로 간다', async () => {
    const { user } = open('?history=1')
    await user.click(await screen.findByTestId('wiki-revision-item-5'))
    await user.click(row(4))
    await waitFor(() => expect(row(4)).toHaveAttribute('aria-current', 'true'))
    await user.click(screen.getByTestId('wiki-revision-close'))
    await barGone()
    await waitFor(() => expect(row(4)).toHaveFocus())
  })

  test('데스크톱에서 복원해 미리보기가 닫혀도 복원한 판의 줄로 간다', async () => {
    const { user, restores } = open('?history=1&rev=4', { restoreStatus: 200 })
    await user.click(await screen.findByTestId('wiki-revision-restore'))
    await barGone()
    expect(restores).toEqual([4])
    await waitFor(() => expect(row(4)).toHaveFocus())
  })

  test('목록에 없는 판(rev 주소)을 닫으면 패널 ✕ 로 간다', async () => {
    const { user } = open('?history=1&rev=999')
    await screen.findByTestId('wiki-revision-item-5')
    await user.click(screen.getByTestId('wiki-revision-close'))
    await barGone()
    await waitFor(() => expect(panelClose()).toHaveFocus())
  })

  test('AI 작성이 시작돼 미리보기가 닫히면 줄이 비활성이라 패널 ✕ 로 간다', async () => {
    open('?history=1&rev=5')
    await screen.findByTestId('wiki-revision-item-5')
    screen.getByTestId('wiki-revision-close').focus()
    act(() => blockedSetter.current(true))
    await barGone()
    expect(row(5)).toBeDisabled()
    expect(panelClose()).toHaveFocus()
  })

  test('방금 고른 줄에 초점을 둔 채 AI 작성이 시작돼도 비활성이 된 줄에 남지 않고 패널 ✕ 로 간다', async () => {
    const { user } = open('?history=1')
    await user.click(await screen.findByTestId('wiki-revision-item-5'))
    await screen.findByTestId('wiki-revision-bar')
    expect(row(5)).toHaveFocus()
    act(() => blockedSetter.current(true))
    await barGone()
    expect(panelClose()).toHaveFocus()
  })

  test('「현재 버전」을 눌러 닫으면 보던 판의 줄로 초점을 빼앗지 않는다 — 누른 단추에 초점을 주지 않는 브라우저(Safari)에서도', async () => {
    open('?history=1&rev=5')
    // fireEvent.click 은 초점을 옮기지 않는다 — Safari 의 마우스 클릭과 같다.
    fireEvent.click(await screen.findByTestId('wiki-revision-item-current'))
    await barGone()
    expect(row('current')).toHaveFocus()
  })

  test('모바일 미리보기 ‹ 는 보던 판의 줄로 간다', async () => {
    const { user } = open('?history=1', { isMobile: true })
    await user.click(await screen.findByTestId('wiki-revision-item-5'))
    await user.click(within(await screen.findByTestId('wiki-revision-mobile-preview')).getByTestId('mobile-back'))
    await waitFor(() => expect(row(5)).toHaveFocus())
  })

  test('모바일에서 목록에 없는 판(rev 주소)의 ‹ 를 누르면 목록 ‹ 로 간다', async () => {
    const { user } = open('?history=1&rev=999', { isMobile: true })
    await screen.findByTestId('wiki-revision-item-5')
    await user.click(within(screen.getByTestId('wiki-revision-mobile-preview')).getByTestId('mobile-back'))
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-mobile-preview')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('mobile-back')).toHaveFocus())
  })
})

describe('목록 갱신', () => {
  test('목록을 연 채 wiki.page.updated 가 오면 목록을 다시 받아 새 판이 생기고 현재 버전(편집자)이 바뀐다', async () => {
    const { queryClient, setList } = open('?history=1')
    await waitFor(() => expect(li('current')).toHaveTextContent('김철수 외 2명 · 편집 중'))
    expect(screen.queryByTestId('wiki-revision-item-7')).not.toBeInTheDocument()

    // 서버 쪽 새 판을 흉내 낸다 — 다른 사람의 복원으로 지금 판(v7)이 스냅샷이 되고 현재 버전은 최수진의 v8.
    setList({
      current: { version: 8, editedAt: iso('2026-10-07T14:58:00+09:00'), editors: [CHOI] },
      items: [{ ...item(7, '2026-10-07T14:50:00+09:00', LIST.current.editors), reason: 'RESTORE' as const }, ...LIST.items],
    })
    act(() => handleWikiEvent(queryClient, 'wiki.page.updated', { spaceId: 1, pageId: PAGE, title: TITLE, actorId: CHOI.id }))
    // 새로고침·재오픈 없이 열린 목록이 바뀐다.
    await waitFor(() => expect(li(7)).toHaveTextContent('14:50'))
    expect(li('current')).toHaveTextContent('최수진')
  })
})

describe('미리보기', () => {
  test('판을 고르면 읽기 전용 미리보기와 다음 판 대비 변경 표시가 보이고, 토글로 끄고 현재 버전으로 돌아간다', async () => {
    const { user } = open('?history=1')
    await user.click(await screen.findByTestId('wiki-revision-item-5'))
    const bar = await screen.findByTestId('wiki-revision-bar')
    await waitFor(() => expect(bar).toHaveTextContent('10월 7일 14:05 버전 미리보기 — 읽기 전용'))
    expect(row(5)).toHaveAttribute('aria-current', 'true')
    const preview = await screen.findByTestId('wiki-revision-preview')
    expect(preview.querySelector('h1')).toHaveTextContent(TITLE)
    expect(preview).toHaveTextContent('모바일 이슈 상세는 다음 사이클로 이월한다.')
    // 읽기 전용 — 편집 가능한 영역이 없다.
    expect(preview.querySelector('[contenteditable="true"]')).toBeNull()

    // 변경 표시(기본 켬) — v5 에만 있던 글자는 삭제(취소선), v6 에만 있는 글자·문단은 추가.
    const toggle = screen.getByTestId('wiki-revision-diff-toggle')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    const text = (sel: string) => [...preview.querySelectorAll(sel)].map((e) => e.textContent).join('')
    await waitFor(() => expect(text('.wiki-diff-removed')).toContain('CRDT 없이 병합으로'))
    expect(text('.wiki-diff-added')).toContain('Yjs')
    expect(text('.wiki-diff-added')).toContain('배포 체크리스트에 인그레스 타임아웃을 추가한다.')

    // 끄면 표시가 사라지고 그 판 본문만 남는다(다음 판에만 있는 문단도 빠진다).
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await waitFor(() => expect(preview.querySelectorAll('.wiki-diff-added, .wiki-diff-removed')).toHaveLength(0))
    expect(preview).toHaveTextContent('노트 동시 편집은 CRDT 없이 병합으로 간다.')
    expect(preview).not.toHaveTextContent('배포 체크리스트')

    // 현재 버전 → 미리보기 해제, 패널은 남는다.
    await user.click(row('current'))
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument())
    expect(screen.queryByTestId('wiki-revision-preview')).not.toBeInTheDocument()
    expect(screen.getByTestId('wiki-revision-panel')).toBeInTheDocument()
  })
})
