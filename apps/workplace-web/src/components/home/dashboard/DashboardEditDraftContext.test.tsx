// 홈 대시보드 편집 초안 저장소의 이탈 확인(WP-2452) — 저장하지 않은 편집이 있으면 새로고침·탭 닫기(beforeunload)를 막는다.
// 저장소는 AppLayout 에 있어 홈을 떠나 다른 화면에 있어도 초안이 살아 있으므로, 확인도 저장소가 맡아 어느 화면에서든 켜진다.
// 실제 편집 훅(useDashboardEditDraft)의 액션 순서대로 켜짐·꺼짐을 본다 — 저장 PUT payload 는 pages/home/dashboardEdit.test.tsx 가 지킨다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { AuthContext } from '@/hooks/auth-context-value'
import { hasUnsavedInput } from '@/lib/unsavedInput'
import { testAuthValue } from '@/test/renderWithProviders'
import type { DashboardDevice, DashboardWidgetConfig } from '@/types/dashboard'

import { DashboardEditDraftProvider } from './DashboardEditDraftContext'
import { hasUnsavedEdit } from './editDraftDiff'
import { MAX_UNDO, useDashboardEditDraft } from './useDashboardEditDraft'

/** 실제 확인창은 띄울 수 없으므로 이벤트를 직접 보내 리스너가 preventDefault 했는지로 판정한다. */
function dispatchBeforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

const saved: DashboardWidgetConfig[] = [
  { id: 'mail', type: 'unread-mail', count: 5, hidden: false },
  { id: 'tasks', type: 'my-tasks', count: 5, hidden: false },
]

/** provider(주인 키는 고정 AuthContext) 안에서 실제 편집 훅을 띄운다. device 를 바꿔 다시 그리면 다른 기기 폭으로 넘어간 것과 같다. */
function renderEdit() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={testAuthValue}>
        <DashboardEditDraftProvider>{children}</DashboardEditDraftProvider>
      </AuthContext.Provider>
    </QueryClientProvider>
  )
  return renderHook(
    ({ device }: { device: DashboardDevice }) =>
      useDashboardEditDraft({ device, savedWidgets: saved, savedVersion: 1, collapseSaving: false, layoutFailed: false }),
    { initialProps: { device: 'desktop' as DashboardDevice }, wrapper },
  )
}

test('편집에 들어가기만 했을 때는 새로고침을 막지 않는다', () => {
  const { result } = renderEdit()
  act(() => result.current.enterEdit())
  expect(result.current.editing).toBe(true)
  expect(dispatchBeforeUnload()).toBe(false)
  expect(hasUnsavedInput()).toBe(false)
})

test('편집 중 바꾸면 새로고침·탭 닫기를 막고, 다른 기기 폭에서도 유지되며, 취소하면 풀린다', () => {
  const { result, rerender } = renderEdit()
  act(() => result.current.enterEdit())
  act(() => result.current.toggleHidden('mail'))
  expect(dispatchBeforeUnload()).toBe(true)
  // 다른 화면의 자동 새로고침도 막는다(공용 훅의 미저장 입력 등록)
  expect(hasUnsavedInput()).toBe(true)
  // 다른 기기 폭으로 넘어가 초안이 안 보여도 초안은 살아 있으니 계속 막는다
  rerender({ device: 'mobile' })
  expect(result.current.editing).toBe(false)
  expect(dispatchBeforeUnload()).toBe(true)
  rerender({ device: 'desktop' })
  act(() => result.current.cancelEdit())
  expect(dispatchBeforeUnload()).toBe(false)
  expect(hasUnsavedInput()).toBe(false)
})

test('되돌리기로 바꾼 것을 모두 되돌리면 막지 않는다', () => {
  const { result } = renderEdit()
  act(() => result.current.enterEdit())
  act(() => result.current.toggleHidden('mail'))
  act(() => result.current.toggleHidden('tasks'))
  act(() => result.current.undo())
  expect(dispatchBeforeUnload()).toBe(true)
  act(() => result.current.undo())
  expect(dispatchBeforeUnload()).toBe(false)
})

test('저장본에 없던 선택 키(chromeless)를 켰다 끄면 시작과 같은 것으로 보고 막지 않는다', () => {
  // 저장본은 chromeless 키가 없는데 토글 두 번이면 chromeless: false 가 남는다 — 저장해도 바뀌는 것이 없다
  const { result } = renderEdit()
  act(() => result.current.enterEdit())
  act(() => result.current.toggleChromeless('mail'))
  expect(dispatchBeforeUnload()).toBe(true)
  act(() => result.current.toggleChromeless('mail'))
  expect(result.current.draft.find((w) => w.id === 'mail')?.chromeless).toBe(false)
  expect(dispatchBeforeUnload()).toBe(false)
})

test('undo 상한을 넘겨 스택 앞이 잘린 뒤에도 시작 레이아웃과 견주어 판정한다', () => {
  const { result } = renderEdit()
  act(() => result.current.enterEdit())
  // 상한보다 한 번 더 바꿔 스택 맨 앞(시작 레이아웃)을 잘라 낸다 — 홀수 번 숨김이라 mail 이 숨겨진 상태
  for (let i = 0; i <= MAX_UNDO; i += 1) act(() => result.current.toggleHidden('mail'))
  // 되돌릴 수 있는 만큼 모두 되돌려도 첫 숨김 직후 상태라 시작과 다르다
  for (let i = 0; i < MAX_UNDO; i += 1) act(() => result.current.undo())
  expect(result.current.canUndo).toBe(false)
  expect(result.current.draft.find((w) => w.id === 'mail')?.hidden).toBe(true)
  expect(dispatchBeforeUnload()).toBe(true)
})

test('hasUnsavedEdit — 편집 중이 아니면 초안이 달라도 false, 편집 중이면 시작 레이아웃과 견준다', () => {
  const base = { draft: [saved[0]], startDraft: saved }
  expect(hasUnsavedEdit({ ...base, editDevice: null })).toBe(false)
  expect(hasUnsavedEdit({ ...base, editDevice: 'desktop' })).toBe(true)
  expect(hasUnsavedEdit({ ...base, editDevice: 'desktop', draft: saved.map((w) => ({ ...w })) })).toBe(false)
  // 없는 키·false·null·'' 처럼 저장하면 같은 값은 같게 본다
  const loose = saved.map((w) => ({ ...w, chromeless: false, label: '', collapsed: null }))
  expect(hasUnsavedEdit({ ...base, editDevice: 'desktop', draft: loose })).toBe(false)
  expect(hasUnsavedEdit({ ...base, editDevice: 'desktop', draft: saved.map((w) => ({ ...w, label: '내 메일' })) })).toBe(true)
})
