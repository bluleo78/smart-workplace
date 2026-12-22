// 사람·조직 선택 팝오버(role=dialog) 접근 가능한 이름(WP-2067).
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { createMember } from '../../../e2e/factories/auth.factory'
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
})
