// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 날짜 칸·글자 수 제한·포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 설정 › 감사 로그(/settings/audit-logs) 필터 — 화면 컴포넌트 테스트(WP-971, WP-995).
// facet(액션·리소스) 칩 → 요청 파라미터, 검색·날짜 → 파라미터, 범위 밖·거꾸로 된 날짜 안내(WP-899·WP-910),
// 검색형 사용자 필터 → userId(WP-183)는 필터 입력 → 쿼리 파라미터라 브라우저 없이 판정되므로
// e2e/pages/admin/audit-log-filters.spec.ts · audit-log-user-filter.spec.ts 에서 옮겼다.
// E2E 에 남는 것: 라벨 셀 배선(audit-log-action-resource-labels.spec.ts @wiring), 검색칸 200자 자르기(@input),
// 긴 검색어 빈 결과가 표를 넓히지 않음(@layout), 행 키보드 진입(@input), 깊이 스크롤 뒤 재진입 첫 페이지만(@flow).
// 필터·표가 페이지 컴포넌트 안에 있어 AuditLogListPage 를 renderScreen 으로 띄운다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'

import { formatIpAddress } from '@/lib/formatters'
import { renderScreen } from '@/test/renderScreen'

import { createAuditLogs } from '../../../e2e/factories/admin.factory'
import { createMember } from '../../../e2e/factories/auth.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'
import AuditLogListPage from './AuditLogListPage'

/**
 * 감사 로그·구성원 API — 요청 URL 을 모아 파라미터를 단언한다.
 * 구성원은 search 로 거른 결과(최대 20명)를 돌려준다.
 */
function auditApi(members = [
  createMember({ userId: 1, name: '관리자', username: 'admin', email: 'admin@example.com' }),
  createMember({ userId: 2, name: '테스트 사용자', username: 'testuser', email: 'test@example.com' }),
]) {
  const auditUrls: URL[] = []
  const memberUrls: URL[] = []
  const handlers = [
    http.get('/api/v1/admin/audit-logs', ({ request }) => {
      auditUrls.push(new URL(request.url))
      return HttpResponse.json(createPageResponse(createAuditLogs(3)))
    }),
    http.get('/api/v1/members', ({ request }) => {
      const url = new URL(request.url)
      memberUrls.push(url)
      const q = url.searchParams.get('search')?.toLowerCase()
      const hit = q ? members.filter((m) => m.name.toLowerCase().includes(q) || m.username.includes(q)) : members
      return HttpResponse.json(createPageResponse(hit.slice(0, 20), { size: 20, totalElements: hit.length }))
    }),
  ]
  /** 마지막 감사 로그 요청의 파라미터. */
  const lastAudit = () => auditUrls.at(-1)?.searchParams
  return { auditUrls, memberUrls, handlers, lastAudit }
}

/** 화면을 띄우고 첫 목록 요청이 반영될 때까지 기다린다. */
async function renderAudit(members?: Parameters<typeof auditApi>[0]) {
  const api = auditApi(members)
  const view = renderScreen(<AuditLogListPage />, { path: '/settings/audit-logs', handlers: api.handlers })
  await screen.findByTestId('audit-log-total')
  return { ...view, ...api }
}

