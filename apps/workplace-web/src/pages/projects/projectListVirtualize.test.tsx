// 프로젝트가 100개를 넘으면 목록을 창 렌더링(lib/rowWindow)으로 그린다(WP-2881).
// 521건에서 정렬·즐겨찾기 토글이 메인 스레드를 막던 것을, 화면 근처 행만 그려 한 번에 맞추는 행 수를 묶어 둔다.
// jsdom 은 레이아웃이 없어 clientHeight 가 0 이면 창 렌더링이 꺼진다(전부 그림) — useRowWindow.test 처럼 스크롤 영역(page-body)의
// clientHeight 만 흉내 내 창을 켠다. 행 높이는 잴 수 없어 기본값(61px)이 쓰인다.
// progressLabel 호출 수 mock 은 파일 단위라 이 테스트만 별도 파일로 둔다.
import { act, fireEvent, renderHook, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useEffect } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import ProjectListPage from '@/pages/projects/ProjectListPage'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { API } from '@/test/kits/projects/projectScreens'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import type { ProjectResponse } from '@/types/project'

import { createProjects } from '../../../e2e/factories/project.factory'
import { type ProjectListItem, useProjectListWindow } from './components/useProjectListWindow'

// 실제 progressLabel 을 그대로 부르되 호출 수만 센다.
const labelCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('./components/projectProgress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./components/projectProgress')>()
  return {
    ...actual,
    progressLabel: (...args: Parameters<typeof actual.progressLabel>) => {
      labelCalls.count += 1
      return actual.progressLabel(...args)
    },
  }
})

/** 300건 — 번호가 클수록 최근(최근순 첫 행 P300), 이름순 첫 행은 P001. */
const projects = createProjects(300)

/** 흉내 낼 스크롤 영역 높이(px) — 61px 행 기준 맨 위에서 (800+400)/61 ≈ 20행이 그려진다. */
const VIEWPORT_H = 800
/** 지금 흉내 내는 스크롤 영역 높이 — 레이아웃 전(0)을 흉내 낼 테스트만 잠시 바꾸고 afterEach 가 되돌린다. */
let viewportH = VIEWPORT_H
afterEach(() => {
  viewportH = VIEWPORT_H
})
const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
// 첫 마운트의 레이아웃 효과(useRowWindow)가 읽기 전에 깔아야 하므로 파일 전체에 건다. 이 파일 밖(전부 그리는 테스트)에는 영향이 없다.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.testid === 'page-body' ? viewportH : 0
    },
  })
})
afterAll(() => {
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
})

/** 화면에 그려진 행의 프로젝트 키를 위에서부터 읽는다. */
function renderedKeys() {
  return screen
    .queryAllByTestId(/^project-row-(?!meta-)/)
    .map((row) => row.getAttribute('data-testid')!.replace('project-row-', ''))
}

/** 그려진 행 모두가 렌더 건너뛰기(content-visibility) 켜짐 여부와 aria-setsize 값이 같은지 본다 — 범위 전·후 판정에 쓴다(WP-2881 리뷰). */
function expectRenderedRows({ skipRendering, setSize }: { skipRendering: boolean; setSize: string | null }) {
  for (const key of renderedKeys()) {
    const row = screen.getByTestId(`project-row-${key}`)
    expect(row.className.includes('[content-visibility:auto]')).toBe(skipRendering)
    expect(row.getAttribute('aria-setsize')).toBe(setSize)
  }
}

function renderList() {
  const favorites = projectFavoriteHandlers()
  return renderScreen(
    <main>
      <Routes>
        <Route path="/projects" element={<ProjectListPage />} />
      </Routes>
    </main>,
    {
      path: '/projects',
      handlers: [
        http.get(`${API}/projects`, () =>
          HttpResponse.json({ content: projects, page: 0, size: 10, totalElements: projects.length, totalPages: 1 }),
        ),
        ...favorites.handlers,
        ...shellHandlers,
      ],
    },
  )
}

