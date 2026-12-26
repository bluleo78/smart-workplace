// 「끊긴 채 처음 연 홈 위젯」 화면 테스트의 공용 조각(WP-3604) — 응답을 붙잡고 끊은 채 열어, 끊김 안내 → 다시 연결 → 내용·빈 상태를 본다.
// 목록 위젯(widgetOffline.test.tsx)과 펼친 본문(dashboard/bodyOffline.test.tsx)의 표 방식 테스트가 함께 쓴다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type JsonBodyType } from 'msw'
import type { ReactElement } from 'react'
import { expect, test } from 'vitest'

import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'

import { gate } from './loadErrorRetry'
import { controlOnline, pausedStatuses } from './offline'
import { renderScreen } from './renderScreen'

export type OfflineWidgetRow = {
  name: string
  element: ReactElement
  /** 응답을 붙잡아 볼 목록 조회(/api/v1 뒤 경로). */
  path: string
  full: JsonBodyType
  /** 진짜 빈 상태가 있는 위젯만. */
  empty?: JsonBodyType
  errorId: string
  /** 진짜 빈 상태가 없는 위젯(건수 요약·상세)은 생략. */
  emptyId?: string
  itemText: string | RegExp
  /** 함께 나가는 다른 조회 — 곧바로 답한다. */
  others?: ReturnType<typeof http.get>[]
}

/** 끊김 안내와 잠긴 「다시 시도」를 확인한다. */
export async function expectPausedNotice(errorId: string) {
  const notice = await screen.findByTestId(errorId)
  expect(notice).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(within(notice).getByRole('button', { name: /다시 시도/ })).toHaveAttribute('aria-disabled', 'true')
}

/** 테스트 파일 맨 위에서 한 번 부른다 — 테스트가 끝날 때마다 다시 연결하는 정리(controlOnline)를 함께 건다. */
export function offlineWidgets() {
  const { goOffline, goOnline } = controlOnline()

  /** 끊긴 채 위젯을 연다 — path 의 응답은 release 할 때까지 붙잡는다. calls 는 그 조회의 요청 수. route 는 화면 주소(생략하면 기본). */
  function openOffline(element: ReactElement, path: string, body: JsonBodyType, others: OfflineWidgetRow['others'] = [], route?: string) {
    goOffline()
    const hold = gate()
    let count = 0
    renderScreen(element, {
      path: route,
      handlers: [
        http.get(`/api/v1${path}`, async () => {
          count += 1
          await hold.promise
          return HttpResponse.json(body)
        }),
        ...others,
      ],
    })
    return { release: () => act(async () => hold.release()), calls: () => count }
  }

  /** 표의 행마다 「끊김 → 내용」, 빈 상태가 있는 행은 「끊김 → 진짜 빈 상태」도 판정한다. describe 안에서 부른다. */
  function testRows(rows: OfflineWidgetRow[]) {
    test.each(rows)('$name — 끊김을 알리고, 다시 연결되면 내용을 보인다', async (row) => {
      const view = openOffline(row.element, row.path, row.full, row.others)
      await expectPausedNotice(row.errorId)
      if (row.emptyId) expect(screen.queryByTestId(row.emptyId)).toBeNull()
      // 홈 밖(AI 채팅)처럼 혼자 놓여도 status 로 꼭 한 번 읽는다 — 보이는 안내는 읽지 않는다.
      expect(screen.getByTestId(row.errorId)).not.toHaveAttribute('role')
      await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))

      goOnline()
      await waitFor(() => expect(view.calls()).toBeGreaterThan(0))
      expect(screen.getByTestId(row.errorId)).toHaveTextContent(LIST_PAUSED_LABEL)

      await view.release()
      expect(await screen.findByText(row.itemText)).toBeInTheDocument()
      expect(screen.queryByTestId(row.errorId)).toBeNull()
    })

    test.each(rows.filter((row) => row.emptyId))('$name — 정말 비었으면 다시 연결한 뒤 빈 상태를 보인다', async (row) => {
      const view = openOffline(row.element, row.path, row.empty, row.others)
      await expectPausedNotice(row.errorId)

      goOnline()
      await view.release()
      expect(await screen.findByTestId(row.emptyId!)).toBeInTheDocument()
      expect(screen.queryByTestId(row.errorId)).toBeNull()
    })
  }

  return { goOffline, goOnline, openOffline, testRows }
}
