// 사람·조직 선택 팝오버(role=dialog) 접근 가능한 이름(WP-2067).
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'

import { createMember } from '../../../e2e/factories/auth.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'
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

  describe('검색 상태 공지(WP-3261)', () => {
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
      { shared = [], onSelectDepartment, groupsReady }: { shared?: UserGroupNode[]; onSelectDepartment?: () => void; groupsReady?: Promise<void> } = {},
    ) {
      const { user } = renderScreen(
        <PeopleAndDepartmentPicker
          open
          onOpenChange={vi.fn()}
          trigger={<button type="button">추가</button>}
          existingUserIds={new Set()}
          onSelectPerson={vi.fn()}
          onSelectDepartment={onSelectDepartment}
        />,
        {
          handlers: [
            http.get('/api/v1/members', ({ request }) => {
              const params = new URL(request.url).searchParams
              return people(params.get('search') ?? '', Number(params.get('page') ?? 0))
            }),
            http.get('/api/v1/user-groups', async () => {
              await groupsReady
              return HttpResponse.json({ shared, personal: [] })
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
      return { user, search }
    }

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

    it('이어 받아 수가 늘어도 다시 알리지 않는다(WP-3261)', async () => {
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
      io.set(() => true)
      await screen.findByRole('option', { name: /사람21/ })
      await afterFill()
      expect(status()).toHaveTextContent(/^후보 20건 이상$/)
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
})