describe('프로젝트 목록 창 가림', () => {
  test('행이 100개를 넘으면 일부만 그린다', async () => {
    renderList()
    await screen.findByTestId('project-row-P300')
    const count = renderedKeys().length
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(100)
  })

  test('정렬을 바꾸면 창 가림 목록의 첫 행이 이름순 첫 프로젝트가 된다', async () => {
    const { user, queryClient } = renderList()
    await screen.findByTestId('project-row-P300')
    expect(renderedKeys()[0]).toBe('P300')
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const before = labelCalls.count

    await user.click(screen.getByTestId('project-sort-toggle'))
    await vi.waitFor(() => expect(renderedKeys()[0]).toBe('P001'))

    // 300행을 다 다시 그렸다면 300 이상 늘었을 것 — 창 안의 행만 그린다.
    expect(labelCalls.count - before).toBeLessThan(100)
  })

  test('즐겨찾기를 켜면 창 가림 목록 맨 위에 즐겨찾기 머리글과 그 행이 온다', async () => {
    const { user } = renderList()
    await screen.findByTestId('project-row-P300')
    expect(screen.queryByTestId('fav-group')).toBeNull()

    await user.click(await screen.findByTestId('fav-toggle-P300'))

    await screen.findByTestId('fav-group')
    const first = (await screen.findAllByTestId(/^project-row-(?!meta-)/))[0]
    expect(first.getAttribute('data-testid')).toBe('project-row-P300')
    expect(first.getAttribute('aria-posinset')).toBe('1')
    expect(first.getAttribute('aria-setsize')).toBe('300')
  })

  // 캐시에 목록이 이미 있으면 로딩 없이 목록과 Page.Body 가 한 커밋에 붙는다 — 스크롤 요소를 상태로 들고 있어 붙는 즉시 스크롤 구독이 걸려야 한다.
  test('캐시된 목록으로 바로 그려져도 스크롤 요소를 잡아 스크롤하면 그 자리의 행을 그린다', async () => {
    const favorites = projectFavoriteHandlers()
    const { user } = renderScreen(
      <main>
        <Link to="/other">떠나기</Link>
        <Link to="/projects">돌아오기</Link>
        <Routes>
          <Route path="/projects" element={<ProjectListPage />} />
          <Route path="/other" element={<p>다른 화면</p>} />
        </Routes>
      </main>,
      {
        path: '/projects',
        handlers: [
          http.get(`${API}/projects`, () =>
            HttpResponse.json({ content: projects, page: 0, size: 10, totalElements: projects.length, totalPages: 1 }),
          ),
          ...favorites.handlers,
          ...shellHandlers,
        ],
      },
    )
    await screen.findByTestId('project-row-P300')
    // 화면을 떠났다 돌아오면 쿼리 캐시(staleTime 30초)로 로딩 없이 바로 그려진다.
    await user.click(screen.getByText('떠나기'))
    await screen.findByText('다른 화면')
    await user.click(screen.getByText('돌아오기'))

    const first = (await screen.findAllByTestId(/^project-row-(?!meta-)/))[0]
    expect(first.getAttribute('data-testid')).toBe('project-row-P300')
    expect(first.getAttribute('aria-setsize')).toBe('300')

    // 스크롤 구독이 걸렸다면 스크롤 위치(61px × 150행)의 행이 그려지고 맨 위 행은 빠진다.
    const body = screen.getByTestId('page-body')
    await act(async () => {
      body.scrollTop = 61 * 150
      fireEvent.scroll(body)
    })
    await vi.waitFor(() => expect(renderedKeys()).toContain('P150'))
    expect(renderedKeys()).not.toContain('P300')
  })
  // 범위가 아직 없는 첫 렌더(레이아웃 전)도 창 렌더링과 같은 감싸개로 그려야 한다 — 감싸개가 다르면 범위가 생기는 순간 모든 행이 떼였다 다시 붙는다(WP-2881 리뷰 후속).
  test('레이아웃 전에 전부 그린 행은 범위가 생겨도 다시 붙지 않고 그대로 남는다', async () => {
    viewportH = 0
    renderList()
    await screen.findByTestId('project-row-P300')
    // 범위 전에도 300행 모두가 data-index 감싸개 안에 그려진다. 첫 행은 정렬·머리글 가정 없이 DOM 에서 읽는다.
    expect(renderedKeys()).toHaveLength(300)
    const firstKey = renderedKeys()[0]
    const before = screen.getByTestId(`project-row-${firstKey}`)
    expect(before.closest('[data-index]')).not.toBeNull()
    // 범위 전에는 전부 그리므로 렌더 건너뛰기(content-visibility)를 켠 채 둔다 — 꺼 두면 큰 목록 전체를 처음부터 레이아웃한다(WP-2881 리뷰).
    // aria-setsize 도 범위가 생겨 일부만 그릴 때만 붙는다.
    expectRenderedRows({ skipRendering: true, setSize: null })

    // 영역이 생기고 스크롤 이벤트로 범위를 계산하면 창 밖 행만 빠지고 창 안 행은 같은 DOM 노드로 남는다.
    viewportH = VIEWPORT_H
    const body = screen.getByTestId('page-body')
    await act(async () => {
      fireEvent.scroll(body)
    })
    await vi.waitFor(() => expect(renderedKeys().length).toBeLessThan(100))
    expect(screen.getByTestId(`project-row-${firstKey}`)).toBe(before)
    expect(before.isConnected).toBe(true)
    // 범위가 생긴 뒤 그려진 행은 건너뛰기를 끄고 전체 행 수·순번을 단다.
    expectRenderedRows({ skipRendering: false, setSize: '300' })
  })

  // 초점이 있는 행이 범위 밖으로 스크롤돼도 언마운트되지 않아야 한다 — 아니면 초점이 body 로 떨어져 키보드 사용자가 자리를 잃는다.
  test('즐겨찾기 별에 초점이 있는 채로 멀리 스크롤해도 그 행이 그대로 있고 초점도 유지된다', async () => {
    renderList()
    const star = await screen.findByTestId('fav-toggle-P300')
    act(() => star.focus())
    expect(document.activeElement).toBe(star)

    const body = screen.getByTestId('page-body')
    await act(async () => {
      body.scrollTop = 61 * 150
      fireEvent.scroll(body)
    })
    // 스크롤 자리의 행은 그려지고, 맨 위 쪽의 다른 행은 빠진다 — 창 가림이 실제로 움직였다.
    await vi.waitFor(() => expect(renderedKeys()).toContain('P150'))
    expect(renderedKeys()).not.toContain('P299')

    // 그런데도 초점 행은 남아 있고 초점은 별에 그대로다.
    expect(star.isConnected).toBe(true)
    expect(screen.getByTestId('fav-toggle-P300')).toBe(star)
    expect(document.activeElement).toBe(star)
  })
})

