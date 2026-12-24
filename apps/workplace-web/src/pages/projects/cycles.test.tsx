// 사이클 관리·피커·필터 — 페이지 테스트(WP-971).
// 진행바 색 칸·집계 문구, 도구 줄의 새 사이클(머리줄은 프로젝트 탭 레이아웃 몫, WP-1477), 생성(입력 상한)·종료일 역전 차단·수정·삭제 payload,
// 이슈 상세 사이클 피커 PUT(완료 사이클 규칙 WP-659), 목록 사이클 필터 → 요청 cycle=1 은 브라우저 없이 판정되므로
// e2e/pages/projects/cycles.spec.ts 에서 옮겼다. 그 spec 에는 사이클 화면 배선 1건(@wiring)과 실제 오프라인 저장(@platform)이 남는다.
// 화면 테스트(WP-1002) — 사이클 화면(CyclesPage)·이슈 상세의 사이클 피커(CyclePickerPopover)는 그것만, 목록 필터는 필터 바와 목록 검색이
// 한 화면에서 이어져 프로젝트 상세 화면만 renderScreen 으로 띄운다(App·앱 셸 없이).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { CycleCompleteDialog } from '@/components/cycle/CycleCompleteDialog'
import { CyclePickerPopover } from '@/components/cycle/CyclePickerPopover'
import { emptyCycleProgress } from '@/lib/cycleMeta'
import { createGate, expectBusyButton, expectClosingWith, expectReadyButton, keepClosingDialogContent, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { InProjectTabs } from '@/test/kits/projects/projectTabs'
import { openQuickFacet } from '@/test/kits/projects/quickFilter'
import { renderRouteScreen, SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { CycleProgress, CycleResponse, CycleSummary } from '@/types/cycle'

import { createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createMember, createProject } from '../../../e2e/factories/project.factory'
import CyclesPage from './CyclesPage'

const KEY = 'WP'
const CYCLES = `/api/v1/projects/${KEY}/cycles`
const ISSUE = `/api/v1/projects/${KEY}/issues/1`

/** 사이클 팩토리. */
function createCycle(overrides: Partial<CycleResponse> = {}): CycleResponse {
  return {
    id: 1, projectId: 1, name: '스프린트 1', goal: null, startDate: null, endDate: null, status: 'ACTIVE', capacityMinutes: null,
    createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...overrides,
  }
}

/** 사이클 화면 — cycles 는 매 GET 마다 읽는다(쓰기 핸들러가 바꾸면 재조회에 반영). */
async function openCycles(
  cycles: { current: CycleResponse[] },
  // 함수면 그 응답을 그대로 쓴다 — 집계를 늦추거나 실패시키는 테스트용(WP-1578).
  progress: CycleProgress[] | (() => Promise<Response>) = [],
  role: 'OWNER' | 'MEMBER' = 'OWNER',
) {
  const view = renderRouteScreen('/projects/:key/cycles', <InProjectTabs><CyclesPage /></InProjectTabs>, `/projects/${KEY}/cycles`, {
    handlers: [
      http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject())),
      http.get(CYCLES, () => HttpResponse.json(cycles.current)),
      http.get(`${CYCLES}/progress`, () => (typeof progress === 'function' ? progress() : HttpResponse.json(progress))),
      // 새 사이클·수정·삭제는 프로젝트 OWNER 만 보인다(WP-1008) — 로그인 사용자(id 1)를 OWNER 로 둔다.
      // role 로 관리 권한 없는 멤버 화면도 띄운다(WP-1578 — 사이클 완료 버튼 노출).
      http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([createMember({ userId: 1, role })])),
    ],
  })
  await screen.findByTestId('cycles-page', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  if (cycles.current.length) await screen.findByTestId(`cycle-row-${cycles.current[0].id}`)
  else await screen.findByText('아직 사이클이 없습니다.')
  return view
}

