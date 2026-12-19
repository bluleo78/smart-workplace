// 프로젝트 조회 실패 안내 가르기(WP-3049) — 404·403 은 「없음·권한 없음」, 그 밖(5xx·연결 끊김)은 다시 시도가 있는 실패 안내.
import { fireEvent, render, screen } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import { ProjectUnavailableState } from './ProjectUnavailableState'

/** 지정한 상태 코드로 실패한 조회 결과를 흉내 낸다 — status 가 없으면 응답 없는 연결 오류. */
function failedQuery(status?: number, refetch: () => unknown = vi.fn()) {
  const error =
    status === undefined
      ? new AxiosError('Network Error', 'ERR_NETWORK')
      : new AxiosError('x', undefined, undefined, undefined, { status } as AxiosResponse)
  return { error, isError: true, isFetching: false, data: undefined, errorUpdateCount: 1, refetch }
}

/** 같은 화면의 다른 조회 — 기본은 데이터 없이 실패한 채 멈춘 상태. */
function relatedQuery(overrides: Partial<{ isError: boolean; isFetching: boolean; errorUpdateCount: number; data: unknown }> = {}) {
  return { isError: true, isFetching: false, errorUpdateCount: 1, data: undefined as unknown, refetch: vi.fn(), ...overrides }
}

function renderState(query: ReturnType<typeof failedQuery>) {
  return render(
    <MemoryRouter>
      <ProjectUnavailableState query={query} projectKey="WP" />
    </MemoryRouter>,
  )
}

describe('ProjectUnavailableState', () => {
  it.each([404, 403])('%i 이면 없음·권한 없음 안내이고 다시 시도는 없다', (status) => {
    renderState(failedQuery(status))
    expect(screen.getByRole('heading', { level: 1, name: '프로젝트를 불러올 수 없습니다' })).toBeTruthy()
    expect(screen.getByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).toBeTruthy()
    expect(screen.queryByText('다시 시도')).toBeNull()
  })

  // 라벨을 둔 사례 — 네트워크 오류는 상태 코드가 없어 이름이 undefined 로 찍히지 않게 한다
  it.each([
    ['500', 500],
    ['네트워크', undefined],
  ] as const)('%s 실패면 불러오지 못했다는 안내와 다시 시도를 보인다', (_label, status) => {
    renderState(failedQuery(status))
    expect(screen.getByText('프로젝트를 불러오지 못했습니다')).toBeTruthy()
    // 전체 화면이라 h1 제목이 있어야 한다(WP-3049)
    expect(screen.getByRole('heading', { level: 1, name: '프로젝트를 불러오지 못했습니다' })).toBeTruthy()
    expect(screen.getByTestId('project-load-error')).toBeTruthy()
    expect(screen.getByRole('button', { name: /다시 시도/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: '프로젝트 목록으로' })).toBeTruthy()
    expect(screen.queryByText(/존재하지 않거나/)).toBeNull()
  })

  // 실패 종류를 모르는 채 그려지면(새로 띄운 화면이 실패한 캐시를 다시 부르는 중·멈춘 첫 조회) 어느 안내로도 단정하지 않는다(WP-3049 리뷰)
  it.each([
    ['다시 부르는 중', { errorUpdateCount: 1, isFetching: true }],
    ['실패한 적 없이 멈춤', { errorUpdateCount: 0, isFetching: false }],
  ] as const)('종류를 모르면(%s) 로딩을 보이고 다시 시도는 없다', (_label, state) => {
    renderState({ ...failedQuery(403), error: null, isError: false, ...state } as unknown as ReturnType<typeof failedQuery>)
    expect(screen.getByText('로딩 중…')).toBeTruthy()
    expect(screen.queryByText('다시 시도')).toBeNull()
    expect(screen.queryByText(/존재하지 않거나/)).toBeNull()
  })

  it('404 뒤 다시 부르는 동안에도 없음·권한 없음 안내를 유지한다', () => {
    const failed = failedQuery(404)
    const { rerender } = renderState(failed)
    rerender(
      <MemoryRouter>
        <ProjectUnavailableState query={{ ...failed, error: null, isError: false, isFetching: true }} projectKey="WP" />
      </MemoryRouter>,
    )
    expect(screen.getByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).toBeTruthy()
  })

  it('다시 시도를 누르면 refetch 를 부른다', () => {
    const refetch = vi.fn()
    renderState(failedQuery(500, refetch))
    fireEvent.click(screen.getByRole('button', { name: /다시 시도/ }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  // 같은 화면의 다른 조회가 함께 실패했으면 다시 시도가 같이 다시 부른다 — 실패하지 않은 조회는 부르지 않는다(WP-3049)
  it('다시 시도는 함께 실패한 다른 조회도 다시 부르고, 성공한 조회는 건드리지 않는다', () => {
    const projectRefetch = vi.fn()
    const failedRelated = relatedQuery()
    const okRelated = relatedQuery({ isError: false, errorUpdateCount: 0, data: [] })
    render(
      <MemoryRouter>
        <ProjectUnavailableState query={failedQuery(500, projectRefetch)} projectKey="WP" relatedQueries={[failedRelated, okRelated]} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: /다시 시도/ }))
    expect(projectRefetch).toHaveBeenCalledTimes(1)
    expect(failedRelated.refetch).toHaveBeenCalledTimes(1)
    expect(okRelated.refetch).not.toHaveBeenCalled()
  })

  // 데이터 없이 실패한 조회는 다시 부르는 동안 isError 가 꺼진다(pending) — 그래도 잠금을 지켜야 한다
  it('함께 실패한 다른 조회를 다시 부르는 동안(pending)에는 다시 시도를 잠근다', () => {
    const refetch = vi.fn()
    render(
      <MemoryRouter>
        <ProjectUnavailableState
          query={failedQuery(500, refetch)}
          projectKey="WP"
          relatedQueries={[relatedQuery({ isError: false, isFetching: true })]}
        />
      </MemoryRouter>,
    )
    const retry = screen.getByRole('button', { name: /다시 시도/ })
    expect(retry).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(retry)
    expect(refetch).not.toHaveBeenCalled()
  })
})