/** 날짜 칸 값 바꾸기 — type=date 는 키 입력 대신 값을 넣고 change 를 보낸다. */
function setDate(label: '시작 날짜' | '종료 날짜', value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

test('액션 유형 facet 을 고르면 actionType 이 요청에 실리고 칩이 보이며, 칩을 지우면 선택도 풀린다 (#233-A)', async () => {
  const { user, lastAudit } = await renderAudit()
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-actionType'))
  await user.click(await screen.findByTestId('facet-value-actionType-CREATE'))
  await user.keyboard('{Escape}')

  await waitFor(() => expect(lastAudit()?.get('actionType')).toBe('CREATE'))
  expect(screen.getByTestId('filter-chip-actionType')).toBeInTheDocument()

  // 빈 actionType 쿼리는 첫 쿼리와 같은 키라 캐시 적중 → 새 요청이 없을 수 있어, 해제는 facet 선택 상태로 본다.
  await user.click(screen.getByTestId('filter-chip-actionType-remove'))
  await waitFor(() => expect(screen.queryByTestId('filter-chip-actionType')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-actionType'))
  expect(within(await screen.findByTestId('facet-value-actionType-CREATE')).getByRole('checkbox')).not.toBeChecked()
})

test('리소스 facet 을 고르면 resource 가 요청에 실리고 칩이 보인다', async () => {
  const { user, lastAudit } = await renderAudit()
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-resource'))
  await user.click(await screen.findByTestId('facet-value-resource-pipeline'))
  await user.keyboard('{Escape}')

  await waitFor(() => expect(lastAudit()?.get('resource')).toBe('pipeline'))
  expect(screen.getByTestId('filter-chip-resource')).toBeInTheDocument()
})

test('검색어·시작 날짜가 search·startDate 로 실리고, 사용자·결과 필터가 함께 보인다', async () => {
  const { user, lastAudit } = await renderAudit()
  await user.click(screen.getByPlaceholderText('설명으로 검색...'))
  await user.paste('로그인')
  // 디바운스(300ms) 뒤 반영된다.
  await waitFor(() => expect(lastAudit()?.get('search')).toBe('로그인'))

  setDate('시작 날짜', '2026-01-01')
  await waitFor(() => expect(lastAudit()?.has('startDate')).toBe(true))

  expect(screen.getByLabelText('사용자 필터')).toBeInTheDocument()
  expect(screen.getByLabelText(/^결과 필터/)).toBeInTheDocument()
})

test('종료 날짜가 범위 밖 연도여도 화면이 무너지지 않고, 그 날짜는 조건에서 빼고 안내한다 (WP-899)', async () => {
  const { lastAudit } = await renderAudit()
  setDate('종료 날짜', '275760-09-13')

  expect(await screen.findByTestId('audit-log-date-error')).toHaveTextContent('날짜는 1900-01-01 ~ 9999-12-31 사이여야 합니다')
  expect(screen.getByLabelText('종료 날짜')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByTestId('audit-log-total')).toBeInTheDocument()
  expect(lastAudit()?.has('endDate')).toBe(false)

  // 범위 안 날짜로 고치면 안내가 사라지고 조건으로 보낸다.
  setDate('종료 날짜', '2026-01-31')
  await waitFor(() => expect(screen.queryByTestId('audit-log-date-error')).not.toBeInTheDocument())
  await waitFor(() => expect(lastAudit()?.has('endDate')).toBe(true))
})

test('시작 날짜가 종료 날짜보다 늦으면 기간을 바로잡으라고 안내하고, 고치면 사라진다 (WP-910)', async () => {
  await renderAudit()
  setDate('종료 날짜', '2026-01-10')
  setDate('시작 날짜', '2026-01-20')

  expect(await screen.findByTestId('audit-log-date-error')).toHaveTextContent(
    '시작 날짜가 종료 날짜보다 늦습니다 — 기간을 바로잡아 주세요.',
  )
  expect(screen.getByLabelText('시작 날짜')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText('종료 날짜')).toHaveAttribute('aria-describedby', 'audit-log-date-error')

  setDate('시작 날짜', '2026-01-05')
  await waitFor(() => expect(screen.queryByTestId('audit-log-date-error')).not.toBeInTheDocument())
  expect(screen.getByLabelText('시작 날짜')).not.toHaveAttribute('aria-invalid', 'true')
})

test('사용자 필터 — 열기 전엔 구성원을 받지 않고, 검색어로 서버 조회해 고른 사람의 userId 를 싣고, 전체 사용자로 되돌린다 (WP-183)', async () => {
  // 150명 — 예전 Select(100명 상한)라면 150번째는 고를 수 없었다.
  const members = Array.from({ length: 150 }, (_, i) =>
    createMember({ userId: i + 1, name: `구성원${i + 1}`, username: `user${i + 1}` }),
  )
  const { user, memberUrls, lastAudit } = await renderAudit(members)
  expect(memberUrls).toHaveLength(0)

  await user.click(screen.getByRole('combobox', { name: '사용자 필터' }))
  // 접근 가능한 이름이 보이는 안내와 같다(WP-2967).
  await user.click(await screen.findByRole('combobox', { name: '이름·아이디로 검색' }))
  // WP-2067 — 열린 팝오버는 「사용자 선택」 대화상자로 읽힌다.
  expect(screen.getByRole('dialog', { name: '사용자 선택' })).toBeInTheDocument()
  await user.paste('구성원150')
  await waitFor(() => expect(memberUrls.at(-1)?.searchParams.get('search')).toBe('구성원150'))
  expect(memberUrls.at(-1)?.searchParams.get('includeInactive')).toBe('true')
  // 후보 목록은 한국어 이름으로 읽힌다(WP-731).
  expect(screen.getByRole('listbox', { name: '사용자 후보' })).toBeInTheDocument()
  await user.click(await screen.findByTestId('audit-user-option-150'))

  expect(screen.getByRole('combobox', { name: '사용자 필터' })).toHaveTextContent(/구성원150/)
  await waitFor(() => expect(lastAudit()?.get('userId')).toBe('150'))

  // 전체 사용자 → userId 파라미터 제거.
  await user.click(screen.getByRole('combobox', { name: '사용자 필터' }))
  await user.click(await screen.findByRole('option', { name: '전체 사용자' }))
  expect(screen.getByRole('combobox', { name: '사용자 필터' })).toHaveTextContent(/전체 사용자/)
  await waitFor(() => expect(lastAudit()?.has('userId')).toBe(false))
})

test('결과 필터: 성공을 고르면 result=SUCCESS 로 요청하고 트리거에 성공이 보이며, 전체 결과로 되돌리면 result 가 빠진다 (WP-2081)', async () => {
  const { user, lastAudit } = await renderAudit()
  const trigger = screen.getByRole('button', { name: /^결과 필터/ })
  expect(trigger).toHaveTextContent('전체 결과')

  await user.click(trigger)
  await user.click(await screen.findByRole('menuitemradio', { name: '성공' }))
  await waitFor(() => expect(lastAudit()?.get('result')).toBe('SUCCESS'))
  // 단추 글자와 접근 이름 모두 고른 값을 담는다
  expect(trigger).toHaveTextContent('성공')
  expect(trigger).toHaveAccessibleName('결과 필터: 성공')

  // 다시 열면 현재 값(성공)에 선택 표시가 있다.
  await user.click(trigger)
  expect(await screen.findByRole('menuitemradio', { name: '성공' })).toHaveAttribute('aria-checked', 'true')

  await user.click(screen.getByRole('menuitemradio', { name: '전체 결과' }))
  await waitFor(() => expect(lastAudit()?.has('result')).toBe(false))
  expect(trigger).toHaveTextContent('전체 결과')
})

test('결과 필터를 열어도 body 를 잠그지 않는다(비모달, WP-2081)', async () => {
  const { user } = await renderAudit()
  await user.click(screen.getByRole('button', { name: /^결과 필터/ }))
  await screen.findByRole('menuitemradio', { name: '실패' })

  expect(document.body).not.toHaveAttribute('data-scroll-locked')
  expect(document.body.style.pointerEvents).not.toBe('none')
})

test('감사 로그 진입점은 액션 칸의 버튼이고 행에는 tabindex·aria-label 이 없다 (WP-2529)', async () => {
  await renderAudit()
  const buttons = screen.getAllByRole('button', { name: /^생성 — / })
  expect(buttons.length).toBeGreaterThan(0)
  for (const b of buttons) {
    // 낭독기 이름은 보이는 액션 글자로 시작하고 누구의 기록인지·상세를 연다는 것을 덧붙인다
    expect(b).toHaveTextContent(/^생성$/)
    expect(b.getAttribute('aria-label')).toMatch(/^생성 — .+ 상세 보기$/)
    expect(b).toHaveClass('focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-ring')
    const row = b.closest('tr')!
    expect(row).not.toHaveAttribute('tabindex')
    expect(row).not.toHaveAttribute('aria-label')
  }
})

test('액션 버튼을 누르면 상세 대화상자가 하나만 열린다 (WP-2529)', async () => {
  const { user } = await renderAudit()
  await user.click(screen.getAllByRole('button', { name: /^생성 — / })[0])
  expect(await screen.findAllByRole('dialog')).toHaveLength(1)
  expect(screen.getByRole('heading', { name: '감사 로그 상세' })).toBeInTheDocument()
})

test('결과 칸을 눌러도 같은 상세 대화상자가 열린다 (WP-2529)', async () => {
  const { user } = await renderAudit()
  const row = screen.getAllByRole('button', { name: /^생성 — / })[0].closest('tr')!
  await user.click(within(row).getByText('성공'))
  expect(await screen.findAllByRole('dialog')).toHaveLength(1)
})

test('액션 버튼에서 Enter·Space 로 상세 대화상자를 연다 (WP-2529)', async () => {
  const { user } = await renderAudit()
  const button = screen.getAllByRole('button', { name: /^생성 — / })[0]
  button.focus()
  await user.keyboard('{Enter}')
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  button.focus()
  await user.keyboard(' ')
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
})

test('감사 로그 본문 행은 표의 row 이고 칸이 cell 로 드러난다 (WP-2525)', async () => {
  await renderAudit()
  const rows = within(screen.getByRole('table', { name: '감사 로그' })).getAllByRole('row').slice(1)
  expect(rows).toHaveLength(3)
  for (const row of rows) {
    expect(within(row).getAllByRole('cell')).toHaveLength(7)
  }
})

// WP-2613: 검색·필터 결과 건수를 스크린리더에 공지한다(ResultStatus, WP-1943 관례).
/** 응답 totalElements 를 고정하는 감사 로그 화면 — status 로 조회 실패도 흉내 낸다. */
function renderAuditWithTotal(total: () => number, status = 200, hits = { n: 0 }) {
  return renderScreen(<AuditLogListPage />, {
    path: '/settings/audit-logs',
    handlers: [
      http.get('/api/v1/admin/audit-logs', () => {
        hits.n += 1
        return status === 200
          ? HttpResponse.json(createPageResponse(total() === 0 ? [] : createAuditLogs(3), { totalElements: total() }))
          : new HttpResponse(null, { status })
      }),
      http.get('/api/v1/members', () => HttpResponse.json(createPageResponse([]))),
    ],
  })
}

test('감사 로그 — 첫 진입에는 공지하지 않고, 검색 결과가 오면 「총 N건」을 공지한다 (WP-2613)', async () => {
  let total = 7
  const { user } = renderAuditWithTotal(() => total)
  await screen.findByTestId('audit-log-total')
  expect(screen.getByTestId('audit-log-result-status')).toBeEmptyDOMElement()

  total = 2
  await user.click(screen.getByPlaceholderText('설명으로 검색...'))
  await user.paste('로그인')
  await waitFor(() => expect(screen.getByTestId('audit-log-result-status')).toHaveTextContent('총 2건'))
})

test('감사 로그 — 검색 결과가 0건이면 「검색 결과가 없습니다.」를 공지한다 (WP-2613)', async () => {
  let total = 3
  const { user } = renderAuditWithTotal(() => total)
  await screen.findByTestId('audit-log-total')
  total = 0
  await user.click(screen.getByPlaceholderText('설명으로 검색...'))
  await user.paste('없는말')
  await waitFor(() => expect(screen.getByTestId('audit-log-result-status')).toHaveTextContent('검색 결과가 없습니다.'))
})

test('감사 로그 — 검색어 외 필터(결과)만 바꿔도 조건이 달라져 공지한다 (WP-2613)', async () => {
  let total = 5
  const { user } = renderAuditWithTotal(() => total)
  await screen.findByTestId('audit-log-total')
  total = 4
  await user.click(screen.getByLabelText(/^결과 필터/))
  await user.click(await screen.findByRole('menuitemradio', { name: '실패' }))
  await waitFor(() => expect(screen.getByTestId('audit-log-result-status')).toHaveTextContent('총 4건'))
})

test('감사 로그 — 조회가 실패하면 공지하지 않는다 (WP-2613)', async () => {
  const hits = { n: 0 }
  const { user } = renderAuditWithTotal(() => 1, 500, hits)
  await screen.findByText('데이터를 불러오는데 실패했습니다.')
  await user.click(screen.getByPlaceholderText('설명으로 검색...'))
  await user.paste('x')
  // 실패 문구는 첫 요청 때부터 떠 있어 문구만 기다리면 검색 요청 전에 지나간다 — 두 번째 요청이 실제로 나가 실패할 때까지 기다린다.
  await waitFor(() => expect(hits.n).toBeGreaterThanOrEqual(2))
  // ResultStatus 는 한 틱(setTimeout 0) 뒤에 채우므로, 그 틱이 지난 뒤에도 비어 있는지 본다(가드를 지우면 여기서 채워진다).
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.getByTestId('audit-log-result-status')).toBeEmptyDOMElement()
})

test('감사 로그 — 검색어 없이 필터로만 0건이면 검색을 언급하지 않는 안내를 공지한다 (WP-3132)', async () => {
  let total = 3
  const { user } = renderAuditWithTotal(() => total)
  await screen.findByTestId('audit-log-total')
  total = 0
  await user.click(screen.getByLabelText(/^결과 필터/))
  await user.click(await screen.findByRole('menuitemradio', { name: '실패' }))
  await waitFor(() =>
    expect(screen.getByTestId('audit-log-result-status')).toHaveTextContent('조건에 맞는 감사 로그가 없습니다.'),
  )
})

// WP-2656: 필터 그대로 CSV 로 내려받는 단추.
const dl = vi.hoisted(() => ({ downloadBlob: vi.fn() }))
vi.mock('@/lib/download', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/download')>()), ...dl }))
// 행 렌더 횟수를 세려고 formatIpAddress 를 원래 구현 그대로 감싼다(동작은 바뀌지 않는다, WP-2888).
vi.mock('@/lib/formatters', async (orig) => {
  const m = await orig<typeof import('@/lib/formatters')>()
  return { ...m, formatIpAddress: vi.fn(m.formatIpAddress) }
})

/** 총 건수·내보내기 응답을 고정하는 화면. exportHandler 가 export 요청을 처리한다. */
function renderExport(total: number | (() => number), exportHandler?: Parameters<typeof http.get>[1]) {
  const listUrls: URL[] = []
  const exportUrls: URL[] = []
  const view = renderScreen(<AuditLogListPage />, {
    path: '/settings/audit-logs',
    handlers: [
      http.get('/api/v1/admin/audit-logs', ({ request }) => {
        listUrls.push(new URL(request.url))
        // 내보낸 뒤 재조회로 총 건수가 바뀌는 경우를 흉내 내도록 함수도 받는다.
        const n = typeof total === 'function' ? total() : total
        return HttpResponse.json(createPageResponse(n === 0 ? [] : createAuditLogs(3), { totalElements: n }))
      }),
      http.get('/api/v1/members', () => HttpResponse.json(createPageResponse([]))),
      http.get('/api/v1/admin/audit-logs/export', (info) => {
        exportUrls.push(new URL(info.request.url))
        return exportHandler
          ? exportHandler(info)
          : new HttpResponse('a,b\n', {
              headers: {
                'Content-Type': 'text/csv; charset=UTF-8',
                'Content-Disposition': "attachment; filename*=UTF-8''%EA%B0%90%EC%82%AC-%EB%A1%9C%EA%B7%B8-20261210-1900.csv",
              },
            })
      }),
    ],
  })
  return { ...view, listUrls, exportUrls }
}

test('export_usesSameParamsAsList — 걸어 둔 조건 그대로 내보내고 응답 파일명으로 내려받는다', async () => {
  dl.downloadBlob.mockClear()
  const { user, listUrls, exportUrls } = renderExport(3)
  await screen.findByTestId('audit-log-total')
  await user.click(screen.getByPlaceholderText('설명으로 검색...'))
  await user.paste('로그인')
  setDate('시작 날짜', '2026-02-10')
  setDate('종료 날짜', '2026-01-01')
  await user.click(screen.getByLabelText(/^결과 필터/))
  await user.click(await screen.findByRole('menuitemradio', { name: '실패' }))
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-actionType'))
  await user.click(await screen.findByTestId('facet-value-actionType-CREATE'))
  await user.keyboard('{Escape}')
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-resource'))
  await user.click(await screen.findByTestId('facet-value-resource-pipeline'))
  await user.keyboard('{Escape}')
  await waitFor(() => {
    const p = listUrls.at(-1)?.searchParams
    expect(p?.get('search')).toBe('로그인')
    expect(p?.get('result')).toBe('FAILURE')
    expect(p?.get('actionType')).toBe('CREATE')
    expect(p?.get('resource')).toBe('pipeline')
    expect(p?.has('startDate')).toBe(true)
  })

  await user.click(screen.getByTestId('audit-log-export'))
  await waitFor(() => expect(dl.downloadBlob).toHaveBeenCalledTimes(1))
  expect(dl.downloadBlob.mock.calls[0][0]).toBe('감사-로그-20261210-1900.csv')

  const strip = (u: URL) => {
    const p = new URLSearchParams(u.searchParams)
    p.delete('page')
    p.delete('size')
    return Array.from(p.entries()).sort().toString()
  }
  expect(exportUrls).toHaveLength(1)
  expect(strip(exportUrls[0])).toBe(strip(listUrls.at(-1)!))
})

test('export_disabledWhenZero — 0건이면 단추가 꺼진다', async () => {
  renderExport(0)
  await screen.findByTestId('audit-log-total')
  expect(screen.getByTestId('audit-log-export')).toBeDisabled()
})

test('export_disabledOverLimitWithNotice — 5만 건을 넘으면 꺼지고 안내하며, 5만 건까지는 켜진다', async () => {
  const over = renderExport(50001)
  await screen.findByTestId('audit-log-total')
  expect(screen.getByTestId('audit-log-export')).toBeDisabled()
  expect(screen.getByTestId('audit-log-export-limit')).toHaveTextContent('CSV 내보내기는 50,000건까지 — 기간을 좁혀 주세요')
  over.unmount()

  renderExport(50000)
  await screen.findByTestId('audit-log-total')
  expect(screen.getByTestId('audit-log-export')).toBeEnabled()
  expect(screen.queryByTestId('audit-log-export-limit')).not.toBeInTheDocument()
})

test('export_serverErrorShowsToast — 서버가 거절하면 그 문구를, 500 이면 오류 문구를 토스트로 보인다', async () => {
  const limit = renderExport(3, () =>
    HttpResponse.json(
      { message: '내보낼 감사 로그가 50,000건을 넘습니다 — 기간을 좁혀 주세요', errors: { code: 'AUDIT_EXPORT_LIMIT_EXCEEDED' } },
      { status: 400 },
    ),
  )
  await screen.findByTestId('audit-log-total')
  await limit.user.click(screen.getByTestId('audit-log-export'))
  expect(await screen.findByText('내보낼 감사 로그가 50,000건을 넘습니다 — 기간을 좁혀 주세요')).toBeInTheDocument()
  expect(screen.getByTestId('audit-log-export')).toBeEnabled()
  limit.unmount()

  const fail = renderExport(3, () => new HttpResponse(null, { status: 500 }))
  await screen.findByTestId('audit-log-total')
  await fail.user.click(screen.getByTestId('audit-log-export'))
  expect(await screen.findByText(/감사 로그를 내보내지 못했습니다/)).toBeInTheDocument()
})

test('export_doubleClick_sendsOnce — 받는 중 두 번 눌러도 요청은 한 번이고 그동안 단추가 꺼진다', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { exportUrls } = renderExport(3, async () => {
    await gate
    return new HttpResponse('a\n', { headers: { 'Content-Type': 'text/csv' } })
  })
  await screen.findByTestId('audit-log-total')
  const button = screen.getByTestId('audit-log-export')
  act(() => {
    button.click()
    button.click()
  })
  await waitFor(() => expect(screen.getByTestId('audit-log-export')).toBeDisabled())
  await waitFor(() => expect(exportUrls).toHaveLength(1))
  release()
  await waitFor(() => expect(screen.getByTestId('audit-log-export')).toBeEnabled())
  expect(exportUrls).toHaveLength(1)
})

test('export_refetchesListAfterSuccess — 내보내기가 성공하면 목록을 다시 받아 총 건수를 갱신하고, 실패하면 받지 않는다', async () => {
  // 서버가 내보내기 자체를 감사 기록에 남기므로 성공 뒤에는 총 건수가 하나 늘어 있다.
  let calls = 0
  const ok = renderExport(() => (++calls === 1 ? 3 : 4))
  await waitFor(() => expect(screen.getByTestId('audit-log-total')).toHaveTextContent('총 3건'))
  await ok.user.click(screen.getByTestId('audit-log-export'))
  await waitFor(() => expect(screen.getByTestId('audit-log-total')).toHaveTextContent('총 4건'))
  expect(ok.listUrls).toHaveLength(2)
  ok.unmount()

  const fail = renderExport(3, () => new HttpResponse(null, { status: 500 }))
  await screen.findByTestId('audit-log-total')
  await fail.user.click(screen.getByTestId('audit-log-export'))
  expect(await screen.findByText(/감사 로그를 내보내지 못했습니다/)).toBeInTheDocument()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(fail.listUrls).toHaveLength(1)
})

test('감사 로그 검색 초기화를 누르면 검색칸에 포커스한다 (WP-2786)', async () => {
  const api = auditApi()
  api.handlers[0] = http.get('/api/v1/admin/audit-logs', () => HttpResponse.json(createPageResponse([])))
  const { user } = renderScreen(<AuditLogListPage />, { path: '/settings/audit-logs', handlers: api.handlers })
  const box = await screen.findByPlaceholderText('설명으로 검색...')
  await user.click(box)
  await user.paste('없는설명')
  const reset = await screen.findByRole('button', { name: '검색 초기화' })
  reset.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveValue(''))
  expect(document.activeElement).toBe(box)
})

// ── 상세 다이얼로그 열기·닫기 때 행 재렌더 (WP-2888) ──
// 행마다 한 번 불리는 formatIpAddress 호출 수로 행 렌더 횟수를 센다.

/** 다이얼로그 자신의 몇 번 렌더는 허용하고, 적재 행(50개)이 다시 그려지면(50번 넘게 불림) 걸리는 경계. */
const ROW_RENDER_GUARD = 10

/** 감사 로그 50건을 돌려주는 화면을 띄우고 행의 상세 보기 단추가 보일 때까지 기다린다. */
async function renderAuditRows() {
  const logs = createAuditLogs(50)
  const handlers = [http.get('/api/v1/admin/audit-logs', () => HttpResponse.json(createPageResponse(logs)))]
  const view = renderScreen(<AuditLogListPage />, { path: '/settings/audit-logs', handlers })
  await screen.findByTestId('audit-log-total')
  await screen.findAllByRole('button', { name: /상세 보기/ })
  return { ...view, logs }
}

test('상세를 열고 닫아도 적재된 행은 다시 그려지지 않는다(WP-2888)', async () => {
  const { user } = await renderAuditRows()

  // 열기 — 다이얼로그 자신이 IP 를 한 번 그린다
  vi.mocked(formatIpAddress).mockClear()
  await user.click(screen.getAllByRole('button', { name: /상세 보기/ })[0])
  await screen.findByRole('dialog')
  expect(vi.mocked(formatIpAddress).mock.calls.length).toBeLessThan(ROW_RENDER_GUARD)

  // 닫기
  vi.mocked(formatIpAddress).mockClear()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(vi.mocked(formatIpAddress).mock.calls.length).toBeLessThan(ROW_RENDER_GUARD)
})

test('행을 눌러도 상세가 열리고 고른 행의 설명이 보인다', async () => {
  const { user, logs } = await renderAuditRows()
  // 행마다 다른 설명 칸을 눌러 「고른 행」이 열렸는지 가른다(사용자 이름은 행마다 같을 수 있다)
  await user.click(screen.getByRole('cell', { name: logs[1].description ?? '' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(logs[1].description ?? '')).toBeInTheDocument()
})

test('상세 다이얼로그가 떠 있는 동안만 표 감싸개가 pointer-events 를 스스로 정하고, 닫힘이 끝나면 푼다(WP-2888)', async () => {
  const { user } = await renderAuditRows()
  const wrap = screen.getByTestId('audit-log-table-wrap')
  // 닫혀 있을 때는 상속 — 오버레이 없는 모달 메뉴가 열리면 지금처럼 표 누름이 막힌다
  expect(wrap).not.toHaveClass('pointer-events-auto')
  await user.click(screen.getAllByRole('button', { name: /상세 보기/ })[0])
  await screen.findByRole('dialog')
  expect(wrap).toHaveClass('pointer-events-auto')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(wrap).not.toHaveClass('pointer-events-auto'))
})