describe('사이클 관리', () => {
  test('카드 이름을 누르면 그 사이클의 상세 화면으로 간다 (WP-2504)', async () => {
    const view = await openCycles({ current: [createCycle()] })
    await view.user.click(screen.getByTestId('cycle-name-link-1'))
    await waitFor(() => expect(view.location()).toBe(`/projects/${KEY}/cycles/1`))
  })

  test('진행 중 1건뿐이면 강조색·회색 칸 없이 0/1 완료(0%) — 색과 완료율이 어긋나지 않는다 (#771·WP-921)', async () => {
    await openCycles({ current: [createCycle()] }, [{ cycleId: 1, total: 1, done: 0, byStatus: { IN_PROGRESS: 1 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }])
    const bar = screen.getByTestId('cycle-progress-1')
    expect(bar).toHaveTextContent('0/1 완료 (0%)')
    for (const cls of ['bg-primary', 'bg-destructive', 'bg-success', 'bg-muted-foreground']) {
      expect(bar.querySelectorAll(`[class*="${cls}"]`)).toHaveLength(0)
    }
    expect(bar.querySelectorAll('.bg-muted > *')).toHaveLength(0)
  })

  test('담은 양 / 팀 가용량 막대 — 문구·aria-valuenow 85, 넘치면 「6시간 넘침」과 경고색 (WP-2308)', async () => {
    const prog = (cycleId: number, estimateMinutes: number): CycleProgress => ({ cycleId, total: 3, done: 1, byStatus: { DONE: 1 }, estimateMinutes, spentMinutes: 720, remainingMinutes: 1320 })
    await openCycles({ current: [createCycle({ id: 1, capacityMinutes: 2400 }), createCycle({ id: 2, name: '넘침', capacityMinutes: 2400 })] }, [prog(1, 2040), prog(2, 2760)])
    const ok = await screen.findByTestId('cycle-capacity-1')
    expect(within(ok).getByText('담은 양 34시간 / 팀 가용량 40시간 (85%)')).toBeInTheDocument()
    expect(within(ok).getByText('쓴 12시간 · 남은 22시간')).toBeInTheDocument()
    expect(within(ok).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '85')
    expect(within(ok).queryByText(/넘침/)).not.toBeInTheDocument()
    const over = screen.getByTestId('cycle-capacity-2')
    expect(within(over).getByText('6시간 넘침').className).toContain('text-destructive')
    expect(within(over).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
    expect(within(over).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '담은 양 46시간 / 팀 가용량 40시간 (115%)')
    expect(within(over).getByTestId('cycle-capacity-fill-2').className).toContain('bg-destructive')
    expect(within(over).getByTestId('cycle-capacity-fill-2')).toHaveStyle({ width: '100%' })
  })

  test('가용량도 담은 양도 없으면 막대 줄이 없다 (WP-2308)', async () => {
    await openCycles({ current: [createCycle({ id: 1 })] }, [emptyCycleProgress(1)])
    expect(screen.queryByTestId('cycle-capacity-1')).not.toBeInTheDocument()
  })

  test('취소도 완료로 집계 — DONE 1·CANCELED 1 이면 2/2 완료(100%), 두 칸 모두 완료색 (WP-243)', async () => {
    await openCycles({ current: [createCycle()] }, [{ cycleId: 1, total: 2, done: 2, byStatus: { DONE: 1, CANCELED: 1 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }])
    const bar = screen.getByTestId('cycle-progress-1')
    expect(bar).toHaveTextContent('2/2 완료 (100%)')
    expect(bar.querySelectorAll('[class*="bg-success"]')).toHaveLength(2)
  })

  test('사이클 탭은 자기 머리줄·「프로젝트로 돌아가기」 없이 본문 도구 줄에 「새 사이클」을 둔다 (#667 → WP-1477)', async () => {
    await openCycles({ current: [] })
    // 머리줄(이름·키·탭 줄)은 프로젝트 탭 레이아웃이 하나만 그린다 — 사이클 본문은 자기 머리줄이 없고, 탭으로 오가므로 ← 복귀 단추도 없다.
    expect(screen.getAllByTestId('page-header')).toHaveLength(1)
    expect(within(screen.getByTestId('cycles-page')).queryByTestId('page-header')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '프로젝트로 돌아가기' })).not.toBeInTheDocument()
    expect(within(screen.getByTestId('cycles-page')).getByTestId('cycle-new')).toHaveTextContent('새 사이클')
  })

  // 다이얼로그 안 라벨 6개의 텍스트 순서 — 필수 표식(*)은 이름·시작일·종료일에만 붙는다(WP-3135).
  const CYCLE_LABELS = ['사이클 이름*', '사이클 목표', '시작일*', '종료일*', '팀 가용량(시간)', '상태']

  test('새 사이클 — 모든 입력 칸에 보이는 라벨이 있고 값을 채워도 사라지지 않는다 (WP-3135)', async () => {
    const { user } = await openCycles({ current: [] })
    await user.click(screen.getByTestId('cycle-new'))
    const dialog = await screen.findByTestId('cycle-form-dialog')
    // 각 라벨은 htmlFor 로 실제 입력 칸 id 에 이어진다.
    const labels = Array.from(dialog.querySelectorAll('label'))
    expect(labels.map((l) => l.textContent)).toEqual(CYCLE_LABELS)
    for (const l of labels) {
      expect(l.htmlFor).not.toBe('')
      expect(dialog.querySelector(`[id="${l.htmlFor}"]`)).not.toBeNull()
    }
    // 이름·날짜를 채워 안내문이 사라져도 라벨은 그대로다.
    await user.click(screen.getByTestId('cycle-name-input'))
    await user.paste('사이클A')
    await user.type(screen.getByLabelText('시작일'), '2026-09-01')
    await user.type(screen.getByLabelText('종료일'), '2026-09-14')
    expect(screen.queryByTestId('cycle-name-required')).not.toBeInTheDocument()
    expect(screen.queryByTestId('cycle-date-required')).not.toBeInTheDocument()
    expect(Array.from(dialog.querySelectorAll('label')).map((l) => l.textContent)).toEqual(CYCLE_LABELS)
    // 라벨을 누르면 그 칸으로 포커스가 간다(htmlFor↔id 연결).
    screen.getByTestId('cycle-capacity-input').focus()
    await user.click(within(dialog).getByText('사이클 이름', { selector: 'label' }))
    expect(screen.getByTestId('cycle-name-input')).toHaveFocus()
    // 상태 라벨은 Select 트리거(button)에 이어져 접근 이름이 '상태' 로 남고, 라벨을 누르면 그 트리거가 눌린다(목록이 열린다).
    const statusTrigger = within(dialog).getByRole('combobox', { name: '상태' })
    expect(statusTrigger).toBe(screen.getByTestId('cycle-status-select'))
    await user.click(within(dialog).getByText('상태', { selector: 'label' }))
    expect(statusTrigger).toHaveAttribute('aria-expanded', 'true')
  })

  test('수정 — 수정 다이얼로그에도 같은 라벨 6개가 보인다 (WP-3135)', async () => {
    const { user } = await openCycles({ current: [createCycle({ startDate: '2026-09-01', endDate: '2026-09-14' })] })
    await user.click(within(screen.getByTestId('cycle-row-1')).getByRole('button', { name: '스프린트 1 수정' }))
    const dialog = await screen.findByTestId('cycle-form-dialog')
    expect(Array.from(dialog.querySelectorAll('label')).map((l) => l.textContent)).toEqual(CYCLE_LABELS)
    await user.click(within(dialog).getByText('사이클 이름', { selector: 'label' }))
    expect(screen.getByTestId('cycle-name-input')).toHaveFocus()
  })

  test('새 사이클 — 이름·목표는 서버 상한(60·2000자)에서 더 들어가지 않고, 저장하면 POST 한다 (WP-687)', async () => {
    const cycles = { current: [] as CycleResponse[] }
    const posts: unknown[] = []
    const { user } = await openCycles(cycles)
    server.use(
      http.post(CYCLES, async ({ request }) => {
        const body = (await request.json()) as { name: string }
        posts.push(body)
        const created = createCycle({ id: 1, name: body.name, status: 'PLANNED' })
        cycles.current = [created]
        return HttpResponse.json(created, { status: 201 })
      }),
    )
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    const name = screen.getByTestId('cycle-name-input')
    const goal = screen.getByLabelText('사이클 목표')
    await user.click(name)
    await user.paste('가'.repeat(61))
    expect(name).toHaveValue('가'.repeat(60))
    await user.click(goal)
    await user.paste('나'.repeat(2001))
    expect(goal).toHaveValue('나'.repeat(2000))
    await user.clear(goal)

    await user.clear(name)
    await user.paste('스프린트 A')
    // WP-1316: 기간은 필수 — 비어 있는 동안은 안내를 보이고 저장이 잠긴다.
    expect(screen.getByTestId('cycle-date-required')).toHaveTextContent('시작일과 종료일을 모두 입력해 주세요')
    expect(screen.getByTestId('cycle-submit')).toBeDisabled()
    await user.type(screen.getByLabelText('시작일'), '2026-09-01')
    expect(screen.getByTestId('cycle-submit')).toBeDisabled()
    await user.type(screen.getByLabelText('종료일'), '2026-09-14')
    expect(screen.queryByTestId('cycle-date-required')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('cycle-submit'))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ name: '스프린트 A', startDate: '2026-09-01', endDate: '2026-09-14' })
    expect(await screen.findByTestId('cycle-row-1')).toHaveTextContent('스프린트 A')
  })

  test('새 사이클 — 이름이 비면 필수 안내가 이름 칸과 저장 단추에 이어지고, 채우면 사라진다 (WP-2598)', async () => {
    const { user } = await openCycles({ current: [] as CycleResponse[] })
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    const name = screen.getByLabelText('사이클 이름')
    expect(name).toBeRequired()
    expect(name).toHaveAttribute('placeholder', '이름 (필수)')
    const hint = screen.getByTestId('cycle-name-required')
    expect(hint).toHaveTextContent('이름을 입력해 주세요')
    expect(hint.id).not.toBe('')
    expect(name.getAttribute('aria-describedby')).toContain(hint.id)
    expect(name).not.toHaveAttribute('aria-invalid')

    await user.type(screen.getByLabelText('시작일'), '2026-12-01')
    await user.type(screen.getByLabelText('종료일'), '2026-12-14')
    expect(screen.getByTestId('cycle-submit')).toHaveAttribute('aria-describedby', hint.id)

    await user.click(name)
    await user.paste('   ')
    expect(screen.getByTestId('cycle-name-required')).toBeInTheDocument()
    expect(screen.getByTestId('cycle-submit')).toBeDisabled()

    await user.clear(name)
    await user.paste('스프린트')
    expect(screen.queryByTestId('cycle-name-required')).not.toBeInTheDocument()
    expect(name).not.toHaveAttribute('aria-describedby')
    expect(screen.getByTestId('cycle-submit')).not.toHaveAttribute('aria-describedby')
    expect(screen.getByTestId('cycle-submit')).toBeEnabled()
  })

  test('팀 가용량(시간) — 새 사이클에 「40」을 적으면 POST 본문에 capacityMinutes 2400 이 실린다 (WP-2308)', async () => {
    const cycles = { current: [] as CycleResponse[] }
    const posts: Array<Record<string, unknown>> = []
    const { user } = await openCycles(cycles)
    server.use(
      http.post(CYCLES, async ({ request }) => {
        posts.push((await request.json()) as Record<string, unknown>)
        const created = createCycle({ id: 1, name: 'A', status: 'PLANNED' })
        cycles.current = [created]
        return HttpResponse.json(created, { status: 201 })
      }),
    )
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    await user.click(screen.getByTestId('cycle-name-input'))
    await user.paste('A')
    await user.type(screen.getByLabelText('시작일'), '2026-09-01')
    await user.type(screen.getByLabelText('종료일'), '2026-09-14')
    await user.click(screen.getByLabelText('팀 가용량(시간)'))
    await user.paste('40')
    await user.click(screen.getByTestId('cycle-submit'))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ capacityMinutes: 2400 })
  })

  test('팀 가용량 — 수정 창에 「40」으로 열리고, 지우고 저장하면 PATCH 본문에 capacityMinutes null + clearCapacity true (WP-2308)', async () => {
    const cycles = { current: [createCycle({ startDate: '2026-09-01', endDate: '2026-09-14', capacityMinutes: 2400 })] }
    const patches: Array<Record<string, unknown>> = []
    const { user } = await openCycles(cycles)
    server.use(
      http.patch(`${CYCLES}/1`, async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(cycles.current[0])
      }),
    )
    await user.click(within(screen.getByTestId('cycle-row-1')).getByRole('button', { name: '스프린트 1 수정' }))
    const cap = await screen.findByLabelText('팀 가용량(시간)')
    expect(cap).toHaveValue('40')
    await user.clear(cap)
    await user.click(screen.getByTestId('cycle-submit'))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toHaveProperty('capacityMinutes', null)
    expect(patches[0]).toHaveProperty('clearCapacity', true)
  })

  test('팀 가용량 — 「0」을 적으면 칸 아래 오류가 보이고 저장이 막혀 요청이 없다 (WP-2308)', async () => {
    let posts = 0
    const { user } = await openCycles({ current: [] })
    server.use(http.post(CYCLES, () => { posts++; return HttpResponse.json({}, { status: 201 }) }))
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    await user.click(screen.getByTestId('cycle-name-input'))
    await user.paste('A')
    await user.type(screen.getByLabelText('시작일'), '2026-09-01')
    await user.type(screen.getByLabelText('종료일'), '2026-09-14')
    await user.click(screen.getByLabelText('팀 가용량(시간)'))
    await user.paste('0')
    expect(screen.getByTestId('cycle-capacity-error')).toHaveTextContent('0보다 큰 시간')
    expect(screen.getByTestId('cycle-submit')).toBeDisabled()
    await new Promise((r) => setTimeout(r, 100))
    expect(posts).toBe(0)
  })

  test('종료일이 시작일보다 빠르면 인라인 오류를 보이고 저장 버튼이 잠겨 POST 하지 않는다 (#804)', async () => {
    let posts = 0
    const { user } = await openCycles({ current: [] })
    server.use(
      http.post(CYCLES, () => {
        posts++
        return HttpResponse.json({}, { status: 201 })
      }),
    )
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    // 상태 셀렉트도 영문 enum 대신 한국어 라벨로 그려진다(매핑 전체는 cycleMeta.test 단위 테스트).
    expect(screen.getByTestId('cycle-status-select')).toHaveTextContent('예정')
    await user.click(screen.getByTestId('cycle-name-input'))
    await user.paste('종료일역전테스트')
    await user.type(screen.getByLabelText('시작일'), '2026-09-10')
    await user.type(screen.getByLabelText('종료일'), '2026-09-01')
    // 리전은 늘 있으니 글자가 뜰 때까지 기다린다(빈 리전에 바로 잡히지 않게 — WP-1934).
    const rangeError = await screen.findByText('종료일은 시작일 이후여야 합니다')
    expect(rangeError).toHaveAttribute('data-testid', 'cycle-date-range-error')
    // WP-1901 리뷰 반려 — 입력 중에 뜨는 날짜 안내는 polite(status) 이고 두 칸이 함께 가리킨다.
    expect(rangeError).toHaveAttribute('role', 'status')
    expect(within(screen.getByTestId('cycle-form-dialog')).queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('시작일')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('종료일').getAttribute('aria-describedby')).toBe(rangeError.id)
    const submit = screen.getByTestId('cycle-submit')
    expect(submit).toBeDisabled()
    // 잠긴 버튼을 눌러도, 단추를 거치지 않는 폼 제출(Enter 저장 WP-1616)로도 요청은 없다.
    await user.click(submit)
    fireEvent.submit(submit.closest('form')!)
    await new Promise((r) => setTimeout(r, 100))
    expect(posts).toBe(0)
  })

  /** 새 사이클 창에 이름·기간을 채운다(WP-1554 테스트 공용). */
  async function fillNewCycle(user: Awaited<ReturnType<typeof openCycles>>['user'], name: string) {
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    await user.click(screen.getByTestId('cycle-name-input'))
    await user.paste(name)
    await user.type(screen.getByLabelText('시작일'), '2026-09-01')
    await user.type(screen.getByLabelText('종료일'), '2026-09-14')
  }

  test('저장을 빠르게 두 번 눌러도 POST 는 한 번, 저장 중에는 버튼이 잠긴다 (WP-1554)', async () => {
    let posts = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const { user } = await openCycles({ current: [] })
    server.use(
      http.post(CYCLES, async () => {
        posts++
        await gate
        return HttpResponse.json(createCycle({ name: '스프린트' }), { status: 201 })
      }),
    )
    await fillNewCycle(user, '스프린트')
    // 같은 틱에 두 번 클릭 — 다시 그리기 전이라 disabled 가 아닌 ref 가드가 막아야 한다(fireEvent·dblClick 은 사이에 다시 그린다).
    const submit = screen.getByTestId('cycle-submit')
    act(() => {
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    // 응답이 오기 전에는 저장 버튼이 잠겨 있다.
    await waitFor(() => expect(screen.getByTestId('cycle-submit')).toBeDisabled())
    // 저장 중에는 취소도 잠기고 Esc 로도 창이 닫히지 않는다.
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByTestId('cycle-form-dialog')).toBeInTheDocument()
    release()
    // 성공 뒤 창이 닫힌 다음에 요청 수를 센다 — 고정 대기 없이 보이는 결과를 기다린다.
    await waitFor(() => expect(screen.queryByTestId('cycle-form-dialog')).not.toBeInTheDocument())
    expect(posts).toBe(1)
    expect(screen.getAllByText('사이클을 생성했습니다')).toHaveLength(1)
  })

  test('저장이 실패하면 버튼이 다시 풀려 고쳐서 저장할 수 있다 (WP-1554)', async () => {
    let posts = 0
    const { user } = await openCycles({ current: [] })
    server.use(
      http.post(CYCLES, () => {
        posts++
        if (posts === 1) {
          return HttpResponse.json({ status: 409, message: '이미 존재하는 사이클 이름입니다: 스프린트' }, { status: 409 })
        }
        return HttpResponse.json(createCycle({ name: '스프린트 2' }), { status: 201 })
      }),
    )
    await fillNewCycle(user, '스프린트')
    await user.click(screen.getByTestId('cycle-submit'))
    expect(await screen.findByText('이미 존재하는 사이클 이름입니다: 스프린트')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('cycle-submit')).not.toBeDisabled())
    await user.click(screen.getByTestId('cycle-submit'))
    await waitFor(() => expect(posts).toBe(2))
  })

  test('이름·기간이 채워졌으면 이름 칸 Enter 로 POST 한 번, 창을 닫는다 (WP-1616)', async () => {
    const posts: unknown[] = []
    const { user } = await openCycles({ current: [] })
    server.use(
      http.post(CYCLES, async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json(createCycle({ name: '스프린트 E' }), { status: 201 })
      }),
    )
    await fillNewCycle(user, '스프린트 E')
    await user.click(screen.getByTestId('cycle-name-input'))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('cycle-form-dialog')).not.toBeInTheDocument())
    expect(posts).toEqual([{ name: '스프린트 E', goal: null, startDate: '2026-09-01', endDate: '2026-09-14', status: 'PLANNED', capacityMinutes: null }])
  })

  test('기간이 비면 폼 제출(Enter 저장)에도 POST 하지 않는다 (WP-1616)', async () => {
    let posts = 0
    const { user } = await openCycles({ current: [] })
    server.use(
      http.post(CYCLES, () => {
        posts++
        return HttpResponse.json({}, { status: 201 })
      }),
    )
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    const name = screen.getByTestId('cycle-name-input')
    await user.click(name)
    await user.paste('스프린트 E')
    // 기간이 빈 채 — 잠긴 단추를 거치지 않는 직접 제출도 submit() 가드가 막는다(기간 역전은 위 #804 테스트).
    fireEvent.submit(name.closest('form')!)
    await new Promise((r) => setTimeout(r, 100))
    expect(posts).toBe(0)
    expect(screen.getByTestId('cycle-form-dialog')).toBeInTheDocument()
  })

  test('수정 — 이름이 채워져 열리고, 고치면 PATCH { name } 뒤 성공 토스트', async () => {
    const cycles = { current: [createCycle({ startDate: '2026-09-01', endDate: '2026-09-14' })] }
    const patches: unknown[] = []
    const { user } = await openCycles(cycles)
    server.use(
      http.patch(`${CYCLES}/1`, async ({ request }) => {
        const body = (await request.json()) as { name: string }
        patches.push(body)
        cycles.current = [{ ...cycles.current[0], name: body.name }]
        return HttpResponse.json(cycles.current[0])
      }),
    )
    // WP-923: 행마다 반복되는 아이콘 버튼은 이름에 사이클 이름을 넣어 구분한다.
    await user.click(within(screen.getByTestId('cycle-row-1')).getByRole('button', { name: '스프린트 1 수정' }))
    const name = await screen.findByTestId('cycle-name-input')
    expect(name).toHaveValue('스프린트 1')
    await user.clear(name)
    await user.paste('스프린트 1 (수정됨)')
    await user.click(screen.getByTestId('cycle-submit'))
    await waitFor(() =>
      expect(patches.at(-1)).toMatchObject({ name: '스프린트 1 (수정됨)', startDate: '2026-09-01', endDate: '2026-09-14' }),
    )
    expect(await screen.findByText('사이클을 수정했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('cycle-row-1')).toHaveTextContent('스프린트 1 (수정됨)'))
  })

  test('수정도 저장을 두 번 눌러도 PATCH 는 한 번, 실패하면 풀려 다시 저장된다 (WP-1554)', async () => {
    const cycles = { current: [createCycle({ startDate: '2026-09-01', endDate: '2026-09-14' })] }
    let patches = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const { user } = await openCycles(cycles)
    server.use(
      http.patch(`${CYCLES}/1`, async () => {
        patches++
        if (patches === 1) {
          await gate
          return HttpResponse.json({ status: 409, message: '이미 존재하는 사이클 이름입니다: 새 이름' }, { status: 409 })
        }
        return HttpResponse.json({ ...cycles.current[0], name: '새 이름' })
      }),
    )
    await user.click(within(screen.getByTestId('cycle-row-1')).getByRole('button', { name: '스프린트 1 수정' }))
    const name = await screen.findByTestId('cycle-name-input')
    await user.clear(name)
    await user.paste('새 이름')
    await user.dblClick(screen.getByTestId('cycle-submit'))
    await waitFor(() => expect(screen.getByTestId('cycle-submit')).toBeDisabled())
    release()
    expect(await screen.findByText('이미 존재하는 사이클 이름입니다: 새 이름')).toBeInTheDocument()
    expect(patches).toBe(1)
    await waitFor(() => expect(screen.getByTestId('cycle-submit')).not.toBeDisabled())
    await user.click(screen.getByTestId('cycle-submit'))
    await waitFor(() => expect(patches).toBe(2))
  })

  test('날짜 없이 만들어진 예전 사이클은 수정할 때 기간을 채워야 저장된다 (WP-1316)', async () => {
    const cycles = { current: [createCycle()] }
    const patches: unknown[] = []
    const { user } = await openCycles(cycles)
    server.use(
      http.patch(`${CYCLES}/1`, async ({ request }) => {
        patches.push(await request.json())
        return HttpResponse.json(cycles.current[0])
      }),
    )
    await user.click(within(screen.getByTestId('cycle-row-1')).getByRole('button', { name: '스프린트 1 수정' }))
    await screen.findByTestId('cycle-name-input')
    expect(screen.getByTestId('cycle-date-required')).toBeInTheDocument()
    const submit = screen.getByTestId('cycle-submit')
    expect(submit).toBeDisabled()
    await user.click(submit)
    await user.type(screen.getByLabelText('시작일'), '2026-10-01')
    await user.type(screen.getByLabelText('종료일'), '2026-10-14')
    await user.click(submit)
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toMatchObject({ startDate: '2026-10-01', endDate: '2026-10-14' })
  })

  test('기간 안내가 시작일·종료일 칸과 저장 단추에 이어진다 — 수정 창은 이름이 있어 날짜 안내만 가리킨다 (WP-2598)', async () => {
    // 새 사이클 창 — 이름·날짜 안내가 둘 다 보인다.
    const { user } = await openCycles({ current: [createCycle()] })
    await user.click(screen.getByTestId('cycle-new'))
    await screen.findByTestId('cycle-form-dialog')
    const nameHint = screen.getByTestId('cycle-name-required')
    const dateHint = screen.getByTestId('cycle-date-required')
    expect(dateHint.id).not.toBe('')
    // 브라우저 기본 검증 말풍선 대신 칸 아래 안내만 쓴다 — 빈 이름에 Enter 를 눌러도 영어 말풍선이 뜨지 않게.
    expect(screen.getByTestId('cycle-form-dialog').querySelector('form')).toHaveAttribute('novalidate')
    expect(screen.getByLabelText('시작일').getAttribute('aria-describedby')).toContain(dateHint.id)
    expect(screen.getByLabelText('종료일').getAttribute('aria-describedby')).toContain(dateHint.id)
    const newSubmit = screen.getByTestId('cycle-submit')
    expect(newSubmit.getAttribute('aria-describedby')).toContain(nameHint.id)
    expect(newSubmit.getAttribute('aria-describedby')).toContain(dateHint.id)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('cycle-form-dialog')).not.toBeInTheDocument())

    // 날짜 없는 기존 사이클 수정 창 — 이름 안내 없음, 날짜 안내만.
    await user.click(within(screen.getByTestId('cycle-row-1')).getByRole('button', { name: '스프린트 1 수정' }))
    await screen.findByTestId('cycle-name-input')
    expect(screen.queryByTestId('cycle-name-required')).not.toBeInTheDocument()
    const editDateHint = screen.getByTestId('cycle-date-required')
    const submit = screen.getByTestId('cycle-submit')
    expect(submit).toHaveAttribute('aria-describedby', editDateHint.id)

    // 종료일 < 시작일 — 날짜 뒤집힘 안내가 저장 단추와 날짜 칸에 이어진다.
    await user.type(screen.getByLabelText('시작일'), '2026-10-14')
    await user.type(screen.getByLabelText('종료일'), '2026-10-01')
    const rangeError = screen.getByTestId('cycle-date-range-error')
    expect(screen.queryByTestId('cycle-date-required')).not.toBeInTheDocument()
    expect(submit).toHaveAttribute('aria-describedby', rangeError.id)
    expect(screen.getByLabelText('종료일')).toHaveAttribute('aria-describedby', rangeError.id)
    expect(screen.getByLabelText('종료일')).toHaveAttribute('aria-invalid', 'true')

    // 가용량 0 — 날짜를 바로잡으면 사유는 가용량 오류 하나만 남는다(이어 붙지 않게 종료일을 비우고 입력).
    await user.clear(screen.getByLabelText('종료일'))
    await user.type(screen.getByLabelText('종료일'), '2026-10-20')
    await user.type(screen.getByTestId('cycle-capacity-input'), '0')
    const capError = await screen.findByTestId('cycle-capacity-error')
    expect(submit).toHaveAttribute('aria-describedby', capError.id)
  })

  test('삭제 — 확인창에 빠질 이슈 수를 알리고(WP-488), 확인하면 DELETE 뒤 행이 사라진다', async () => {
    const cycles = { current: [createCycle()] }
    const deletes: string[] = []
    const { user } = await openCycles(cycles, [{ cycleId: 1, total: 4, done: 1, byStatus: { TODO: 3, DONE: 1 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }])
    server.use(
      http.delete(`${CYCLES}/1`, () => {
        deletes.push('DELETE')
        cycles.current = []
        return new HttpResponse(null, { status: 204 })
      }),
    )
    const del = screen.getByTestId('cycle-delete-1')
    expect(del).toHaveAccessibleName('스프린트 1 삭제')
    await user.click(del)
    expect(await screen.findByTestId('delete-impact')).toHaveTextContent(
      /^이 사이클의 이슈 4개가 사이클에서 빠집니다\(이슈는 지워지지 않습니다\)\.$/,
    )
    expect(deletes).toEqual([])
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(deletes).toEqual(['DELETE']))
    expect(await screen.findByText('사이클을 삭제했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('cycle-row-1')).not.toBeInTheDocument())
  })

  // 확인 창이 닫히는 동안(WP-3487) — 창은 애니메이션 동안 남아 눌린다.
  const CLOSING_TEXTS = ['"스프린트 1"', '이슈 4개']

  /** 삭제 확인 창을 연다. DELETE 뒤의 진행률은 빈 배열이고 목록은 그대로다(행이 남는다). */
  async function openDeleteDialog() {
    const deletes: string[] = []
    const { user } = await openCycles({ current: [createCycle()] }, async () =>
      HttpResponse.json(deletes.length ? [] : [{ cycleId: 1, total: 4, done: 1, byStatus: { TODO: 3, DONE: 1 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }]),
    )
    server.use(
      http.delete(`${CYCLES}/1`, () => {
        deletes.push('DELETE')
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await waitFor(() => expect(screen.getByTestId('cycle-progress-1')).toHaveTextContent('1/4 완료'))
    await user.click(screen.getByTestId('cycle-delete-1'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByTestId('delete-impact')).toHaveTextContent('이슈 4개')
    keepClosingDialogContent()
    return { deletes, dialog }
  }

  test('삭제 확인을 취소하면 닫히는 동안 이름·안내가 그대로이고, 다시 누른 「삭제」는 지우지 않는다 (WP-3487)', async () => {
    const { deletes, dialog } = await openDeleteDialog()
    fireEvent.click(within(dialog).getByText('취소'))
    expectClosingWith(dialog, CLOSING_TEXTS)
    fireEvent.click(within(dialog).getByText('삭제'))
    await settle()
    expect(deletes).toEqual([])
  })

  test('삭제를 확인하면 진행률이 갱신돼도 글이 그대로이고, 다시 눌러도 DELETE 는 한 번이다 (WP-3487)', async () => {
    const { deletes, dialog } = await openDeleteDialog()
    fireEvent.click(within(dialog).getByText('삭제'))
    expectClosingWith(dialog, CLOSING_TEXTS)
    // 진행률 재조회가 화면에 반영된 뒤에도 안내가 남는다.
    await waitFor(() => expect(screen.getByTestId('cycle-progress-1')).not.toHaveTextContent('1/4 완료'))
    expectClosingWith(dialog, CLOSING_TEXTS)
    fireEvent.click(within(dialog).getByText('삭제'))
    await settle()
    expect(deletes).toEqual(['DELETE'])
  })
})

// 사이클 완료 창(WP-1578, 시안 B안) — 진입 버튼 노출(권한·상태), 보낼 곳별 요청 본문, 서버 오류의 창 안 표시.
describe('사이클 완료 (WP-1578)', () => {
  const GW7 = createCycle({ id: 7, name: 'GW-7', startDate: '2026-11-03', endDate: '2026-11-16', status: 'ACTIVE' })
  const GW6 = createCycle({ id: 6, name: 'GW-6', startDate: '2026-10-20', endDate: '2026-11-02', status: 'COMPLETED' })
  const GW9 = createCycle({ id: 9, name: 'GW-9', startDate: '2026-12-01', endDate: '2026-12-14', status: 'PLANNED' })
  const GW10 = createCycle({ id: 10, name: 'GW-10', startDate: '2026-12-15', endDate: '2026-12-28', status: 'PLANNED' })
  /** GW-7 진행 — 24개 중 18개 완료(미완료 6). */
  const P7: CycleProgress = { cycleId: 7, total: 24, done: 18, byStatus: { DONE: 18, TODO: 6 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }
  const P9: CycleProgress = { cycleId: 9, total: 3, done: 0, byStatus: { TODO: 3 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }

  /** 완료 요청 본문을 모으는 핸들러 — reply 가 있으면 그 응답(오류)을 돌려준다. */
  function captureComplete(reply?: () => Response) {
    const bodies: unknown[] = []
    server.use(
      http.post(`${CYCLES}/:id/complete`, async ({ request, params }) => {
        bodies.push({ id: Number(params.id), ...((await request.json()) as object) })
        if (reply) return reply()
        return HttpResponse.json({ completedCycle: { ...GW7, status: 'COMPLETED' }, targetCycle: null })
      }),
    )
    return bodies
  }

  /** GW-7 행의 「사이클 완료」로 창을 연다. */
  async function openComplete(user: Awaited<ReturnType<typeof openCycles>>['user']) {
    await user.click(within(await screen.findByTestId('cycle-row-7')).getByRole('button', { name: 'GW-7 사이클 완료' }))
    return screen.findByTestId('cycle-complete-dialog')
  }

  /** 창을 열고 「수정」으로 이름 칸을 펼친 뒤 완료할 수 있을 때까지 기다린다(WP-3427). */
  async function openNameField(reply?: () => Response) {
    const { user } = await openCycles({ current: [GW7] }, [P7])
    const bodies = captureComplete(reply)
    const dialog = await openComplete(user)
    await user.click(within(dialog).getByRole('button', { name: '수정' }))
    await waitFor(() => expect(within(dialog).getByTestId('cycle-complete-submit')).toBeEnabled())
    return { dialog, bodies, name: within(dialog).getByLabelText('새 사이클 이름') }
  }
  const NEW_PAYLOAD = { id: 7, destination: 'NEW', newCycleName: 'GW-8 마무리', newCycleStartDate: '2026-11-17', newCycleEndDate: '2026-11-30' }
  test('새 사이클 이름 칸 Enter → 고친 이름으로 한 번 완료한다 (WP-3427)', async () => {
    const { bodies, name } = await openNameField()
    fireEvent.change(name, { target: { value: 'GW-8 마무리' } })
    pressEnter(name)
    await waitFor(() => expect(screen.queryByTestId('cycle-complete-dialog')).not.toBeInTheDocument())
    expect(bodies).toEqual([NEW_PAYLOAD])
  })

  test('이름 칸에서 같은 틱 Enter 두 번 → 한 번만 보낸다 (WP-3427)', async () => {
    const { bodies, name } = await openNameField()
    pressEnterTwiceSameTick(name)
    await settle()
    expect(bodies).toHaveLength(1)
  })

  test('빈 이름·한글 확정 Enter·날짜 칸 Enter 는 완료하지 않는다 (WP-3427)', async () => {
    const { dialog, bodies, name } = await openNameField()
    fireEvent.compositionStart(name)
    fireEvent.keyDown(name, { key: 'Enter', isComposing: true, keyCode: 229 })
    pressEnter(within(dialog).getByLabelText('새 사이클 시작일'))
    pressEnter(within(dialog).getByLabelText('새 사이클 종료일'))
    fireEvent.change(name, { target: { value: '  ' } })
    pressEnter(name)
    await settle()
    expect(bodies).toEqual([])
  })

  test('409 뒤 이름을 고쳐 Enter → 다시 보낸다 (WP-3427)', async () => {
    let calls = 0
    const { dialog, bodies, name } = await openNameField(() => {
      calls += 1
      return calls === 1
        ? HttpResponse.json({ status: 409, message: '이미 존재하는 사이클 이름입니다: GW-8' }, { status: 409 })
        : HttpResponse.json({ completedCycle: { ...GW7, status: 'COMPLETED' }, targetCycle: null })
    })
    pressEnter(name)
    expect(await within(dialog).findByTestId('cycle-complete-name-error')).toHaveTextContent('이미 존재하는 사이클 이름입니다')
    await waitFor(() => expectReadyButton(within(dialog).getByTestId('cycle-complete-submit')))
    fireEvent.change(name, { target: { value: 'GW-8 마무리' } })
    pressEnter(name)
    await waitFor(() => expect(bodies).toEqual([{ ...NEW_PAYLOAD, newCycleName: 'GW-8' }, NEW_PAYLOAD]))
  })

  test('완료하는 동안 이름·기간을 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다 (WP-3427)', async () => {
    const gate = createGate()
    const { dialog, name } = await openNameField(
      () => gate.opened.then(() => HttpResponse.json({ status: 500, message: '완료 실패' }, { status: 500 })) as unknown as Response,
    )
    const submit = within(dialog).getByTestId('cycle-complete-submit')
    submit.focus()
    fireEvent.click(submit)
    expectBusyButton(submit)
    for (const field of [name, within(dialog).getByLabelText('새 사이클 시작일'), within(dialog).getByLabelText('새 사이클 종료일')]) {
      expect(field).toHaveAttribute('readonly')
    }
    expect(within(dialog).getByTestId('cycle-complete-destination')).toHaveAttribute('aria-disabled', 'true')
    gate.release()
    expect(await within(dialog).findByText('완료 실패')).toBeInTheDocument()
    await waitFor(() => expectReadyButton(submit))
    expect(submit).toHaveFocus()
    expect(name).not.toHaveAttribute('readonly')
  })

  test('Esc 로 닫히는 애니메이션 중 남은 이름 칸 Enter → 완료하지 않는다 (WP-3427)', async () => {
    keepClosingDialogContent()
    const { dialog, bodies, name } = await openNameField()
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(dialog).toHaveAttribute('data-state', 'closed')
    pressEnter(name)
    await settle()
    expect(bodies).toEqual([])
  })

  test('진행 중 사이클에만 관리자에게 「사이클 완료」 버튼이 보인다', async () => {
    await openCycles({ current: [GW7, GW9, GW6] }, [P7])
    // 멤버 목록(OWNER)이 온 뒤에야 관리 버튼이 그려진다.
    // 행마다 같은 글자라 접근성 이름에 사이클 이름을 넣는다(수정·삭제와 같은 모양, WP-923).
    await within(screen.getByTestId('cycle-row-7')).findByRole('button', { name: 'GW-7 사이클 완료' })
    expect(screen.getAllByRole('button', { name: /사이클 완료$/ })).toHaveLength(1)
    // 수정 아이콘 왼쪽에 둔다(시안 B안).
    const buttons = within(screen.getByTestId('cycle-row-7')).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['GW-7 사이클 완료', 'GW-7 수정', 'GW-7 삭제'])
  })

  test('관리 권한 없는 멤버에게는 「사이클 완료」 버튼이 없다', async () => {
    const memberRequests: string[] = []
    const onEnd = ({ request }: { request: Request }) => {
      if (request.url.endsWith(`/projects/${KEY}/members`)) memberRequests.push(request.url)
    }
    server.events.on('request:end', onEnd)
    try {
      await openCycles({ current: [GW7, GW9, GW6] }, [P7], 'MEMBER')
      await waitFor(() => expect(memberRequests.length).toBeGreaterThan(0))
      // 멤버에게는 권한이 정해졌음을 알리는 표식이 없다(새 사이클·수정·삭제 모두 숨김) — 응답을 화면에 반영할 짧은 틈을 둔다.
      await new Promise((r) => setTimeout(r, 50))
      expect(screen.queryAllByRole('button', { name: /사이클 완료$/ })).toHaveLength(0)
      expect(screen.queryByTestId('cycle-new')).not.toBeInTheDocument()
    } finally {
      server.events.removeListener('request:end', onEnd)
    }
  })

  test('기본값(예정 없음) — 새 사이클 GW-8·다음 기간으로 보낸다', async () => {
    const { user } = await openCycles({ current: [GW7, GW6] }, [P7])
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    expect(within(dialog).getByRole('heading', { name: 'GW-7 완료' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent('2026-11-03 ~ 2026-11-16 · 이슈 24개')
    expect(within(dialog).getByTestId('cycle-complete-done')).toHaveTextContent('18완료')
    expect(within(dialog).getByTestId('cycle-complete-incomplete')).toHaveTextContent('6미완료')
    expect(within(dialog).getByText('미완료 이슈 6개 보낼 곳')).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' })).toHaveTextContent('새 사이클')
    const summary = within(dialog).getByTestId('cycle-complete-summary')
    expect(summary).toHaveTextContent('GW-8')
    expect(summary).toHaveTextContent('2026-11-17 ~ 2026-11-30 · 바로 진행 중')
    // 요약 줄일 때는 이름 칸이 접혀 있다.
    expect(within(dialog).queryByLabelText('새 사이클 이름')).not.toBeInTheDocument()
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({
      id: 7, destination: 'NEW', newCycleName: 'GW-8', newCycleStartDate: '2026-11-17', newCycleEndDate: '2026-11-30',
    })
    await waitFor(() => expect(screen.queryByTestId('cycle-complete-dialog')).not.toBeInTheDocument())
    expect(await screen.findByText('GW-7 완료')).toBeInTheDocument()
  })

  test('「수정」을 누르면 이름·기간 칸이 펼쳐지고 고친 값으로 보낸다', async () => {
    const { user } = await openCycles({ current: [GW7] }, [P7])
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    await user.click(within(dialog).getByRole('button', { name: '수정' }))
    const name = within(dialog).getByLabelText('새 사이클 이름')
    expect(name).toHaveValue('GW-8')
    expect(within(dialog).getByLabelText('새 사이클 시작일')).toHaveValue('2026-11-17')
    expect(within(dialog).getByLabelText('새 사이클 종료일')).toHaveValue('2026-11-30')
    await user.clear(name)
    await user.paste('GW-8 마무리')
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ destination: 'NEW', newCycleName: 'GW-8 마무리', newCycleStartDate: '2026-11-17' })
  })

  test('예정 사이클이 있으면 가장 이른 것이 기본 — 바로 시작 끄면 startImmediately false', async () => {
    // GW-10 을 앞에 두어 목록 순서가 아니라 시작일 순으로 고르는지 본다.
    const { user } = await openCycles({ current: [GW7, GW10, GW9] }, [P7, P9])
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    expect(within(dialog).getByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' })).toHaveTextContent('GW-9')
    const summary = within(dialog).getByTestId('cycle-complete-summary')
    expect(summary).toHaveTextContent('GW-9')
    expect(summary).toHaveTextContent('2026-12-01 ~ 2026-12-14 · 이슈 3개 → 9개')
    const start = within(dialog).getByRole('checkbox', { name: 'GW-9 바로 시작' })
    expect(start).toBeChecked()
    await user.click(start)
    expect(start).not.toBeChecked()
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({ id: 7, destination: 'SCHEDULED', targetCycleId: 9, startImmediately: false })
  })

  test('사이클 없음 — 안내 문구와 NONE', async () => {
    const { user } = await openCycles({ current: [GW7, GW9] }, [P7, P9])
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    await user.click(within(dialog).getByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' }))
    // 맨 위 새 사이클(다음 이름·기간), 가운데 「예정 사이클」 묶음, 맨 아래 사이클 없음.
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([
      '새 사이클,GW-8 · 2026-11-17 ~ 2026-11-30',
      'GW-9,2026-12-01 ~ 2026-12-14 · 이슈 3개',
      '사이클 없음',
    ])
    expect(screen.getByText('예정 사이클')).toBeInTheDocument()
    // 이름과 보조 글자가 붙어 읽히지 않는다(이름 끝 sr-only 쉼표). jsdom 의 이름 계산은 요소 경계에 공백을 넣어 공백은 느슨하게 본다.
    expect(screen.getByRole('option', { name: /^새 사이클\s*,\s*GW-8 · 2026-11-17 ~ 2026-11-30$/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /^GW-9\s*,\s*2026-12-01 ~ 2026-12-14 · 이슈 3개$/ })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: '사이클 없음' }))
    expect(within(dialog).getByText('미완료 이슈는 백로그에서 볼 수 있습니다.')).toBeInTheDocument()
    expect(within(dialog).queryByTestId('cycle-complete-summary')).not.toBeInTheDocument()
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({ id: 7, destination: 'NONE' })
  })

  test('진행 집계가 오기 전에는 0/0 대신 불러오는 중이고 완료가 막힌다 — 오면 기본 보낼 곳이 보인다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const { user } = await openCycles({ current: [GW7, GW9] }, async () => {
      await gate
      return HttpResponse.json([P7, P9])
    })
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    expect(within(dialog).getByTestId('cycle-complete-progress-loading')).toBeInTheDocument()
    expect(within(dialog).queryByTestId('cycle-complete-incomplete')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
    const submit = within(dialog).getByTestId('cycle-complete-submit')
    expect(submit).toBeDisabled()
    await user.click(submit)
    release()
    expect(await within(dialog).findByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' })).toHaveTextContent('GW-9')
    expect(within(dialog).queryByTestId('cycle-complete-progress-loading')).not.toBeInTheDocument()
    expect(submit).toBeEnabled()
    expect(bodies).toEqual([])
  })

  test('진행 집계를 못 받으면 오류를 보이고 완료가 막힌다', async () => {
    const { user } = await openCycles({ current: [GW7] }, async () =>
      HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }),
    )
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    expect(await within(dialog).findByTestId('cycle-complete-progress-error')).toBeInTheDocument()
    expect(within(dialog).queryByTestId('cycle-complete-incomplete')).not.toBeInTheDocument()
    expect(within(dialog).getByTestId('cycle-complete-submit')).toBeDisabled()
    expect(bodies).toEqual([])
  })

  test('미완료 0개면 드롭다운 없이 NONE', async () => {
    const { user } = await openCycles({ current: [GW7, GW9] }, [{ cycleId: 7, total: 5, done: 5, byStatus: { DONE: 5 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }])
    const bodies = captureComplete()
    const dialog = await openComplete(user)
    expect(within(dialog).getByTestId('cycle-complete-incomplete')).toHaveTextContent('0미완료')
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
    expect(dialog).not.toHaveTextContent('보낼 곳')
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({ id: 7, destination: 'NONE' })
  })

  test('이름 중복(409)이면 창이 남고 이름 칸 아래에 오류', async () => {
    const { user } = await openCycles({ current: [GW7] }, [P7])
    // 실제 응답 형태 — GlobalExceptionHandler 의 CycleNameDuplicatedException(409) 메시지.
    const bodies = captureComplete(() =>
      HttpResponse.json({ status: 409, message: '이미 존재하는 사이클 이름입니다: GW-8' }, { status: 409 }),
    )
    const dialog = await openComplete(user)
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    // 요약 줄이던 새 사이클 칸이 펼쳐지고 이름 칸 아래에 서버 메시지가 보인다.
    const name = await within(dialog).findByLabelText('새 사이클 이름')
    expect(name).toHaveValue('GW-8')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    // 서버가 이름을 거절한 것(제출 실패)이라 alert(assertive) 로 읽혀야 한다 — 실시간 안내와 구분된다(WP-1901 리뷰 반려).
    const nameError = within(dialog).getByTestId('cycle-complete-name-error')
    expect(nameError).toHaveTextContent('이미 존재하는 사이클 이름입니다: GW-8')
    expect(nameError).toHaveAttribute('role', 'alert')
    expect(name.getAttribute('aria-describedby')).toBe(nameError.id)
    expect(screen.getByTestId('cycle-complete-dialog')).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByTestId('cycle-complete-submit')).toBeEnabled())

    // 거절 중에도 polite 리전은 비운 채 남아 있다 — 거절을 지우고 바로 길이 초과가 떠도 같은 노드라 안내가 읽힌다(WP-1934).
    const hint = within(dialog).getByTestId('cycle-complete-name-hint')
    expect(hint).toHaveAttribute('role', 'status')
    expect(hint).toBeEmptyDOMElement()
    fireEvent.change(name, { target: { value: '가'.repeat(61) } })
    expect(within(dialog).queryByTestId('cycle-complete-name-error')).toBeNull()
    expect(within(dialog).getByTestId('cycle-complete-name-hint')).toBe(hint)
    expect(hint).toHaveTextContent('사이클 이름은 60자 이하로 입력하세요')
    expect(name.getAttribute('aria-describedby')).toBe(hint.id)
  })

  test('그 밖의 오류는 창을 남기고 완료 버튼 위에 서버 메시지를 알린다', async () => {
    const { user } = await openCycles({ current: [GW7] }, [P7])
    captureComplete(() =>
      HttpResponse.json({ status: 400, message: '진행 중인 사이클만 완료할 수 있습니다' }, { status: 400 }),
    )
    const dialog = await openComplete(user)
    await user.click(within(dialog).getByTestId('cycle-complete-submit'))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('진행 중인 사이클만 완료할 수 있습니다')
    expect(screen.getByTestId('cycle-complete-dialog')).toBeInTheDocument()
  })

  test('끝 숫자 없는 이름이면 칸이 펼쳐지고 이름이 비어 완료가 막힌다', async () => {
    const autumn = createCycle({ id: 7, name: '가을 스프린트', startDate: '2026-11-03', endDate: '2026-11-16', status: 'ACTIVE' })
    const { user } = await openCycles({ current: [autumn] }, [P7])
    const bodies = captureComplete()
    await user.click(within(await screen.findByTestId('cycle-row-7')).getByRole('button', { name: '가을 스프린트 사이클 완료' }))
    const dialog = await screen.findByTestId('cycle-complete-dialog')
    const name = within(dialog).getByLabelText('새 사이클 이름')
    expect(name).toHaveValue('')
    expect(within(dialog).getByLabelText('새 사이클 시작일')).toHaveValue('2026-11-17')
    const submit = within(dialog).getByTestId('cycle-complete-submit')
    expect(submit).toBeDisabled()
    await user.click(name)
    await user.paste('겨울 스프린트')
    expect(submit).toBeEnabled()
    // 날짜를 하나라도 지우면 다시 막힌다.
    await user.clear(within(dialog).getByLabelText('새 사이클 종료일'))
    expect(submit).toBeDisabled()
    expect(bodies).toEqual([])
  })

  // WP-1901 리뷰 반려 — 새 사이클 기간이 뒤집힌 안내는 입력 중에 뜨는 것이라 polite(status) 이고 두 칸이 함께 가리킨다.
  test('새 사이클 기간이 뒤집히면 안내는 status 로 읽히고 두 날짜 칸이 함께 가리킨다', async () => {
    const autumn = createCycle({ id: 7, name: '가을 스프린트', startDate: '2026-11-03', endDate: '2026-11-16', status: 'ACTIVE' })
    const { user } = await openCycles({ current: [autumn] }, [P7])
    await user.click(within(await screen.findByTestId('cycle-row-7')).getByRole('button', { name: '가을 스프린트 사이클 완료' }))
    const dialog = await screen.findByTestId('cycle-complete-dialog')
    // 시작일(2026-11-17)보다 이른 종료일로 바꾼다 — <input type="date"> 는 한 번에 넣는다.
    const end = within(dialog).getByLabelText('새 사이클 종료일')
    fireEvent.change(end, { target: { value: '2026-11-01' } })

    const hint = within(dialog).getByTestId('cycle-complete-range-error')
    expect(hint).toHaveTextContent('종료일은 시작일 이후여야 합니다')
    expect(hint).toHaveAttribute('role', 'status')
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(within(dialog).getByLabelText('새 사이클 시작일')).toHaveAttribute('aria-invalid', 'true')
    expect(end).toHaveAttribute('aria-invalid', 'true')
    // id 는 useId 로 만들어 고정 글자가 아니다 — 칸이 가리키는 id 가 바로 그 안내 리전인지 본다(WP-1934).
    expect(end.getAttribute('aria-describedby')).toBe(hint.id)
    expect(within(dialog).getByTestId('cycle-complete-submit')).toBeDisabled()
  })

  test('기간 없는 사이클이면 칸이 펼쳐지고 날짜를 채워야 완료된다', async () => {
    const noDates = createCycle({ id: 7, name: 'GW-7', status: 'ACTIVE' })
    const { user } = await openCycles({ current: [noDates] }, [P7])
    const dialog = await openComplete(user)
    expect(dialog).toHaveTextContent('이슈 24개')
    expect(within(dialog).getByLabelText('새 사이클 이름')).toHaveValue('GW-8')
    expect(within(dialog).getByTestId('cycle-complete-submit')).toBeDisabled()
  })

  test('사이클 목록이 오기 전에는 불러오는 중이고 완료가 막힌다 — 오면 예정 GW-9 가 기본 보낼 곳이다', async () => {
    // 창만 띄운다 — 화면(CyclesPage)은 목록을 먼저 받아 캐시를 채우므로, 목록이 늦는 경우는 창 단독으로만 재현된다.
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const bodies = captureComplete()
    renderScreen(<CycleCompleteDialog projectKey={KEY} cycle={GW7} open onOpenChange={() => {}} />, {
      handlers: [
        http.get(CYCLES, async () => {
          await gate
          return HttpResponse.json([GW7, GW9])
        }),
        http.get(`${CYCLES}/progress`, () => HttpResponse.json([P7, P9])),
        http.get(`${CYCLES}/:id/complete-candidates`, () => HttpResponse.json({ total: 0, items: [] })),
      ],
    })
    const dialog = await screen.findByTestId('cycle-complete-dialog')
    // 집계는 왔어도 목록이 없으면 기본 보낼 곳이 조용히 「새 사이클」로 잡히지 않게 그리지 않는다.
    expect(await within(dialog).findByTestId('cycle-complete-progress-loading')).toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
    const submit = within(dialog).getByTestId('cycle-complete-submit')
    expect(submit).toBeDisabled()
    act(() => release())
    expect(await within(dialog).findByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' })).toHaveTextContent('GW-9')
    expect(within(dialog).queryByTestId('cycle-complete-progress-loading')).not.toBeInTheDocument()
    expect(submit).toBeEnabled()
    expect(bodies).toEqual([])
  })

  test('사이클 목록을 못 받으면 오류를 보이고 완료가 막힌다', async () => {
    renderScreen(<CycleCompleteDialog projectKey={KEY} cycle={GW7} open onOpenChange={() => {}} />, {
      handlers: [
        http.get(CYCLES, () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })),
        http.get(`${CYCLES}/progress`, () => HttpResponse.json([P7])),
        http.get(`${CYCLES}/:id/complete-candidates`, () => HttpResponse.json({ total: 0, items: [] })),
      ],
    })
    const dialog = await screen.findByTestId('cycle-complete-dialog')
    expect(await within(dialog).findByTestId('cycle-complete-progress-error')).toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
    expect(within(dialog).getByTestId('cycle-complete-submit')).toBeDisabled()
  })

  test('추천 이름이 60자를 넘으면 칸을 펼쳐 이름 칸 아래에 알리고 완료를 막는다', async () => {
    // 60자 이름 끝이 9 → 추천 이름은 61자(서버 상한 60). 입력 칸 maxLength 로는 막히지 않는다.
    const longName = `${'가'.repeat(59)}9`
    const long = createCycle({ id: 7, name: longName, startDate: '2026-11-03', endDate: '2026-11-16', status: 'ACTIVE' })
    const { user } = await openCycles({ current: [long] }, [P7])
    const bodies = captureComplete()
    await user.click(within(await screen.findByTestId('cycle-row-7')).getByRole('button', { name: `${longName} 사이클 완료` }))
    const dialog = await screen.findByTestId('cycle-complete-dialog')
    // 요약 줄이 아니라 칸이 펼쳐져 있다.
    expect(within(dialog).queryByTestId('cycle-complete-summary')).not.toBeInTheDocument()
    const name = within(dialog).getByLabelText('새 사이클 이름')
    expect(name).toHaveValue(`${'가'.repeat(59)}10`)
    expect(name).toHaveAttribute('aria-invalid', 'true')
    // 길이 초과는 입력하는 도중의 안내라 polite(status) 로 읽힌다 — 서버 거절(alert)과 구분된다(WP-1901 리뷰 반려).
    const tooLong = within(dialog).getByTestId('cycle-complete-name-hint')
    expect(tooLong).toHaveTextContent('사이클 이름은 60자 이하로 입력하세요')
    expect(tooLong).toHaveAttribute('role', 'status')
    expect(within(dialog).queryByRole('alert')).toBeNull()
    const submit = within(dialog).getByTestId('cycle-complete-submit')
    expect(submit).toBeDisabled()
    // 60자 안으로 고치면 안내 글자가 사라지고 완료할 수 있다 — 리전은 비어도 화면에 남지 않는 글자다(WP-1934).
    await user.clear(name)
    await user.paste('GW-8')
    expect(within(dialog).getByTestId('cycle-complete-name-hint')).toBeEmptyDOMElement()
    expect(submit).toBeEnabled()
    expect(bodies).toEqual([])
  })

  test('창을 닫았다 다시 열면 고른 보낼 곳이 처음으로 돌아간다', async () => {
    const { user } = await openCycles({ current: [GW7] }, [P7])
    let dialog = await openComplete(user)
    await user.click(within(dialog).getByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' }))
    await user.click(await screen.findByRole('option', { name: '사이클 없음' }))
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('cycle-complete-dialog')).not.toBeInTheDocument())
    dialog = await openComplete(user)
    expect(within(dialog).getByRole('combobox', { name: '미완료 이슈 6개 보낼 곳' })).toHaveTextContent('새 사이클')
    expect(within(dialog).getByTestId('cycle-complete-summary')).toHaveTextContent('GW-8')
  })
})

/** 이슈 상세 속성 레일의 사이클 피커 — 사이클 목록과 이 이슈에 붙은 사이클(PUT 은 puts 에 모으고 반영). */
async function openIssue(cycles: CycleResponse[], attached: CycleSummary[]) {
  const puts: unknown[] = []
  let current = attached
  const view = renderScreen(<CyclePickerPopover projectKey={KEY} issueNumber={1} />, {
    path: `/projects/${KEY}/issues/1`,
    handlers: [
      http.get(CYCLES, () => HttpResponse.json(cycles)),
      http.get(`${ISSUE}/cycles`, () => HttpResponse.json(current)),
      http.put(`${ISSUE}/cycles`, async ({ request }) => {
        const body = (await request.json()) as { cycleIds: number[] }
        puts.push(body)
        current = cycles.filter((c) => body.cycleIds.includes(c.id)).map(({ id, name, status }) => ({ id, name, status }))
        return HttpResponse.json(current)
      }),
    ],
  })
  const trigger = await screen.findByTestId('cycle-picker-trigger', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  // 붙은 사이클을 읽은 뒤에야 트리거가 열린다(WP-2835).
  await waitFor(() => expect(trigger).toBeEnabled())
  return { ...view, puts }
}

describe('사이클 피커 — 이슈 상세', () => {
  test('사이클을 체크하고 Esc 로 닫으면 PUT { cycleIds: [1] } 뒤 성공 토스트, 상태는 한국어 라벨 (WP-490)', async () => {
    const { user, puts } = await openIssue([createCycle()], [])
    await user.click(screen.getByTestId('cycle-picker-trigger'))
    await screen.findByTestId('cycle-picker')
    expect(screen.getByRole('dialog', { name: '사이클 선택' })).toBeInTheDocument()
    const option = screen.getByTestId('cycle-option-1')
    expect(option).toHaveTextContent('진행 중')
    expect(option).not.toHaveTextContent('ACTIVE')
    await user.click(option)
    // 고를 때마다가 아니라 닫을 때 한 번 저장한다.
    expect(puts).toEqual([])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ cycleIds: [1] }]))
    expect(await screen.findByText('사이클을 변경했습니다')).toBeInTheDocument()
  })

  // WP-659 — 완료 사이클에는 새로 붙이지 못한다(보드 드래그와 같은 규칙). 이미 붙은 완료 사이클은 뗄 수 있다.
  test('안 붙은 완료 사이클은 고를 수 없고, 붙은 완료 사이클은 떼어 PUT { cycleIds: [] } (WP-659)', async () => {
    const cycles = [
      createCycle({ id: 1, name: '스프린트 1', status: 'ACTIVE' }),
      createCycle({ id: 2, name: '지난 스프린트', status: 'COMPLETED' }),
      createCycle({ id: 3, name: '9월 스프린트', status: 'COMPLETED' }),
    ]
    const { user, puts } = await openIssue(cycles, [{ id: 3, name: '9월 스프린트', status: 'COMPLETED' }])
    // 붙은 사이클 이름이 트리거 접근 이름에도 붙는다(WP-853).
    expect(await screen.findByRole('button', { name: '사이클 편집: 9월 스프린트' })).toBeInTheDocument()
    await user.click(screen.getByTestId('cycle-picker-trigger'))
    await screen.findByTestId('cycle-picker')
    expect(within(screen.getByTestId('cycle-option-2')).getByRole('checkbox')).toBeDisabled()
    expect(within(screen.getByTestId('cycle-option-1')).getByRole('checkbox')).toBeEnabled()
    const linked = within(screen.getByTestId('cycle-option-3')).getByRole('checkbox')
    expect(linked).toBeChecked()
    await user.click(linked)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ cycleIds: [] }]))
  })

  // WP-2835 — 사이클 값은 입력칸(트리거) 안에 보인다. 칸 밖 칩 줄은 없다.
  test('붙은 사이클이 없으면 트리거는 「없음」이고 「사이클」 글자는 없다', async () => {
    await openIssue([createCycle()], [])
    const trigger = screen.getByTestId('cycle-picker-trigger')
    expect(await within(trigger).findByText('없음')).toBeInTheDocument()
    expect(trigger).not.toHaveTextContent('사이클')
    expect(screen.queryByRole('button', { name: '사이클' })).not.toBeInTheDocument()
  })

  test('붙은 사이클을 읽지 못하면 「없음」으로 단정하지 않고 트리거를 잠근다(기존 연결 보호)', async () => {
    let served = false
    renderScreen(<CyclePickerPopover projectKey={KEY} issueNumber={1} />, {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([createCycle()])),
        http.get(`${ISSUE}/cycles`, () => {
          served = true
          return HttpResponse.json({ message: '오류' }, { status: 500 })
        }),
      ],
    })
    const trigger = await screen.findByTestId('cycle-picker-trigger', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    // 실패 응답 뒤에도 트리거는 잠겨 있고(열어 저장하면 붙어 있던 사이클이 지워진다) 값 자리는 비어 있다 — 예전엔 빈 목록으로 읽어 「없음」을 그렸다.
    await waitFor(() => expect(served).toBe(true))
    await waitFor(() => expect(trigger).toBeDisabled())
    expect(trigger).not.toHaveTextContent('없음')
  })

  // WP-2835 리뷰 — 오류는 칸 안에 짧은 문구 + 다시 시도, 접근 이름엔 못 읽은 이유.
  test('붙은 사이클 조회가 실패하면 칸 안에 오류 문구와 「다시 시도」, 다시 시도하면 값이 나온다', async () => {
    let fail = true
    const { user } = renderScreen(<CyclePickerPopover projectKey={KEY} issueNumber={1} />, {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([createCycle({ id: 3, name: '9월 스프린트' })])),
        http.get(`${ISSUE}/cycles`, () =>
          fail ? HttpResponse.json({ message: '오류' }, { status: 500 }) : HttpResponse.json([{ id: 3, name: '9월 스프린트', status: 'ACTIVE' }]),
        ),
      ],
    })
    const error = await screen.findByTestId('cycle-load-error', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(error).toHaveTextContent('불러오지 못했어요')
    // 접근 이름은 「붙은 것 없음」처럼 읽히지 않고 못 읽은 이유를 말한다.
    expect(screen.getByTestId('cycle-picker-trigger')).toHaveAccessibleName('사이클 편집: 불러오지 못함')
    expect(screen.getByTestId('cycle-picker-trigger')).toBeDisabled()
    // 이유 글은 비활성 버튼 안이라 키보드로 닿지 않는다 — 「다시 시도」의 설명으로 잇는다.
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAccessibleDescription('불러오지 못했어요')
    fail = false
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('button', { name: '사이클 편집: 9월 스프린트' })).toBeEnabled()
    expect(screen.queryByTestId('cycle-load-error')).not.toBeInTheDocument()
  })

  test('값을 읽은 뒤 재조회가 실패해도 칩을 그대로 보이고 잠그지 않는다', async () => {
    let fail = false
    const { queryClient } = renderScreen(<CyclePickerPopover projectKey={KEY} issueNumber={1} />, {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([createCycle({ id: 3, name: '9월 스프린트' })])),
        http.get(`${ISSUE}/cycles`, () =>
          fail ? HttpResponse.json({ message: '오류' }, { status: 500 }) : HttpResponse.json([{ id: 3, name: '9월 스프린트', status: 'ACTIVE' }]),
        ),
      ],
    })
    const trigger = await screen.findByRole('button', { name: '사이클 편집: 9월 스프린트' }, { timeout: SCREEN_LOAD_TIMEOUT })
    await waitFor(() => expect(trigger).toBeEnabled())
    fail = true
    await queryClient.invalidateQueries({ queryKey: ['issueCycles', KEY, 1] })
    await waitFor(() => expect(queryClient.getQueryState(['issueCycles', KEY, 1])?.fetchStatus).toBe('idle'))
    // 데이터가 있으니 오류 칸으로 바뀌지 않는다.
    expect(queryClient.getQueryState(['issueCycles', KEY, 1])?.status).toBe('error')
    expect(screen.queryByTestId('cycle-load-error')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '사이클 편집: 9월 스프린트' })).toBeEnabled()
    expect(screen.getByTestId('issue-cycle-chip-3')).toHaveTextContent('9월 스프린트')
  })

  test('붙은 사이클을 불러오는 중에는 접근 이름이 「불러오는 중」이다', async () => {
    renderScreen(<CyclePickerPopover projectKey={KEY} issueNumber={1} />, {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([])),
        http.get(`${ISSUE}/cycles`, () => new Promise<Response>(() => {})),
      ],
    })
    const trigger = await screen.findByTestId('cycle-picker-trigger', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(trigger).toHaveAccessibleName('사이클 편집: 불러오는 중')
  })

  test('두 개는 칩 둘이 트리거 안에 보이고 「외」 는 붙지 않는다', async () => {
    const attached = [
      { id: 1, name: 'EIS-14', status: 'ACTIVE' as const },
      { id: 2, name: 'EIS-15', status: 'ACTIVE' as const },
    ]
    await openIssue(attached.map((a) => createCycle(a)), attached)
    const trigger = await screen.findByRole('button', { name: '사이클 편집: EIS-14, EIS-15' })
    expect(within(trigger).getByTestId('issue-cycle-chip-1')).toHaveTextContent('EIS-14')
    expect(within(trigger).getByTestId('issue-cycle-chip-2')).toHaveTextContent('EIS-15')
    expect(trigger).not.toHaveTextContent('외')
  })

  test('한 개는 트리거 안 칩으로 보이고 트리거 밖에는 칩이 없다', async () => {
    await openIssue(
      [createCycle({ id: 3, name: '9월 스프린트' })],
      [{ id: 3, name: '9월 스프린트', status: 'ACTIVE' }],
    )
    const trigger = await screen.findByRole('button', { name: '사이클 편집: 9월 스프린트' })
    expect(within(trigger).getByTestId('issue-cycle-chip-3')).toHaveTextContent('9월 스프린트')
    expect(screen.getAllByTestId('issue-cycle-chip-3')).toHaveLength(1)
    expect(trigger).not.toHaveTextContent('없음')
  })

  test('세 개는 「<첫 이름> 외 2」 로 줄여 읽힌다', async () => {
    const attached = [
      { id: 1, name: 'EIS-14', status: 'ACTIVE' as const },
      { id: 2, name: 'EIS-15', status: 'ACTIVE' as const },
      { id: 3, name: 'EIS-16', status: 'ACTIVE' as const },
    ]
    await openIssue(attached.map((a) => createCycle(a)), attached)
    const trigger = await screen.findByRole('button', { name: /^사이클 편집: EIS-14/ })
    expect(trigger).toHaveTextContent('EIS-14 외 2')
    expect(within(trigger).queryByTestId('issue-cycle-chip-2')).not.toBeInTheDocument()
    // 접근 이름의 값 조각 = 화면 글자(Label in Name) — 이름을 모두 늘어놓지 않는다.
    expect(trigger).toHaveAccessibleName('사이클 편집: EIS-14 외 2')
  })
})

