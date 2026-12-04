// 프로젝트 설정 「GitLab 연동」 영역(WP-2343) — 화면 테스트. 영역 컴포넌트(ProjectDevSyncSettings)만 띄워
// 연결 여부별 표시·스위치 즉시 저장 payload·읽기 전용·조회 상태 줄·저장 실패 원복을 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { ProjectDevSyncSettings } from '@/pages/projects/components/ProjectDevSyncSettings'
import { renderScreen } from '@/test/renderScreen'
import type { ProjectDevSyncSettings as DevSyncSettings } from '@/types/projectDevSync'

import { createProject } from '../../../e2e/factories/project.factory'

const KEY = 'WP'

const base: DevSyncSettings = {
  connected: true,
  autoLink: true,
  autoStatus: false,
  lastSyncedAt: '2026-12-04T05:30:00Z',
  lastAttemptAt: '2026-12-04T05:30:00Z',
  lastError: null,
}

/** 영역을 띄운다 — PATCH 본문을 모아 돌려주고, 성공하면 서버 값을 바꿔 다음 GET 에 반영한다. failPatch 면 PATCH 가 500. */
function open(
  initial: Partial<DevSyncSettings> = {},
  { canManage = true, failPatch = false, failGet = false, patchGate }: { canManage?: boolean; failPatch?: boolean; failGet?: boolean; patchGate?: Promise<void> } = {},
) {
  let server: DevSyncSettings = { ...base, ...initial }
  const bodies: unknown[] = []
  let gets = 0
  const view = renderScreen(<ProjectDevSyncSettings project={createProject({ key: KEY })} canManage={canManage} />, {
    path: `/projects/${KEY}/settings`,
    handlers: [
      http.get(`/api/v1/projects/${KEY}/dev-sync`, () => {
        gets += 1
        return failGet ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(server)
      }),
      http.patch(`/api/v1/projects/${KEY}/dev-sync`, async ({ request }) => {
        const body = (await request.json()) as Partial<DevSyncSettings>
        bodies.push(body)
        // patchGate 가 열릴 때까지 응답을 미룬다 — 저장 중 상태를 본다.
        if (patchGate) await patchGate
        if (failPatch) return HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 })
        server = { ...server, ...body }
        return HttpResponse.json(server)
      }),
    ],
  })
  return { ...view, bodies, gets: () => gets }
}

test('연결되지 않은 프로젝트에는 영역이 없다', async () => {
  const { gets } = open({ connected: false })
  await waitFor(() => expect(gets()).toBe(1))
  expect(screen.queryByTestId('project-dev-sync')).not.toBeInTheDocument()
})

test('조회가 실패하면 영역을 보이지 않는다', async () => {
  const { gets } = open({}, { failGet: true })
  await waitFor(() => expect(gets()).toBe(1))
  expect(screen.queryByTestId('project-dev-sync')).not.toBeInTheDocument()
})

