// 버전 기록 목록의 수정 잠금 기록 행(WP-3210) — 「{이름} 님이 수정 잠금을 켬/끔」 문구, 고르기 대상이 아님, version 이 겹쳐도 key·선택이 섞이지 않음.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import type { WikiRevisionItem, WikiRevisionList as WikiRevisionListData } from '../../types/wiki'
import type { WikiRevisionHistory } from './useWikiRevisionHistory'
import { WikiRevisionList } from './WikiRevisionPanel'

const LOCKER = { id: 7, name: '김잠금' }
const iso = new Date('2026-10-07T14:05:00+09:00').toISOString()
const item = (over: Partial<WikiRevisionItem>): WikiRevisionItem => ({
  version: 5,
  title: 't',
  editedAt: iso,
  createdAt: iso,
  reason: 'SESSION',
  editors: [],
  aiActor: null,
  restorable: true,
  ...over,
})
// 잠금 기록 행(version 5)이 실제 판(version 5)과 같은 version 을 가진다 — 서버가 잠금 시점의 페이지 version 을 싣는다.
const DATA: WikiRevisionListData = {
  current: { version: 6, editedAt: iso, editors: [] },
  items: [
    item({ version: 5, reason: 'EDIT_UNLOCK', restorable: false, editors: [LOCKER], createdAt: '2026-10-07T05:07:00Z' }),
    item({ version: 5, reason: 'EDIT_LOCK', restorable: false, editors: [LOCKER], createdAt: '2026-10-07T05:06:00Z' }),
    item({ version: 5, reason: 'SESSION', editors: [{ id: 2, name: '김철수' }], createdAt: '2026-10-07T05:05:00Z' }),
  ],
}

function setup(data: WikiRevisionListData = DATA) {
  const select = vi.fn()
  const revisions = {
    list: { data, isLoading: false, isError: false },
    selectedVersion: null,
    blockedReason: null,
    select,
    clearSelection: vi.fn(),
  } as unknown as WikiRevisionHistory
  renderScreen(<WikiRevisionList revisions={revisions} />, {
    handlers: [http.get('/api/v1/members/:id', () => HttpResponse.json({}, { status: 404 }))],
  })
  return { select }
}

afterEach(() => vi.restoreAllMocks())

test('잠금 기록 행은 「{이름} 님이 수정 잠금을 켬/끔」 문구로 보이고 고르는 단추가 없다', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { select } = setup()
  const list = screen.getByTestId('wiki-revision-list')
  const rows = within(list).getAllByRole('listitem')
  expect(rows[1]).toHaveTextContent('김잠금 님이 수정 잠금을 끔')
  expect(rows[2]).toHaveTextContent('김잠금 님이 수정 잠금을 켬')
  expect(within(rows[1]).queryByRole('button', { name: /14:05/ })).toBeNull()
  // 같은 version(5)을 가진 실제 판은 하나뿐인 고르기 단추를 그대로 가진다.
  expect(screen.getAllByTestId('wiki-revision-item-5')).toHaveLength(1)
  rows[1].click()
  expect(select).not.toHaveBeenCalled()
  // version 이 겹쳐도 React key 중복 경고가 없다.
  expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key|unique "key"/)
})

test('같은 version 에서 잠갔다 풀고 다시 잠근 기록 행도 testid 가 겹치지 않는다', () => {
  // 같은 version(5)·같은 사유(EDIT_LOCK)가 두 번 — version 만으로 testid 를 만들면 겹친다(WP-3210 리뷰). 적재 시각이 다르니 행 key 로 가른다.
  setup({
    ...DATA,
    items: [
      item({ version: 5, reason: 'EDIT_LOCK', restorable: false, editors: [LOCKER], createdAt: '2026-10-07T05:08:00Z' }),
      item({ version: 5, reason: 'EDIT_UNLOCK', restorable: false, editors: [LOCKER], createdAt: '2026-10-07T05:07:00Z' }),
      item({ version: 5, reason: 'EDIT_LOCK', restorable: false, editors: [LOCKER], createdAt: '2026-10-07T05:06:00Z' }),
    ],
  })
  const ids = screen.getAllByTestId(/^wiki-revision-lock-/).map((el) => el.getAttribute('data-testid'))
  expect(ids).toEqual([
    'wiki-revision-lock-EDIT_LOCK-5-2026-10-07T05:08:00Z',
    'wiki-revision-lock-EDIT_UNLOCK-5-2026-10-07T05:07:00Z',
    'wiki-revision-lock-EDIT_LOCK-5-2026-10-07T05:06:00Z',
  ])
  expect(new Set(ids).size).toBe(3)
})