describe('사이클 필터 — 이슈 목록', () => {
  test('「＋ 필터 › 사이클 › 스프린트 1」을 고르면 칩이 생기고 URL·검색 요청에 cycle=1 이 실린다', async () => {
    const searches: URL[] = []
    // group=none — 진행 중 사이클이 있으면 목록 기본이 사이클 그룹(#878)이라 그 구간이 이미 cycle=1 로 요청한다.
    const { user, location } = renderProjectScreen(`/projects/${KEY}?group=none`, {
      handlers: [
        http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject())),
        http.get(`/api/v1/projects/${KEY}/views`, () => HttpResponse.json([])),
        http.get(CYCLES, () => HttpResponse.json([createCycle()])),
        http.get(`/api/v1/projects/${KEY}/issues`, ({ request }) => {
          searches.push(new URL(request.url))
          return HttpResponse.json(createIssueSearchResponse([]))
        }),
      ],
    })
    await screen.findByTestId('quick-filter-bar', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await openQuickFacet(user, 'cycle')
    await user.click(await screen.findByTestId('facet-value-cycle-1'))
    await waitFor(() => expect(screen.getByTestId('quick-filter-cycle')).toHaveAttribute('data-active', 'true'))
    await waitFor(() => expect(searches.some((u) => u.searchParams.get('cycle') === '1')).toBe(true))
    expect(new URLSearchParams(location().split('?')[1]).get('cycle')).toBe('1')
  })
})

