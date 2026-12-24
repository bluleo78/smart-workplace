// 사람·조직 선택 팝오버(role=dialog) 접근 가능한 이름(WP-2067).
import { onlineManager } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import { createMember } from '../../../e2e/factories/auth.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'
import { userGroupKeys } from '../../hooks/queries/userGroupKeys'
import type { UserGroupNode } from '../../types/userGroup'
import { PeopleAndDepartmentPicker } from './PeopleAndDepartmentPicker'

describe('PeopleAndDepartmentPicker', () => {
  it('열면 「사람·조직 선택」 이름의 팝오버가 보인다', async () => {
    renderScreen(
      <PeopleAndDepartmentPicker
        open
        onOpenChange={vi.fn()}
        trigger={<button type="button">추가</button>}
        existingUserIds={new Set()}
        onSelectPerson={vi.fn()}
      />,
      {
        handlers: [
          http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
          http.get('/api/v1/user-groups', () => HttpResponse.json([])),
        ],
      },
    )
    expect(await screen.findByRole('dialog', { name: '사람·조직 선택' })).toBeInTheDocument()
  })

  it('검색창이 보이는 안내와 같은 이름의 콤보박스로 읽힌다(WP-2967)', async () => {
    renderScreen(
      <PeopleAndDepartmentPicker
        open
        onOpenChange={vi.fn()}
        trigger={<button type="button">추가</button>}
        existingUserIds={new Set()}
        onSelectPerson={vi.fn()}
      />,
      {
        handlers: [
          http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
          http.get('/api/v1/user-groups', () => HttpResponse.json([])),
        ],
      },
    )
    expect(await screen.findByRole('combobox', { name: '이름·그룹으로 검색' })).toBeInTheDocument()
  })

  // cmdk 1.1.1 은 통제형 value 로 첫 후보를 골라도 aria-activedescendant 를 달지 않았다(patch 로 보정) — 키를 누르지 않은
  // 「검색 결과 1건」 상태에서 읽기 도구가 그 후보를 가리키는지 실제 사용처로 지킨다.
  it('검색 결과가 1건이면 키를 누르지 않아도 검색창·목록이 그 후보를 aria-activedescendant 로 가리킨다(WP-2964)', async () => {
    const user = userEvent.setup()
    renderScreen(
      <PeopleAndDepartmentPicker
        open
        onOpenChange={vi.fn()}
        trigger={<button type="button">추가</button>}
        existingUserIds={new Set()}
        onSelectPerson={vi.fn()}
      />,
      {
        handlers: [
          // 검색어와 상관없이 구성원 1명만 돌려준다 — 검색 결과가 정확히 1건인 상태.
          http.get('/api/v1/members', () =>
            HttpResponse.json({
              content: [createMember({ userId: 101, username: 'park.hubo', name: '박후보', email: 'park.hubo@example.com' })],
              page: 0,
              size: 20,
              totalElements: 1,
              totalPages: 1,
            }),
          ),
          http.get('/api/v1/user-groups', () => HttpResponse.json({ shared: [], personal: [] })),
        ],
      },
    )

    const combobox = await screen.findByRole('combobox')
    await user.click(combobox)
    await user.paste('후보')
    // 검색어 debounce(300ms) 뒤 결과가 지금 검색어의 것이 되면 박후보 줄이 고를 수 있는 상태가 된다 — 줄은 다시 그려질 수 있어 매번 다시 찾는다.
    await waitFor(() => {
      const option = screen.getByRole('option', { name: /박후보/ })
      expect(option).toHaveAttribute('aria-selected', 'true')
      expect(combobox).toHaveAttribute('aria-activedescendant', option.id)
      expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', option.id)
    })
  })

  it('사람을 고르면 kind 를 함께 넘긴다', async () => {
    const user = userEvent.setup()
    const onSelectPerson = vi.fn()
    renderScreen(
      <PeopleAndDepartmentPicker
        open
        onOpenChange={vi.fn()}
        trigger={<button type="button">추가</button>}
        existingUserIds={new Set()}
        onSelectPerson={onSelectPerson}
      />,
      {
        handlers: [
          http.get('/api/v1/members', () =>
            HttpResponse.json({
              content: [createMember({ userId: 201, username: 'bot.ai', name: '일정봇', email: 'bot@example.com', kind: 'AGENT' })],
              page: 0,
              size: 20,
              totalElements: 1,
              totalPages: 1,
            }),
          ),
          http.get('/api/v1/user-groups', () => HttpResponse.json({ shared: [], personal: [] })),
        ],
      },
    )
    const option = await screen.findByRole('option', { name: /일정봇/ })
    await waitFor(() => expect(option).not.toHaveAttribute('aria-disabled', 'true'))
    await user.click(screen.getByRole('option', { name: /일정봇/ }))
    expect(onSelectPerson).toHaveBeenCalledWith(201, { name: '일정봇', kind: 'AGENT' })
  })

  const status = () => screen.getByTestId('share-target-result-status')
  // 공지는 0ms 타이머로 채워진다 — 「알리지 않는다」를 볼 때는 그 타이머가 돌 시간을 준 뒤(300ms debounce 보다 짧게) 본다.
  const afterFill = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))
  /** 상태 글이 바뀔 때마다 모은다(빈 글은 뺀다) — 시간에 기대지 않고 읽힌 순서를 본다. */
  const recordStatus = () => {
    const seen: string[] = []
    const observer = new MutationObserver(() => {
      const text = status().textContent
      if (text) seen.push(text)
    })
    observer.observe(status(), { childList: true, characterData: true, subtree: true })
    return seen
  }
  const person = (userId: number, name: string) =>
    createMember({ userId, username: `user${userId}`, name, email: `user${userId}@example.com` })
  const page = (content: ReturnType<typeof createMember>[], totalPages = 1) =>
    HttpResponse.json(createPageResponse(content, { size: 20, totalElements: content.length * totalPages, totalPages }))
  /** 20명이 오고 다음 쪽이 남은 첫 쪽. */
  const firstOfTwoPages = () => page(Array.from({ length: 20 }, (_, i) => person(i + 1, `사람${i + 1}`)), 2)
  /** 검색어(search 파라미터)별 사람 응답을 정해 창을 띄우고 검색창 입력 도우미를 돌려준다. */
  function renderPicker(
    people: (search: string, pageNo: number) => Response | Promise<Response>,
    {
      shared = [],
      onSelectDepartment,
      groupsReady,
      groups,
      queryRetry,
    }: {
      shared?: UserGroupNode[]
      onSelectDepartment?: () => void
      groupsReady?: Promise<void>
      /** /user-groups 응답을 바꾼다 — 없으면 shared 를 담은 트리(WP-3281). */
      groups?: () => Response | Promise<Response>
      /** 조회 재시도 횟수 — 재시도를 기다리다 연결이 끊기는 상태를 만들 때만(WP-3281). */
      queryRetry?: number
    } = {},
  ) {
    const { user, queryClient } = renderScreen(
      <PeopleAndDepartmentPicker
        open
        onOpenChange={vi.fn()}
        trigger={<button type="button">추가</button>}
        existingUserIds={new Set()}
        onSelectPerson={vi.fn()}
        onSelectDepartment={onSelectDepartment}
      />,
      {
        queryRetry,
        handlers: [
          http.get('/api/v1/members', ({ request }) => {
            const params = new URL(request.url).searchParams
            return people(params.get('search') ?? '', Number(params.get('page') ?? 0))
          }),
          http.get('/api/v1/user-groups', async () => {
            await groupsReady
            return groups ? groups() : HttpResponse.json({ shared, personal: [] })
          }),
        ],
      },
    )
    const search = async (text: string) => {
      const combobox = screen.getByRole('combobox')
      await user.clear(combobox)
      await user.click(combobox)
      await user.paste(text)
    }
    return { user, search, queryClient }
  }

  describe('검색 상태 공지(WP-3261)', () => {
    it('검색어를 바꾸면 결과 건수를 알리고, 받는 동안에는 이전 건수를 남기지 않는다(WP-3261)', async () => {
      const held = gate()
      const { search } = renderPicker(async (q) => {
        if (!q) return page([person(1, '김하나'), person(2, '이두리')])
        await held.promise
        return page([person(3, '박세찬')])
      })
      await screen.findByRole('option', { name: /김하나/ })
      await afterFill()
      expect(status()).toBeEmptyDOMElement()

      const seen = recordStatus()
      await search('박')
      await waitFor(() => expect(status()).toHaveTextContent(/^검색 중…$/))
      held.release()
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 1건$/))
      // 이전 목록의 수(「후보 2건」)가 끼지 않는다.
      expect(seen).toEqual(['검색 중…', '후보 1건'])
    })

    it('0건이면 「결과가 없습니다」를 알리고 다음 0건 검색에서도 다시 알린다(WP-3261)', async () => {
      const { search } = renderPicker((q) => page(q ? [] : [person(1, '김하나')]))
      await screen.findByRole('option', { name: /김하나/ })

      const seen = recordStatus()
      const emptyCount = () => seen.filter((text) => text === '결과가 없습니다').length
      await search('zz')
      await waitFor(() => expect(emptyCount()).toBe(1))
      // 글이 바뀔 때만 모이므로, 두 번째가 모였다는 것은 비워졌다가 다시 채워졌다는 뜻이다.
      await search('zzz')
      await waitFor(() => expect(emptyCount()).toBe(2))
    })

    it('사람을 더 받을 게 있으면 「건 이상」으로 알린다(WP-3261)', async () => {
      // jsdom 의 IntersectionObserver 는 빈 구현이라 다음 쪽을 부르지 않는다.
      const { search } = renderPicker(firstOfTwoPages)
      await screen.findByRole('option', { name: /사람20/ })

      await search('사람')
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 20건 이상$/))
    })

    it('부서가 먼저 걸러져도 사람을 받는 동안은 「검색 중…」, 받은 뒤 합계를 알린다(WP-3261)', async () => {
      const held = gate()
      const dev: UserGroupNode = {
        id: 10, code: null, name: '개발팀', parentId: null, ownerId: null, visibility: 'SHARED', sortOrder: 0, children: [],
      }
      const { user, search } = renderPicker(
        async (q) => {
          if (!q) return page([])
          await held.promise
          return page([person(1, '김개발')])
        },
        { shared: [dev], onSelectDepartment: vi.fn() },
      )
      await screen.findByTestId('share-target-department-10')

      await search('개발')
      await waitFor(() => expect(status()).toHaveTextContent(/^검색 중…$/))
      held.release()
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 2건$/))
      await user.click(screen.getByTestId('share-target-tab-departments'))
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 1건$/))
    })

    it('이어 받아 수가 늘면 다시 알리지 않고 문구만 소리 없이 맞춘다(WP-3261, WP-3395)', async () => {
      // 목록 끝 감시를 직접 교차시킨다 — 목록 끝까지 스크롤한 것과 같다.
      const io = controlIntersection()
      const { search } = renderPicker((q, pageNo) =>
        !q
          ? page([person(1, '김하나')])
          : pageNo === 0
            ? firstOfTwoPages()
            : HttpResponse.json(createPageResponse([person(21, '사람21')], { page: 1, size: 20, totalElements: 21, totalPages: 2 })),
      )
      await screen.findByRole('option', { name: /김하나/ })
      await search('사람')
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 20건 이상$/))
      await io.setUntil(() => screen.getByRole('option', { name: /사람21/ }))
      await afterFill()
      expect(status()).toHaveTextContent(/^후보 21건$/)
      expect(status()).toHaveAttribute('aria-live', 'off')
    })

    it('「사람」 탭에서는 조직도를 기다리지 않고 건수를 알린다(WP-3261)', async () => {
      const held = gate()
      const { user, search } = renderPicker((q) => page([person(q ? 3 : 1, q ? '박세찬' : '김하나')]), {
        onSelectDepartment: vi.fn(),
        groupsReady: held.promise,
      })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      await waitFor(() => expect(status()).toHaveTextContent(/^검색 중…$/))
      await screen.findByRole('option', { name: /박세찬/ })
      await user.click(screen.getByTestId('share-target-tab-people'))
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 1건$/))
      held.release()
    })

    it('사람을 골라 검색어가 비워지면 전체 목록 수를 알리지 않는다(WP-3261)', async () => {
      const { user, search } = renderPicker((q) => page(q ? [person(3, '박세찬')] : [person(1, '김하나'), person(2, '이두리')]))
      await screen.findByRole('option', { name: /김하나/ })

      await search('박')
      await waitFor(() => expect(status()).toHaveTextContent(/^후보 1건$/))
      await user.click(screen.getByRole('option', { name: /박세찬/ }))
      expect(screen.getByRole('combobox')).toHaveValue('')
      await screen.findByRole('option', { name: /김하나/ })
      await afterFill()
      expect(status()).toBeEmptyDOMElement()
    })

    it('검색에 실패하면 실패를 알린다(WP-3261)', async () => {
      const { search } = renderPicker((q) => (q ? new HttpResponse(null, { status: 500 }) : page([person(1, '김하나')])))
      await screen.findByRole('option', { name: /김하나/ })

      await search('박')
      await waitFor(() => expect(status()).toHaveTextContent(/^검색에 실패했습니다$/))
    })
  })

  describe('조회 실패·대기(WP-3281)', () => {
    const failed = () => new HttpResponse(null, { status: 500 })
    /** 사람은 검색어가 없을 때만 한 명, 검색하면 0명 — 검색 뒤 보일 후보가 없는 상태를 만든다. */
    const noMatch = (q: string) => page(q ? [] : [person(1, '김하나')])
    /** 목록 자리 글과 상태 영역 글이 똑같이 text 가 되는지 — 두 곳의 글이 같아 따로 본다. */
    const expectListAndStatus = async (text: string) => {
      await waitFor(() => expect(screen.getByRole('listbox').textContent).toBe(text))
      await waitFor(() => expect(status().textContent).toBe(text))
    }

    it('조직도를 받지 못하면 0건 대신 불러오지 못했다고 알린다(WP-3281)', async () => {
      const { search } = renderPicker(noMatch, { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      await expectListAndStatus('조직도·내 그룹을 불러오지 못했습니다')
    })

    it('조직 탭과 내 그룹 탭은 그 섹션 이름으로 실패를 알린다(WP-3281)', async () => {
      const { user, search } = renderPicker(noMatch, { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      await user.click(screen.getByTestId('share-target-tab-departments'))
      await expectListAndStatus('조직도를 불러오지 못했습니다')
      await user.click(screen.getByTestId('share-target-tab-groups'))
      await expectListAndStatus('내 그룹을 불러오지 못했습니다')
    })

    it('부서를 쓰지 않는 창은 내 그룹만 말한다(WP-3281)', async () => {
      const { search } = renderPicker(noMatch, { groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      await expectListAndStatus('내 그룹을 불러오지 못했습니다')
    })

    it('사람 탭에서는 조직도 실패를 말하지 않는다(WP-3281)', async () => {
      const { user, search } = renderPicker(noMatch, { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      await user.click(screen.getByTestId('share-target-tab-people'))
      await expectListAndStatus('결과가 없습니다')
    })

    it('둘 다 실패하면 두 문구를 함께 알린다(WP-3281)', async () => {
      const { search } = renderPicker(failed, { onSelectDepartment: vi.fn(), groups: failed })
      await search('박')
      await expectListAndStatus('사람 검색에 실패했습니다 · 조직도·내 그룹을 불러오지 못했습니다')
    })

    it('0건일 때 보이지 않는 조직도를 기다리지 않는다(WP-3281)', async () => {
      const held = gate()
      const { user, search } = renderPicker(noMatch, { onSelectDepartment: vi.fn(), groupsReady: held.promise })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      await user.click(screen.getByTestId('share-target-tab-people'))
      await expectListAndStatus('결과가 없습니다')
      held.release()
    })

    it('0건일 때 보이지 않는 사람 조회를 기다리지 않는다(WP-3281)', async () => {
      const held = gate()
      const { user, search } = renderPicker(
        async () => {
          await held.promise
          return page([])
        },
        { onSelectDepartment: vi.fn() },
      )
      await user.click(screen.getByTestId('share-target-tab-departments'))
      await search('없는말')
      await expectListAndStatus('결과가 없습니다')
      held.release()
    })

    // 연결을 끊는 테스트가 도중에 실패해도 다음 테스트는 온라인에서 시작한다.
    afterEach(() => act(() => onlineManager.setOnline(true)))
    const goOffline = () => act(() => onlineManager.setOnline(false))
    const goOnline = () => act(() => onlineManager.setOnline(true))

    it('연결이 끊겨 멈춘 검색은 0건 대신 실패를 알리고, 다시 연결되면 결과를 보인다(WP-3281)', async () => {
      const { search } = renderPicker((q) => page([q ? person(3, '박세찬') : person(1, '김하나')]))
      await screen.findByRole('option', { name: /김하나/ })
      // 조직도까지 받은 뒤에 끊는다 — 사람 조회만 멈춘다.
      await waitFor(() => expect(screen.getByTestId('share-target-tab-groups').textContent).toBe('내 그룹0'))
      goOffline()
      await search('박')
      await expectListAndStatus('검색에 실패했습니다')

      goOnline()
      await screen.findByRole('option', { name: /박세찬/ })
      await waitFor(() => expect(status().textContent).toBe('후보 1건'))
    })

    it('연결이 끊긴 채 열어도 처음부터 보이는 실패 문구를 알린다(WP-3281)', async () => {
      goOffline()
      renderPicker(() => page([person(1, '김하나')]), { onSelectDepartment: vi.fn() })
      await expectListAndStatus('사람을 불러오지 못했습니다 · 조직도·내 그룹을 불러오지 못했습니다')

      // 다시 연결되면 실패 문구가 남지 않는다.
      goOnline()
      await screen.findByRole('option', { name: /김하나/ })
      await waitFor(() => expect(status().textContent).not.toContain('불러오지 못했습니다'))
    })

    it('정상으로 열면 기본 목록을 알리지 않는다(WP-3281)', async () => {
      renderPicker(() => page([person(1, '김하나')]), { onSelectDepartment: vi.fn() })
      const seen = recordStatus()
      await screen.findByRole('option', { name: /김하나/ })
      await waitFor(() => expect(screen.getByTestId('share-target-tab-groups').textContent).toBe('내 그룹0'))
      await afterFill()
      expect(seen).toEqual([])
    })

    it('부서가 맞는데 사람 조회가 연결 끊김으로 멈추면 함께 알리고, 다시 연결되면 거둔다(WP-3281)', async () => {
      const { search } = renderPicker((q) => page([q ? person(3, '김개발') : person(1, '김하나')]), {
        shared: [devTeam],
        onSelectDepartment: vi.fn(),
      })
      await screen.findByRole('option', { name: /김하나/ })
      await screen.findByTestId('share-target-department-10')
      goOffline()
      await search('개발')
      await expectLineAndStatus('사람 검색에 실패했습니다', '후보 1건, 사람 검색에 실패했습니다')

      goOnline()
      await screen.findByRole('option', { name: /김개발/ })
      await waitFor(() => expect(status().textContent).toBe('후보 2건'))
      expect(failureLine()).not.toBeInTheDocument()
    })

    it('재시도를 기다리다 연결이 끊겨도 실패를 알린다(WP-3281)', async () => {
      let attempts = 0
      const { search } = renderPicker(
        (q) => {
          if (!q) return page([person(1, '김하나')])
          attempts += 1
          if (attempts > 1) return page([person(3, '박세찬')])
          // 첫 시도가 실패하는 순간 끊는다 — 재시도는 시작하지 못하고 멈춘다.
          onlineManager.setOnline(false)
          return failed()
        },
        { queryRetry: 1 },
      )
      await screen.findByRole('option', { name: /김하나/ })
      await waitFor(() => expect(screen.getByTestId('share-target-tab-groups').textContent).toBe('내 그룹0'))
      await search('박')
      await expectListAndStatus('검색에 실패했습니다')
      expect(attempts).toBe(1)

      goOnline()
      await screen.findByRole('option', { name: /박세찬/ })
    })

    it('조직도를 받지 못하면 탭에 0 을 붙이지 않는다(WP-3281)', async () => {
      const { search } = renderPicker(noMatch, { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await search('박')
      // 조직도 실패가 화면에 반영된 뒤에 본다 — 받는 중에 통과하지 않게.
      await expectListAndStatus('조직도·내 그룹을 불러오지 못했습니다')
      expect(screen.getByTestId('share-target-tab-departments').textContent).toBe('조직')
      expect(screen.getByTestId('share-target-tab-groups').textContent).toBe('내 그룹')
    })

    const devTeam: UserGroupNode = {
      id: 10, code: null, name: '개발팀', parentId: null, ownerId: null, visibility: 'SHARED', sortOrder: 0, children: [],
    }
    /** 후보 목록 위 실패 안내 줄 — 없으면 null. */
    const failureLine = () => screen.queryByTestId('share-target-load-failure')
    /** 안내 줄과 상태 영역이 각각 그 글이 되는지 — 상태 영역에는 건수가 앞에 붙을 수 있다. */
    const expectLineAndStatus = async (line: string, statusText: string) => {
      await waitFor(() => expect(failureLine()?.textContent).toBe(line))
      await waitFor(() => expect(status().textContent).toBe(statusText))
    }

    it('사람 조회가 실패해도 맞는 부서를 보이면서 실패를 함께 알린다(WP-3281)', async () => {
      const { search } = renderPicker((q) => (q ? failed() : page([person(1, '김하나')])), {
        shared: [devTeam],
        onSelectDepartment: vi.fn(),
      })
      await screen.findByRole('option', { name: /김하나/ })
      await search('개발')
      await expectLineAndStatus('사람 검색에 실패했습니다', '후보 1건, 사람 검색에 실패했습니다')
      expect(screen.getByTestId('share-target-department-10')).toBeInTheDocument()
    })

    it('조직도 조회가 실패해도 찾은 사람을 보이면서 실패를 함께 알린다(WP-3281)', async () => {
      const { search } = renderPicker(() => page([person(3, '박세찬')]), { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /박세찬/ })
      await search('박')
      await expectLineAndStatus('조직도·내 그룹을 불러오지 못했습니다', '후보 1건, 조직도·내 그룹을 불러오지 못했습니다')
      expect(screen.getByRole('option', { name: /박세찬/ })).toBeInTheDocument()
    })

    it('검색어 없이 열어도 조직도 실패를 알린다(WP-3281)', async () => {
      renderPicker(() => page([person(1, '김하나')]), { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await expectLineAndStatus('조직도·내 그룹을 불러오지 못했습니다', '조직도·내 그룹을 불러오지 못했습니다')
    })

    it('검색어 없이 연 창의 사람 조회 실패는 「검색」이라고 말하지 않는다(WP-3281)', async () => {
      renderPicker(failed, { shared: [devTeam], onSelectDepartment: vi.fn() })
      await expectLineAndStatus('사람을 불러오지 못했습니다', '사람을 불러오지 못했습니다')
    })

    it('실패한 섹션이 보이지 않는 탭에서는 안내를 거둔다(WP-3281)', async () => {
      const { user } = renderPicker(() => page([person(1, '김하나')]), { onSelectDepartment: vi.fn(), groups: failed })
      await screen.findByRole('option', { name: /김하나/ })
      await waitFor(() => expect(failureLine()).toBeInTheDocument())
      await user.click(screen.getByTestId('share-target-tab-people'))
      expect(failureLine()).not.toBeInTheDocument()
      await afterFill()
      expect(status()).toBeEmptyDOMElement()
    })

    it('다음 검색이 성공하면 안내가 사라지고 건수만 알린다(WP-3281)', async () => {
      const { search } = renderPicker((q) => (q === '개발' ? failed() : page([person(1, '김개발')])), {
        shared: [devTeam],
        onSelectDepartment: vi.fn(),
      })
      await screen.findByRole('option', { name: /김개발/ })
      await search('개발')
      await expectLineAndStatus('사람 검색에 실패했습니다', '후보 1건, 사람 검색에 실패했습니다')
      await search('개')
      await waitFor(() => expect(status().textContent).toBe('후보 2건'))
      expect(failureLine()).not.toBeInTheDocument()
    })

    it('다음 쪽만 실패하면 검색 실패로 알리지 않는다(WP-3281)', async () => {
      const io = controlIntersection()
      const { search } = renderPicker((_q, pageNo) => (pageNo === 0 ? firstOfTwoPages() : failed()))
      await screen.findByRole('option', { name: /사람20/ })
      await search('사람')
      await waitFor(() => expect(status().textContent).toBe('후보 20건 이상'))
      await io.setUntil(() => screen.getByRole('button', { name: /다시 시도/ }))
      await afterFill()
      expect(screen.getByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })).toBeInTheDocument()
      expect(failureLine()).not.toBeInTheDocument()
      expect(status().textContent).toBe('후보 20건 이상')
    })

    const announcement = () => screen.getByTestId('share-target-announcement')
    const myGroup: UserGroupNode = { ...devTeam, id: 30, name: '점심모임', ownerId: 1, visibility: 'PERSONAL' }
    const member = { targetType: 'MEMBER', targetId: 7, name: '박구성', title: null }
    /** 펼친 그룹의 구성원 조회 — 조직도 부서는 하위 포함 찾기, 내 그룹은 그룹 상세. */
    const memberHandlers = [
      http.get('/api/v1/user-groups/10/members/search', () =>
        HttpResponse.json([{ ...member, groupId: 10, groupPath: ['개발팀'] }]),
      ),
      http.get('/api/v1/user-groups/30', () => HttpResponse.json({ ...myGroup, members: [member] })),
    ]

    it.each([
      { kind: '부서', node: devTeam, testId: 'share-target-department-10' },
      { kind: '내 그룹', node: myGroup, testId: 'share-target-personal-group-30' },
    ])(
      '연결이 끊긴 채 $kind 펼치면 줄과 공지가 실패를 말하고, 다시 연결되면 구성원을 보인다(WP-3370)',
      async ({ node, testId }) => {
        const personal = node.visibility === 'PERSONAL'
        const { user } = renderPicker(() => page([person(1, '김하나')]), {
          onSelectDepartment: vi.fn(),
          groups: () => HttpResponse.json({ shared: personal ? [] : [node], personal: personal ? [node] : [] }),
        })
        server.use(...memberHandlers)
        await screen.findByRole('option', { name: /김하나/ })
        await screen.findByTestId(testId)
        goOffline()
        await user.click(screen.getByTestId(`share-target-expand-${node.id}`))

        expect(await screen.findByText('구성원을 불러오지 못했습니다')).toBeInTheDocument()
        expect(announcement().textContent).toBe(`${node.name} 펼침 — 구성원을 불러오지 못했습니다`)
        expect(screen.queryByText(/불러오는 중/)).not.toBeInTheDocument()

        goOnline()
        await screen.findByRole('option', { name: /박구성/ })
        expect(announcement().textContent).toBe(`${node.name} 펼침 — 하위 0개, 구성원 1명`)
        expect(screen.queryByText('구성원을 불러오지 못했습니다')).not.toBeInTheDocument()
      },
    )

    it('이미 받은 구성원은 연결이 끊긴 뒤에도 그대로 보인다(WP-3370)', async () => {
      const { user, queryClient } = renderPicker(() => page([person(1, '김하나')]), {
        shared: [devTeam],
        onSelectDepartment: vi.fn(),
      })
      server.use(...memberHandlers)
      await user.click(await screen.findByTestId('share-target-expand-10'))
      await screen.findByRole('option', { name: /박구성/ })
      goOffline()
      // 신선한 동안에는 다시 받지 않으므로 무효화해 재조회를 일으킨다 — 끝나지 않으니 기다리지 않는다.
      act(() => void queryClient.invalidateQueries())
      await waitFor(() =>
        expect(queryClient.getQueryState(userGroupKeys.memberSearch(10, ''))?.fetchStatus).toBe('paused'),
      )
      // 멈춤이 화면까지 그려진 뒤에 본다 — 캐시 상태가 관찰자 알림보다 먼저 바뀐다.
      await afterFill()

      expect(screen.getByRole('option', { name: /박구성/ })).toBeInTheDocument()
      expect(screen.queryByText('구성원을 불러오지 못했습니다')).not.toBeInTheDocument()
      expect(announcement().textContent).toBe('개발팀 펼침 — 하위 0개, 구성원 1명')
    })

    it('연결이 끊긴 채 목록 끝에 닿으면 나머지를 받지 못했다고 알리고, 다시 연결되면 이어 받는다(WP-3370)', async () => {
      const io = controlIntersection()
      renderPicker((_q, pageNo) => (pageNo === 0 ? firstOfTwoPages() : page([person(21, '사람21')], 2)))
      await screen.findByRole('option', { name: /사람20/ })
      goOffline()
      await io.setUntil(() =>
        expect(screen.getByTestId('share-target-people-more').textContent).toBe('연결이 끊겨 더 불러오지 못했습니다'),
      )

      goOnline()
      await screen.findByRole('option', { name: /사람21/ })
    })
  })
})
