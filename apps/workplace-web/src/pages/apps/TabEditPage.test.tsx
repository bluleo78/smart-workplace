// 탭바 순서 편집의 나가기 — 라우터 위치(transition)가 브라우저 히스토리를 아직 못 따라온 사이에 저장하고 뒤로 가는 경우(WP-3340).
import { act, fireEvent, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { Outlet, useNavigate } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { currentHistoryIdx } from '@/lib/historyParam'
import { goBack } from '@/test/history'
import { clearLocationHold, Gate, holdLocation } from '@/test/holdLocation'
import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

import TabEditPage from './TabEditPage'

mockViewport()
afterEach(() => {
  clearLocationHold()
  vi.restoreAllMocks()
})

/** 다음 화면으로 라우터 push 하는 단추 — 앞 기록을 실제로 쌓는다. */
function Next({ to }: { to: string }) {
  const navigate = useNavigate()
  return <button type="button" data-testid={`go-${to}`} onClick={() => navigate(to)}>{to}</button>
}

/** /apps → /apps/tabs 로 들어간 뒤 위치를 붙든다. 편집 화면은 실제 라우트처럼 주소를 떠나면 사라진다. */
async function openTabEditThenHold() {
  renderMobileModule(
    <Suspense fallback={null}>
      <Outlet />
      <Gate />
    </Suspense>,
    [
      ['/apps', <Next to="/apps/tabs" />],
      ['/apps/tabs', <TabEditPage />],
    ],
    { path: '/apps' },
  )
  const toTabs = await screen.findByTestId('go-/apps/tabs')
  const appsIdx = currentHistoryIdx()!
  fireEvent.click(toTabs)
  await screen.findByTestId('tab-edit-header')
  expect(currentHistoryIdx()).toBe(appsIdx + 1)
  return { appsIdx, release: holdLocation() }
}

/** 첫 칸을 다른 앱으로 바꿔 저장한다. */
async function changeAndSave() {
  await act(async () => void fireEvent.click(screen.getByTestId('tab-edit-remove-0')))
  await act(async () => void fireEvent.click(screen.getAllByTestId(/^tab-edit-add-/)[0]))
  await act(async () => void fireEvent.click(screen.getByTestId('tab-edit-save')))
}

/** 붙든 위치를 풀고 이어지는 이동까지 끝난 뒤 앱 목록인지 본다. */
async function expectAtApps(release: () => Promise<void>, appsIdx: number) {
  await release()
  expect(window.location.pathname).toBe('/apps')
  expect(currentHistoryIdx()).toBe(appsIdx)
}

test('칸을 바꿔 저장한 직후 뒤로 가도 편집 화면에 멈추지 않고 앱 목록으로 나간다', async () => {
  const { appsIdx, release } = await openTabEditThenHold()
  await changeAndSave()
  await goBack()

  await expectAtApps(release, appsIdx)
})

test('칸을 바꿔 저장하고 가만히 있으면 앱 목록으로 한 번만 나간다', async () => {
  const { appsIdx, release } = await openTabEditThenHold()
  // 앱 목록이 기록의 맨 앞이면 한 번 더 간 뒤로 가기가 주소에 드러나지 않아 횟수로 본다.
  const go = vi.spyOn(window.history, 'go')
  await changeAndSave()

  await expectAtApps(release, appsIdx)
  // 표식 걷기 1번 + 나가기 1번
  expect(go).toHaveBeenCalledTimes(2)
})
