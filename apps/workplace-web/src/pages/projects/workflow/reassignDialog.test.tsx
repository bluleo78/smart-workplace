// 담당 바꾸기 창(WP-2242) — 후보(역할 구성원)·지금 담당 처음 체크·바꾸기 비활성·요청 본문·STALE·후보 없음 안내.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { ReassignDialog } from './ReassignDialog'

const API = '/api/v1'
const member = (userId: number, name: string, kind: 'HUMAN' | 'AGENT' = 'HUMAN') => ({ userId, username: name, name, kind, role: 'MEMBER', createdAt: null })
const members = [member(1, '김'), member(2, '박'), member(3, '개발봇', 'AGENT'), member(4, '역할밖')]
const model = {
  schema: 's', shared: [], nodes: [], start: [], layout: [],
  roles: [{ key: 'dev', name: '개발자', memberUsernames: ['김', '박', '개발봇'] }],
}
const cur = [{ id: 1, username: '김', name: '김', kind: 'HUMAN' as const }]

function setup(opts: { memberList?: object[]; status?: number; body?: object; assignees?: typeof cur; roleUsernames?: string[] } = {}) {
  const posts: Record<string, unknown>[] = []
  const onDone = vi.fn()
  const m = opts.roleUsernames ? { ...model, roles: [{ key: 'dev', name: '개발자', memberUsernames: opts.roleUsernames }] } : model
  const r = renderScreen(
    <ReassignDialog open onOpenChange={() => {}} issueId={7} projectKey="WP" revision={4}
      node={{ key: 'impl', name: '구현', roleKey: 'dev' }} model={m as never} currentAssignees={opts.assignees ?? cur} onDone={onDone} />,
    {
      handlers: [
        http.get(`${API}/projects/WP/members`, () => HttpResponse.json(opts.memberList ?? members)),
        http.post(`${API}/issues/7/workflow/reassign`, async ({ request }) => {
          posts.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(opts.body ?? {}, { status: opts.status ?? 200 })
        }),
      ],
    },
  )
  return { ...r, posts, onDone }
}

describe('담당 바꾸기 창', () => {
  test('title_subtitle_candidatesOnlyRoleMembers_currentChecked', async () => {
    setup()
    expect(await screen.findByText('담당 바꾸기', { selector: '[data-slot="dialog-title"]' })).toBeInTheDocument()
    expect(screen.getByText('구현 · 개발자 역할')).toBeInTheDocument()
    const kim = await screen.findByRole('checkbox', { name: '김' })
    expect(kim).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '박' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: '개발봇' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '역할밖' })).not.toBeInTheDocument()
    expect(screen.getByText('지금 담당')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
  })

  test('pickOther_sendsBody_toastClose', async () => {
    const { user, posts, onDone } = setup()
    await user.click(await screen.findByRole('checkbox', { name: '김' }))
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled() // 아무도 안 고름
    await user.click(screen.getByRole('checkbox', { name: '박' }))
    await user.type(screen.getByRole('textbox', { name: '남길 말' }), '휴가')
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [2], comment: '휴가' }]))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  test('stale_409_callsOnDone', async () => {
    const { user, onDone } = setup({ status: 409, body: { errors: { code: 'WORKFLOW_STALE' }, message: 'x' } })
    await user.click(await screen.findByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  test('otherError_staysOpenWithAlert', async () => {
    const { user, onDone } = setup({ status: 422, body: { code: 'WORKFLOW_ASSIGNEE_UNCHANGED', message: '지금과 같아요' } })
    await user.click(await screen.findByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('지금과 같아요')
    expect(onDone).not.toHaveBeenCalled()
  })

  test('currentAssigneeLeftRole_notPreCheckedNorSent', async () => {
    const left = [...cur, { id: 4, username: '역할밖', name: '역할밖', kind: 'HUMAN' as const }]
    const { user, posts } = setup({ assignees: left })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    // 역할 밖 사람은 후보가 아니라 체크 대상이 아니고, 지금과 다른 집합이라 바꾸기는 켜진다.
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [1] }]))
  })

  test('onlyCurrentCandidate_showsGuideAndLink', async () => {
    setup({ roleUsernames: ['김'] })
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없어요. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '워크플로우 열기' })).toHaveAttribute('href', '/projects/WP/workflow')
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
  })
})