// 완료 창 「기간 안에 완료한 다른 이슈」 칸(WP-2497) — 후보 두 묶음·기본 체크, 완료 요청의 includeIssueNumbers, 조회 실패·후보 없음.
describe('완료 창 — 기간 안에 완료한 다른 이슈 (WP-2497)', () => {
  const GW7 = createCycle({ id: 7, name: 'GW-7', startDate: '2026-11-03', endDate: '2026-11-16', status: 'ACTIVE' })
  const P7: CycleProgress = { cycleId: 7, total: 24, done: 18, byStatus: { DONE: 18, TODO: 6 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }
  const PALL: CycleProgress = { cycleId: 7, total: 5, done: 5, byStatus: { DONE: 5 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }
  /** 사이클 없음 31번 + 다른 사이클(GW-8) 소속 32번. 2026-12-05T01:00Z = 서울 12월 5일 10시. */
  const TWO = {
    total: 2,
    items: [
      { number: 31, title: '로그인 오류 수정', closedAt: '2026-12-05T01:00:00Z', otherCycles: [] },
      { number: 32, title: '결제 화면 개선', closedAt: '2026-12-04T01:00:00Z', otherCycles: [{ id: 8, name: 'GW-8' }] },
    ],
  }

  /** 창만 띄운다 — 후보 응답(또는 실패)과 완료 요청 본문 수집을 함께 건다. */
  function openDialog(candidates: () => Response, progress: CycleProgress = P7, reply?: () => Response) {
    const bodies: Record<string, unknown>[] = []
    const view = renderScreen(<CycleCompleteDialog projectKey={KEY} cycle={GW7} open onOpenChange={() => {}} />, {
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([GW7])),
        http.get(`${CYCLES}/progress`, () => HttpResponse.json([progress])),
        http.get(`${CYCLES}/:id/complete-candidates`, () => candidates()),
        http.post(`${CYCLES}/:id/complete`, async ({ request }) => {
          bodies.push((await request.json()) as Record<string, unknown>)
          return reply ? reply() : HttpResponse.json({ completedCycle: { ...GW7, status: 'COMPLETED' }, targetCycle: null, includedCount: 0 })
        }),
      ],
    })
    return { bodies, ...view }
  }

  test('후보 두 묶음과 기본 체크 — 사이클 없음은 체크, 다른 사이클은 꺼짐', async () => {
    openDialog(() => HttpResponse.json(TWO))
    const box = await screen.findByTestId('cycle-complete-include')
    expect(within(box).getByTestId('cycle-complete-include-count')).toHaveTextContent('기간 안에 완료한 다른 이슈 2개')
    expect(within(box).getByTestId('cycle-complete-include-selected')).toHaveTextContent('1개 넣음')
    expect(within(box).getByTestId('cycle-complete-include-group-none')).toHaveTextContent('사이클 없음')
    expect(within(box).getByTestId('cycle-complete-include-group-other')).toHaveTextContent('다른 사이클')
    expect(within(box).getByTestId('cycle-complete-include-31')).toBeChecked()
    expect(within(box).getByTestId('cycle-complete-include-32')).not.toBeChecked()
    expect(box).toHaveTextContent('WP-31')
    expect(box).toHaveTextContent('로그인 오류 수정')
    expect(box).toHaveTextContent('12월 5일 완료')
    expect(box).toHaveTextContent('WP-32')
    expect(box).toHaveTextContent('GW-8')
    expect(within(box).getByTestId('cycle-complete-include-note')).toHaveTextContent('다른 사이클 이슈를 넣으면 그 사이클에서 빠집니다.')
  })

  test('다른 사이클 묶음이 없으면 「그 사이클에서 빠집니다」 안내를 보이지 않는다', async () => {
    openDialog(() => HttpResponse.json({ total: 1, items: [TWO.items[0]] }))
    const box = await screen.findByTestId('cycle-complete-include')
    expect(within(box).queryByTestId('cycle-complete-include-group-other')).not.toBeInTheDocument()
    expect(within(box).queryByTestId('cycle-complete-include-note')).not.toBeInTheDocument()
  })

  test('그대로 완료하면 체크한 번호를 보내고 토스트에 개수가 붙는다', async () => {
    const { user, bodies } = openDialog(
      () => HttpResponse.json(TWO),
      P7,
      () => HttpResponse.json({ completedCycle: { ...GW7, status: 'COMPLETED' }, targetCycle: null, includedCount: 1 }),
    )
    await screen.findByTestId('cycle-complete-include')
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].includeIssueNumbers).toEqual([31])
    expect(await screen.findByText('GW-7 완료 · 완료 이슈 1개 넣음')).toBeInTheDocument()
  })

  test('완료하는 동안에는 후보 체크가 바뀌지 않는다 (WP-3427)', async () => {
    const gate = createGate()
    const { user } = openDialog(
      () => HttpResponse.json(TWO),
      P7,
      () => gate.opened.then(() => HttpResponse.json({ status: 500, message: '완료 실패' }, { status: 500 })) as unknown as Response,
    )
    const other = await screen.findByTestId('cycle-complete-include-32')
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(other).toHaveAttribute('aria-disabled', 'true'))
    await user.click(other)
    expect(other).not.toBeChecked()
    gate.release()
    expect(await screen.findByText('완료 실패')).toBeInTheDocument()
    await user.click(other)
    expect(other).toBeChecked()
  })

  test('다른 사이클 이슈를 체크하면 함께 보낸다 — 오름차순', async () => {
    const { user, bodies } = openDialog(() => HttpResponse.json(TWO))
    await user.click(await screen.findByTestId('cycle-complete-include-32'))
    expect(screen.getByTestId('cycle-complete-include-selected')).toHaveTextContent('2개 넣음')
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].includeIssueNumbers).toEqual([31, 32])
  })

  test('후보 없음이면 칸이 없고 payload 에 키가 없다', async () => {
    const { user, bodies } = openDialog(() => HttpResponse.json({ total: 0, items: [] }))
    await screen.findByTestId('cycle-complete-incomplete')
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(screen.queryByTestId('cycle-complete-include')).not.toBeInTheDocument()
    expect('includeIssueNumbers' in bodies[0]).toBe(false)
    expect(await screen.findByText('GW-7 완료')).toBeInTheDocument()
  })

  test('후보 조회 실패해도 완료할 수 있다 — 키 없이 한 번 보낸다', async () => {
    const { user, bodies } = openDialog(() => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }))
    expect(await screen.findByTestId('cycle-complete-include-error')).toHaveTextContent('완료 이슈 후보를 불러오지 못했습니다')
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect('includeIssueNumbers' in bodies[0]).toBe(false)
  })

  test('후보를 받기 전에는 완료를 막고, 받은 뒤 기본 체크 번호를 함께 보낸다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { user, bodies } = openDialog(
      // 응답을 붙잡아 두었다가 풀어 준다 — 후보가 늦게 오는 상황
      () => gate.then(() => HttpResponse.json(TWO)) as unknown as Response,
    )
    await screen.findByTestId('cycle-complete-incomplete')
    expect(screen.getByTestId('cycle-complete-submit')).toBeDisabled()
    release()
    await screen.findByTestId('cycle-complete-include')
    await waitFor(() => expect(screen.getByTestId('cycle-complete-submit')).toBeEnabled())
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].includeIssueNumbers).toEqual([31])
  })

  test('창을 닫았다 다시 열면 캐시된 후보가 있어도 새로 받을 때까지 완료를 막고, 새 후보를 보낸다', async () => {
    let calls = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const FRESH = { total: 1, items: [{ number: 33, title: '닫힌 사이에 완료한 이슈', closedAt: '2026-12-06T01:00:00Z', otherCycles: [] }] }
    const bodies: Record<string, unknown>[] = []
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button data-testid="toggle" onClick={() => setOpen((o) => !o)} />
          <CycleCompleteDialog projectKey={KEY} cycle={GW7} open={open} onOpenChange={setOpen} />
        </>
      )
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([GW7])),
        http.get(`${CYCLES}/progress`, () => HttpResponse.json([P7])),
        http.get(`${CYCLES}/:id/complete-candidates`, () => {
          calls += 1
          // 첫 조회는 바로, 다시 열었을 때(두 번째)는 붙잡아 두었다가 풀어 준다
          return calls === 1 ? HttpResponse.json(TWO) : (gate.then(() => HttpResponse.json(FRESH)) as unknown as Response)
        }),
        http.post(`${CYCLES}/:id/complete`, async ({ request }) => {
          bodies.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json({ completedCycle: { ...GW7, status: 'COMPLETED' }, targetCycle: null, includedCount: 1 })
        }),
      ],
    })
    await screen.findByTestId('cycle-complete-include')
    await waitFor(() => expect(screen.getByTestId('cycle-complete-submit')).toBeEnabled())
    // 닫았다 다시 연다 — 캐시에는 이전 후보(31·32)가 남아 있다
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('cycle-complete-submit')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('toggle'))
    expect(await screen.findByTestId('cycle-complete-include')).toBeInTheDocument()
    await waitFor(() => expect(calls).toBe(2))
    expect(screen.getByTestId('cycle-complete-submit')).toBeDisabled()
    release()
    await waitFor(() => expect(screen.getByTestId('cycle-complete-include-33')).toBeChecked())
    await waitFor(() => expect(screen.getByTestId('cycle-complete-submit')).toBeEnabled())
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].includeIssueNumbers).toEqual([33])
  })

  test('창을 닫았다 다시 열었을 때 재조회가 실패하면 낡은 후보를 쓰지 않고 키 없이 완료한다', async () => {
    let calls = 0
    const bodies: Record<string, unknown>[] = []
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button data-testid="toggle" onClick={() => setOpen((o) => !o)} />
          <CycleCompleteDialog projectKey={KEY} cycle={GW7} open={open} onOpenChange={setOpen} />
        </>
      )
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(CYCLES, () => HttpResponse.json([GW7])),
        http.get(`${CYCLES}/progress`, () => HttpResponse.json([P7])),
        http.get(`${CYCLES}/:id/complete-candidates`, () => {
          calls += 1
          // 첫 조회는 성공, 다시 열었을 때(두 번째)는 500
          return calls === 1 ? HttpResponse.json(TWO) : HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })
        }),
        http.post(`${CYCLES}/:id/complete`, async ({ request }) => {
          bodies.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json({ completedCycle: { ...GW7, status: 'COMPLETED' }, targetCycle: null, includedCount: 0 })
        }),
      ],
    })
    await screen.findByTestId('cycle-complete-include')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('cycle-complete-submit')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('toggle'))
    expect(await screen.findByTestId('cycle-complete-include-error')).toHaveTextContent('완료 이슈 후보를 불러오지 못했습니다')
    await waitFor(() => expect(screen.getByTestId('cycle-complete-submit')).toBeEnabled())
    await user.click(screen.getByTestId('cycle-complete-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect('includeIssueNumbers' in bodies[0]).toBe(false)
  })

  test('total 이 목록보다 크면 일부만 보인다는 안내를 보인다', async () => {
    openDialog(() => HttpResponse.json({ total: 250, items: TWO.items }))
    const box = await screen.findByTestId('cycle-complete-include')
    expect(within(box).getByTestId('cycle-complete-include-partial')).toHaveTextContent('최근 완료한 2개만 보입니다')
  })

  test('total 과 목록이 같으면 일부 안내가 없다', async () => {
    openDialog(() => HttpResponse.json(TWO))
    const box = await screen.findByTestId('cycle-complete-include')
    expect(within(box).queryByTestId('cycle-complete-include-partial')).not.toBeInTheDocument()
  })

  test('미완료 0이어도 칸은 보인다 — 보낼 곳은 없다', async () => {
    openDialog(() => HttpResponse.json(TWO), PALL)
    expect(await screen.findByTestId('cycle-complete-include')).toBeInTheDocument()
    expect(screen.queryByTestId('cycle-complete-destination')).not.toBeInTheDocument()
  })
})