// 훅 단위 판정(WP-2881 리뷰) — 화면 전체로는 만들기 어려운 상태 전환(행 수가 문턱을 오가기·목록 요소가 바뀌기)을 훅에 직접 준다.
describe('useProjectListWindow', () => {
  /** 행 n개 항목(머리글 없음) — 키는 프로젝트 id 로 갈린다. */
  function rowItems(list: ProjectResponse[]): ProjectListItem[] {
    return list.map((project, i) => ({ kind: 'row', project, fav: false, pos: i + 1 }))
  }
  /** 흉내 낸 clientHeight 가 걸리는 스크롤 요소(page-body) — 창 범위가 계산되게 한다. 테스트가 끝나면 afterEach 가 떼어 낸다. */
  function makeScrollEl() {
    const el = document.createElement('div')
    el.dataset.testid = 'page-body'
    document.body.appendChild(el)
    return el
  }
  afterEach(() => {
    document.body.querySelectorAll(':scope > [data-testid="page-body"]').forEach((el) => el.remove())
  })
  /** 첫 행(role=listitem) 높이를 rowH 로 흉내 낸 목록 요소. jsdom 은 레이아웃이 없어 getBoundingClientRect 만 바꾼다. */
  function makeListEl(rowH: number) {
    const list = document.createElement('div')
    const row = document.createElement('div')
    row.setAttribute('role', 'listitem')
    row.getBoundingClientRect = () => ({ height: rowH }) as DOMRect
    list.appendChild(row)
    return list
  }
  // 렌더마다 같은 ref 여야 한다 — 새 객체면 크기 재기 효과가 렌더마다 다시 돌아 끝없이 갱신된다(페이지의 useRef 와 같게).
  const headRef = { current: null }
  type WindowProps = { items: ProjectListItem[]; scrollEl?: HTMLDivElement | null; listEl?: HTMLDivElement | null }
  /** 훅을 띄운다 — 바꾸지 않는 옵션(데스크톱·정렬 키·머리 줄 없음)은 여기서 채운다. */
  function renderWindow(initialProps: WindowProps) {
    return renderHook(
      ({ items, scrollEl = null, listEl = null }: WindowProps) =>
        useProjectListWindow({ items, rowCount: items.filter((it) => it.kind === 'row').length, scrollEl, listEl, headRef, isMobile: false, resetKey: 'recent' }),
      { initialProps },
    )
  }

  test('머리글을 아직 재지 못했을 때 머리글 기본 높이는 실제 그려지는 24px 이다', () => {
    const { result } = renderWindow({ items: [{ kind: 'favHeader' }, ...rowItems(projects.slice(0, 120))] })
    expect(result.current.offsets[1]).toBe(24)
  })

  test('창 렌더링이 꺼졌다 다시 켜지면 꺼지기 전 초점 행을 고정해 그리지 않는다', () => {
    const scrollEl = makeScrollEl()
    const many = rowItems(projects.slice(0, 150))
    const { result, rerender } = renderWindow({ items: many, scrollEl })
    // 창 밖(140번째) 항목에 초점이 들어온 것처럼 알린다 — 고정돼 그려진다.
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-index', '140')
    const target = document.createElement('button')
    wrapper.appendChild(target)
    act(() => result.current.onFocusCapture({ target, currentTarget: wrapper } as unknown as React.FocusEvent<HTMLElement>))
    const hasIndex = (i: number) => result.current.segments?.some((seg) => seg.kind === 'row' && seg.index === i) ?? false
    expect(hasIndex(140)).toBe(true)

    // 100행 이하로 줄면 창이 꺼지고(핸들러도 떨어져 blur 를 못 본다), 다시 늘면 옛 초점 행을 고정하지 않는다.
    rerender({ items: rowItems(projects.slice(0, 50)), scrollEl })
    expect(result.current.segments).toBeNull()
    rerender({ items: many, scrollEl })
    expect(result.current.segments).not.toBeNull()
    expect(hasIndex(140)).toBe(false)
  })

  // 범위가 바뀔 때마다 크기를 다시 재는데, 같은 높이를 새 객체로 넣으면 한 번 더 그린다(WP-2881 리뷰 후속).
  test('스크롤로 범위만 바뀌고 행 높이가 같으면 다시 재도 더 그리지 않는다', () => {
    const scrollEl = makeScrollEl()
    const items = rowItems(projects.slice(0, 150))
    // 렌더마다 같은 목록 요소여야 한다(첫 행 70px) — 새 요소면 크기 재기 효과가 렌더마다 다시 돈다.
    const listEl = makeListEl(70)
    // 커밋된 렌더만 센다 — 같은 값 setState 는 React 가 컴포넌트를 한 번 불러 본 뒤 버리기도 해(커밋 없음) 호출 수로는 가를 수 없다.
    let renders = 0
    const { result } = renderHook(() => {
      useEffect(() => {
        renders += 1
      })
      return useProjectListWindow({ items, rowCount: items.length, scrollEl, listEl, headRef, isMobile: false, resetKey: 'recent' })
    })
    expect(result.current.offsets[1]).toBe(70)
    const offsetsBefore = result.current.offsets
    const rendersBefore = renders
    act(() => {
      scrollEl.scrollTop = 70 * 80
      fireEvent.scroll(scrollEl)
    })
    expect(result.current.segments?.some((seg) => seg.kind === 'row' && seg.index === 80)).toBe(true)
    // 범위 갱신 한 번만 커밋한다 — 다시 잰 같은 높이(70)로는 상태가 바뀌지 않는다.
    expect(renders - rendersBefore).toBe(1)
    expect(result.current.offsets).toBe(offsetsBefore)
  })

  test('목록 요소가 다시 붙으면(오류 → 다시 시도) 새 목록에서 행 높이를 다시 잰다', () => {
    const scrollEl = makeScrollEl()
    const items = rowItems(projects.slice(0, 150))
    const { result, rerender } = renderWindow({ items, scrollEl, listEl: makeListEl(70) })
    expect(result.current.offsets[1]).toBe(70)
    rerender({ items, scrollEl, listEl: makeListEl(50) })
    expect(result.current.offsets[1]).toBe(50)
  })
})