test('연결되면 스위치 두 개(자동 연결 켬·상태 자동 변경 끔)와 마지막 조회 줄, 안내 문구를 보인다', async () => {
  open()
  const area = await screen.findByTestId('project-dev-sync')
  expect(within(area).getByRole('switch', { name: '이슈 자동 연결' })).toBeChecked()
  expect(within(area).getByRole('switch', { name: '상태 자동 변경' })).not.toBeChecked()
  expect(within(area).getByTestId('project-dev-sync-status')).toHaveTextContent(/^마지막 조회 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  expect(within(area).getByText('끄면 GitLab 조회를 멈춥니다. 이미 연결된 항목은 그대로 남습니다.')).toBeInTheDocument()
  expect(
    within(area).getByText(
      '켜 둔 뒤 새로 열리거나 다시 열린 MR 의 할 일 이슈만 진행 중으로 바꿉니다. 머지돼도 완료로 바꾸지 않습니다. 저장소를 처음 연결하거나 주소를 바꾼 직후, 「이슈 자동 연결」을 다시 켠 직후의 첫 조회에서는 열려 있던 MR 의 이슈도 바꾸지 않습니다.',
    ),
  ).toBeInTheDocument()
})

test('스위치를 누르면 바뀐 칸 하나만 PATCH 하고 새 값을 보인다', async () => {
  const { user, bodies } = open()
  const link = await screen.findByRole('switch', { name: '이슈 자동 연결' })
  await user.click(link)
  await waitFor(() => expect(link).not.toBeChecked())
  expect(bodies).toEqual([{ autoLink: false }])

  const status = screen.getByRole('switch', { name: '상태 자동 변경' })
  await user.click(status)
  await waitFor(() => expect(status).toBeChecked())
  expect(bodies).toEqual([{ autoLink: false }, { autoStatus: true }])
})

test('저장 권한이 없으면 스위치가 막히고 상태는 그대로 보인다', async () => {
  const { bodies } = open({ autoLink: true, autoStatus: true }, { canManage: false })
  const link = await screen.findByRole('switch', { name: '이슈 자동 연결' })
  expect(link).toBeDisabled()
  expect(link).toBeChecked()
  expect(screen.getByRole('switch', { name: '상태 자동 변경' })).toBeDisabled()
  expect(screen.getByRole('switch', { name: '상태 자동 변경' })).toBeChecked()
  expect(bodies).toEqual([])
})

test('조회 실패 줄은 실패 시각과 이유를 경고색으로 보인다(시각은 마지막 시도 기준)', async () => {
  open({ lastError: '토큰이 거부됐습니다', lastAttemptAt: '2026-12-04T06:10:00Z', lastSyncedAt: '2026-12-04T05:30:00Z' })
  const line = await screen.findByTestId('project-dev-sync-status')
  expect(line).toHaveTextContent(/^마지막 조회 실패 \d{4}-\d{2}-\d{2} \d{2}:\d{2} — 토큰이 거부됐습니다$/)
  expect(line).toHaveClass('text-destructive')
})

test('실패인데 시도 시각이 없으면 마지막 성공 시각으로 보인다', async () => {
  open({ lastError: '시간 초과', lastAttemptAt: null })
  const line = await screen.findByTestId('project-dev-sync-status')
  expect(line).toHaveTextContent(/^마지막 조회 실패 \d{4}-\d{2}-\d{2} \d{2}:\d{2} — 시간 초과$/)
})

test('조회한 적이 없으면 「아직 조회하지 않았습니다」', async () => {
  open({ lastSyncedAt: null, lastAttemptAt: null })
  expect(await screen.findByTestId('project-dev-sync-status')).toHaveTextContent('아직 조회하지 않았습니다')
})

test('저장이 실패하면 오류 토스트를 띄우고 스위치는 서버 값으로 남는다', async () => {
  const { user, bodies } = open({}, { failPatch: true })
  const link = await screen.findByRole('switch', { name: '이슈 자동 연결' })
  await user.click(link)

  expect(await screen.findByText('권한이 없습니다')).toBeInTheDocument()
  expect(bodies).toEqual([{ autoLink: false }])
  expect(link).toBeChecked()
})

test('저장 중에는 스위치가 잠기고(aria-disabled) 연타해도 두 번째 PATCH 를 보내지 않는다', async () => {
  let release!: () => void
  const patchGate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { user, bodies } = open({}, { patchGate })
  const link = await screen.findByRole('switch', { name: '이슈 자동 연결' })
  const status = screen.getByRole('switch', { name: '상태 자동 변경' })

  await user.click(link)
  await waitFor(() => expect(link).toHaveAttribute('aria-disabled', 'true'))
  expect(status).toHaveAttribute('aria-disabled', 'true')
  // 저장 중 연타 — 같은 스위치와 다른 스위치 모두 무시한다.
  await user.click(link)
  await user.click(status)
  expect(bodies).toEqual([{ autoLink: false }])

  release()
  await waitFor(() => expect(link).not.toHaveAttribute('aria-disabled'))
  expect(link).not.toBeChecked()
  expect(bodies).toEqual([{ autoLink: false }])
})

test('켜고 끌 때 성공 토스트를 띄운다', async () => {
  const { user } = open()
  const link = await screen.findByRole('switch', { name: '이슈 자동 연결' })
  await user.click(link)
  expect(await screen.findByText('이슈 자동 연결을 껐습니다')).toBeInTheDocument()

  await user.click(screen.getByRole('switch', { name: '상태 자동 변경' }))
  expect(await screen.findByText('상태 자동 변경을 켰습니다')).toBeInTheDocument()
})
