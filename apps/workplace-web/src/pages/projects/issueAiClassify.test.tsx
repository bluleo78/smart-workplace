// 이슈 AI 분류 제안(생성 대화상자·편집 속성 레일) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 제목 유무에 따른 버튼 활성, 제안 요청 payload, 제안이 폼(유형·우선순위)에 채워져 생성 payload 로 실리는 것,
// 편집 화면에서 우선순위·유형·라벨 3건을 적용하고 통합 토스트 1개만 띄우는 것(#578), 실패 토스트 뒤 폼 유지는
// 브라우저 없이 판정되므로 e2e/pages/issues/issue-ai-classify.spec.ts 에서 옮겼다(그 spec 은 지웠다).
// 이슈 목록·상세 화면 배선은 각 화면 spec 의 @wiring 이 지킨다. 적용 결과 → 토스트 문구 규칙은 lib/aiClassifyResult.test.ts 몫이다.
// 제안 유형이 상위를 풀 때 유형 PATCH 를 스킵하고 토스트에 이유를 덧붙이는지(WP-2097)는 편집 속성 레일 테스트가 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'

import { renderCreateDialog as renderCreateDialogWithButton } from '@/test/kits/projects/issueCreateDialogScreen'
import { projectSwitchApi } from '@/test/kits/projects/issueCreateProjectSwitch'
import { openIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { makeEpicType, systemTypes } from '../../../e2e/factories/issueType.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { IssueCreateDialog } from './components/IssueCreateDialog'

const KEY = 'TEST'
const LABELS = [
  { id: 1, name: 'backend', colorToken: 'violet' },
  { id: 2, name: 'bug', colorToken: 'red' },
]
const SUGGESTION = { type: 'BUG', priority: 'HIGH', labels: ['backend'], reason: '500 오류 + 사용자 직접 영향 → HIGH, 버그 유형' }
// 상위를 풀는 유형 제안(WP-2097) — 옛 유형과 무관하게 제안 유형이 EPIC 이면 서버가 상위 연결을 풀어 준다.
const EPIC_SUGGESTION = { ...SUGGESTION, type: 'EPIC' }
const BUG_TYPE_ID = systemTypes().find((t) => t.name === 'BUG')!.id

/** 프로젝트 하위 조회 — 유형·라벨은 값, 나머지(멤버·컴포넌트 등)는 빈 목록. */
const projectMetaHandlers = [
  http.get(`/api/v1/projects/${KEY}/types`, () => HttpResponse.json(systemTypes())),
  http.get(`/api/v1/projects/${KEY}/labels`, () => HttpResponse.json(LABELS)),
]

/** AI 연동이 꺼졌을 때의 서버 응답(WP-1640) — 409 + errors.code=AI_DISABLED + 화면에 보일 문구. */
const AI_DISABLED_BODY = {
  status: 409,
  message: 'AI 연동이 꺼져 있어 분류를 제안할 수 없어요.',
  errors: { code: 'AI_DISABLED' },
}

/** AI 분류 엔드포인트 — 요청 본문을 모은다. status 가 있으면 그 상태(본문 errorBody, 없으면 문구 없는 본문)로 실패한다. suggestion 을 넘기면 그 제안을 돌려준다. */
function classifyHandler(bodies: unknown[], status?: number, errorBody?: object, suggestion: object = SUGGESTION) {
  return http.post(`/api/v1/projects/${KEY}/issues/ai-classify`, async ({ request }) => {
    bodies.push(await request.json())
    return status
      ? HttpResponse.json(errorBody ?? { error: 'issue_classify_failed' }, { status })
      : HttpResponse.json(suggestion)
  })
}

/** 생성 대화상자만 띄운다. 생성 POST 본문은 creates 에 모은다. */
function renderCreateDialog(classifyStatus?: number, classifyErrorBody?: object) {
  const classifies: unknown[] = []
  const creates: Record<string, unknown>[] = []
  const onOpenChange = vi.fn()
  const view = renderScreen(<IssueCreateDialog projectKey={KEY} open onOpenChange={onOpenChange} />, {
    path: `/projects/${KEY}`,
    handlers: [
      ...projectMetaHandlers,
      classifyHandler(classifies, classifyStatus, classifyErrorBody),
      http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject({ key: KEY, type: 'TEAM' }))),
      http.get(`/api/v1/projects/${KEY}/:sub`, () => HttpResponse.json([])),
      http.post(`/api/v1/projects/${KEY}/issues`, async ({ request }) => {
        creates.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(createIssue({ projectKey: KEY, title: '로그인 버튼 클릭 시 500 오류' }))
      }),
    ],
  })
  return { ...view, classifies, creates, onOpenChange }
}

test('생성 대화상자 — 제목이 있어야 AI 제안이 켜지고, 제안이 유형·우선순위를 채워 생성 payload 로 실린다', async () => {
  const { user, classifies, creates, onOpenChange } = renderCreateDialog()
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  // 제목 아래 칸은 첫 페인트 뒤에 그려진다(WP-2531) — AI 제안 버튼이 나타날 때까지 기다린다.
  const aiBtn = await within(dialog).findByTestId('ai-classify-btn')
  expect(aiBtn).toBeDisabled()

  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('로그인 버튼 클릭 시 500 오류')
  expect(aiBtn).toBeEnabled()
  await user.click(aiBtn)

  // 제안 요청 payload — 지금 폼의 제목·본문.
  await waitFor(() => expect(classifies).toEqual([{ title: '로그인 버튼 클릭 시 500 오류', body: '' }]))
  // 이유 서브텍스트와 채워진 우선순위.
  expect(await within(dialog).findByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
  expect(dialog.querySelector('#issue-priority')).toHaveTextContent('높음')

  // 제안은 덮어쓰기일 뿐 — 사용자가 우선순위를 다시 고를 수 있고, 생성하면 제안된 유형(BUG)과 고른 우선순위가 실린다.
  await user.click(dialog.querySelector('#issue-priority')!)
  // ByRole 의 문자열 이름은 전체 일치라 「매우 낮음」(WP-886)과 섞이지 않는다.
  await user.click(await screen.findByRole('option', { name: '낮음' }))
  expect(dialog.querySelector('#issue-priority')).toHaveTextContent('낮음')
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  await waitFor(() => expect(creates).toHaveLength(1))
  expect(creates[0]).toMatchObject({ title: '로그인 버튼 클릭 시 500 오류', typeId: BUG_TYPE_ID, priority: 'LOW' })
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
})

// WP-2729: 제목이 없어 비활성인 동안 사유 안내가 뜨고, 단추 aria-describedby 가 그 안내를 가리킨다(WP-2598 방식).
test('제목이 없으면 비활성 사유 안내가 뜨고, 제목을 채우면 사라진다', async () => {
  const { user } = renderCreateDialog()
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  const btn = await within(dialog).findByTestId('ai-classify-btn')
  expect(btn).toBeDisabled()
  const hint = await within(dialog).findByTestId('ai-classify-disabled-reason')
  expect(hint).toHaveTextContent('제목을 입력하면 제안을 받을 수 있습니다')
  // 보이는 안내 id 만 잇는다 — 안내가 없으면 속성 자체가 빠진다(WP-2598 규약).
  expect(btn.getAttribute('aria-describedby')).toBe(hint.id)
  // 제목을 채우면 안내가 사라지고 aria-describedby 속성도 제거된다.
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('제목')
  expect(within(dialog).queryByTestId('ai-classify-disabled-reason')).not.toBeInTheDocument()
  expect(btn).not.toHaveAttribute('aria-describedby')
  // 제안을 받은 뒤 제목을 지워도 안내와 reason 서브텍스트가 겹쳐 뜨지 않는다(WP-2729) —
  // 제목을 비우면 이유도 지워지므로 새 제목을 넣어도 옛 이유가 다시 뜨지 않는다(WP-2771).
  await user.click(btn)
  expect(await within(dialog).findByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
  await user.clear(within(dialog).getByLabelText(/^제목/))
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
  const hintAgain = within(dialog).getByTestId('ai-classify-disabled-reason')
  expect(hintAgain).toHaveTextContent('제목을 입력하면 제안을 받을 수 있습니다')
  expect(btn.getAttribute('aria-describedby')).toBe(hintAgain.id)
  // 새 제목을 넣어도 옛 제목 기준 이유는 되살아나지 않는다(WP-2771).
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('새 제목')
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
})

test('제안을 받은 뒤 제목을 비우지 않고 고치면 이유가 그대로 남는다', async () => {
  const { user } = renderCreateDialog()
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('로그인 버튼 클릭 시 500 오류')
  await user.click(within(dialog).getByTestId('ai-classify-btn'))
  expect(await within(dialog).findByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
  // 제목 끝에 글자를 더해도 비지 않았으므로 이유는 유지된다.
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('!')
  expect(within(dialog).getByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
  // 공백만 남기면 빈 제목으로 보고 이유를 지운다.
  await user.clear(within(dialog).getByLabelText(/^제목/))
  await user.paste('   ')
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
})

// WP-2771: 요청을 보낸 뒤 응답이 오기 전에 제목을 비우면, 늦게 온 응답이 옛 제목 기준 이유를 되살려 새 제목 아래에 띄우지 않는다.
// 응답 전에 새 제목까지 채운 경우도 같다 — 응답 시점의 제목이 비었는지가 아니라 그사이 비운 적이 있는지를 본다.
async function expectLateResponseDoesNotRestoreReason(newTitleBeforeRelease: boolean) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { user } = renderScreen(<IssueCreateDialog projectKey={KEY} open onOpenChange={vi.fn()} />, {
    path: `/projects/${KEY}`,
    handlers: [
      ...projectMetaHandlers,
      http.post(`/api/v1/projects/${KEY}/issues/ai-classify`, async () => {
        await gate
        return HttpResponse.json(SUGGESTION)
      }),
      http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject({ key: KEY, type: 'TEAM' }))),
      http.get(`/api/v1/projects/${KEY}/:sub`, () => HttpResponse.json([])),
    ],
  })
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  const title = within(dialog).getByLabelText(/^제목/)
  await user.click(title)
  await user.paste('로그인 버튼 클릭 시 500 오류')
  await user.click(await within(dialog).findByTestId('ai-classify-btn'))
  // 응답을 잡아 둔 채 제목을 비우고(필요하면 새 제목까지 채운 뒤) 풀어 준다.
  await user.clear(title)
  if (newTitleBeforeRelease) await user.paste('다른 제목')
  release()
  // 우선순위 제안은 그대로 적용된다 — 응답이 처리된 뒤에 아래를 단언한다.
  await waitFor(() => expect(dialog.querySelector('#issue-priority')).toHaveTextContent('높음'))
  if (!newTitleBeforeRelease) {
    await user.click(title)
    await user.paste('다른 제목')
  }
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
}

test('제안 응답이 제목을 비운 뒤에 도착해도 새 제목 아래에 옛 이유가 뜨지 않는다', async () => {
  await expectLateResponseDoesNotRestoreReason(false)
})

test('제안 응답을 기다리는 중 제목을 비우고 새 제목까지 넣어도 옛 이유가 뜨지 않는다', async () => {
  await expectLateResponseDoesNotRestoreReason(true)
})

test('생성 대화상자 — AI 제안이 실패하면 오류 토스트를 띄우고 폼은 그대로 열려 있다', async () => {
  const { user, onOpenChange } = renderCreateDialog(502)
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('제목')
  await user.click(within(dialog).getByTestId('ai-classify-btn'))
  expect(await screen.findByText('AI 제안을 받지 못했습니다')).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(within(dialog).getByLabelText(/^제목/)).toHaveValue('제목')
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
  expect(onOpenChange).not.toHaveBeenCalled()
})

test('생성 대화상자 — AI 연동이 꺼져 있으면(409 AI_DISABLED) 서버 문구를 토스트로 보인다', async () => {
  const { user } = renderCreateDialog(409, AI_DISABLED_BODY)
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('제목')
  await user.click(within(dialog).getByTestId('ai-classify-btn'))
  expect(await screen.findByText('AI 연동이 꺼져 있어 분류를 제안할 수 없어요.')).toBeInTheDocument()
  expect(screen.queryByText('AI 제안을 받지 못했습니다')).not.toBeInTheDocument()
})

test('편집 속성 레일 — AI 연동이 꺼져 있으면(409 AI_DISABLED) 서버 문구를 토스트로 보이고 아무것도 바꾸지 않는다', async () => {
  const detail = createIssueDetail({
    summary: createIssue({ projectKey: KEY, number: 1, title: '기존 이슈 제목', priority: 'LOW' }),
    body: '기존 본문',
  })
  const writes: string[] = []
  const { user } = await openIssueDetailScreen({
    key: KEY,
    number: 1,
    detail,
    project: { type: 'TEAM' },
    handlers: [
      classifyHandler([], 409, AI_DISABLED_BODY),
      http.patch(`/api/v1/projects/${KEY}/issues/1`, ({ request }) => {
        writes.push(request.url)
        return HttpResponse.json(detail)
      }),
      ...projectMetaHandlers,
    ],
  })
  await user.click(await screen.findByTestId('ai-classify-btn'))
  expect(await screen.findByText('AI 연동이 꺼져 있어 분류를 제안할 수 없어요.')).toBeInTheDocument()
  expect(screen.queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
  expect(writes).toEqual([])
})

// WP-2729: 편집 속성 레일(공용 컴포넌트 두 번째 진입점) — 제목이 있는 동안에는 안내가 없다.
test('편집 속성 레일 — 제목이 있으면 비활성 사유 안내가 뜨지 않는다', async () => {
  const detail = createIssueDetail({
    summary: createIssue({ projectKey: KEY, number: 1, title: '기존 이슈 제목', priority: 'LOW' }),
    body: '기존 본문',
  })
  await openIssueDetailScreen({
    key: KEY,
    number: 1,
    detail,
    project: { type: 'TEAM' },
    handlers: [...projectMetaHandlers],
  })
  // 단추가 그려진 뒤에 판정한다 — 레일이 아직 안 그려져 있으면 안내 없는 것으로 통과해 버린다.
  const btn = await screen.findByTestId('ai-classify-btn')
  expect(btn).toBeEnabled() // 제목이 있어 활성이다 — 비활성 사유 안내가 뜰 일이 없다.
  expect(screen.queryByTestId('ai-classify-disabled-reason')).not.toBeInTheDocument()
  expect(btn).not.toHaveAttribute('aria-describedby')
})

test('편집 속성 레일 — 제안의 우선순위·유형·라벨을 각각 적용하고 토스트는 통합 1개만 띄운다(#578)', async () => {
  const detail = createIssueDetail({
    summary: createIssue({ projectKey: KEY, number: 1, title: '기존 이슈 제목', priority: 'LOW' }),
    body: '기존 본문',
  })
  const classifies: unknown[] = []
  const writes: { method: string; path: string; body: unknown }[] = []
  const record = async ({ request }: { request: Request }) => {
    writes.push({ method: request.method, path: new URL(request.url).pathname, body: await request.json() })
    return HttpResponse.json(detail)
  }
  // 속성 레일의 제안 적용은 상세 화면(우선순위·유형·라벨 칸과 통합 토스트)에서 이어져 — 이슈 상세 화면만 AI 비서 공급자와 함께 띄운다(WP-1002).
  const { user } = await openIssueDetailScreen({
    key: KEY,
    number: 1,
    detail,
    project: { type: 'TEAM' },
    handlers: [
      classifyHandler(classifies),
      http.patch(`/api/v1/projects/${KEY}/issues/1`, record),
      http.patch(`/api/v1/projects/${KEY}/issues/1/type`, record),
      http.patch(`/api/v1/projects/${KEY}/issues/1/labels`, async ({ request }) => {
        writes.push({ method: 'PATCH', path: new URL(request.url).pathname, body: await request.json() })
        return HttpResponse.json([{ id: 1, name: 'backend', colorToken: 'violet' }])
      }),
      ...projectMetaHandlers,
    ],
  })
  const aiBtn = await screen.findByTestId('ai-classify-btn')
  expect(aiBtn).toBeEnabled()
  await user.click(aiBtn)

  expect(await screen.findByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
  expect(classifies).toEqual([{ title: '기존 이슈 제목', body: '기존 본문' }])
  // 처리: 우선순위 PATCH·유형 PATCH(이름 → id)·라벨 PATCH(이름 → id, 제안 라벨만 add — 현재 라벨을 합쳐 교체하지 않는다, WP-2642).
  expect(writes).toEqual(
    expect.arrayContaining([
      { method: 'PATCH', path: `/api/v1/projects/${KEY}/issues/1`, body: { priority: 'HIGH' } },
      { method: 'PATCH', path: `/api/v1/projects/${KEY}/issues/1/type`, body: { typeId: BUG_TYPE_ID } },
      { method: 'PATCH', path: `/api/v1/projects/${KEY}/issues/1/labels`, body: { add: [1], remove: [] } },
    ]),
  )
  // 출력: 통합 토스트 1개 — 개별 성공 토스트는 쌓이지 않는다.
  expect(await screen.findByText('AI 제안을 적용했습니다')).toBeInTheDocument()
  for (const text of ['유형을 변경했습니다', '라벨을 저장했습니다', '이슈 필드가 업데이트되었습니다']) {
    expect(screen.queryByText(text)).not.toBeInTheDocument()
  }
  expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1)
})

/**
 * 상위가 있는 이슈 상세를 열고 분류 제안을 적용한다 — 쓰기 요청 본문을 writes 에 모은다.
 * suggestion 을 넘기면 그 제안(유형)으로 분류 응답을 돌려준다. 이유 서브텍스트가 채워질 때까지
 * 기다려 통합 토스트까지 끝난 상태를 만든다(WP-2097).
 * failWrites 를 주면 우선순위·라벨 쓰기도 500 으로 돌려줘 적용 성공이 하나도 없게 한다(WP-2097 리뷰 후속 ③).
 */
async function classifyOnIssueWithParent(suggestion: object, opts?: { failWrites?: boolean }) {
  const detail = createIssueDetail({
    summary: createIssue({
      projectKey: KEY,
      number: 1,
      title: '기존 이슈 제목',
      priority: 'LOW',
      parent: { number: 5, title: '결제 개편 에픽', type: makeEpicType() },
    }),
    body: '기존 본문',
  })
  const writes: { method: string; path: string; body: unknown }[] = []
  // 요청 본문 기록은 네 핸들러가 한 곳에서만 — 갈래는 응답만 다르다(failWrites: 적용 0건 만들기).
  const pushWrite = async ({ request }: { request: Request }) => {
    writes.push({ method: request.method, path: new URL(request.url).pathname, body: await request.json() })
  }
  const record = async (ctx: { request: Request }) => {
    await pushWrite(ctx)
    return HttpResponse.json(detail)
  }
  const failWrite = async (ctx: { request: Request }) => {
    await pushWrite(ctx)
    return HttpResponse.json({ message: '적용 실패' }, { status: 500 })
  }
  const labelsOk = async (ctx: { request: Request }) => {
    await pushWrite(ctx)
    return HttpResponse.json([{ id: 1, name: 'backend', colorToken: 'violet' }])
  }
  const { user } = await openIssueDetailScreen({
    key: KEY,
    number: 1,
    detail,
    project: { type: 'TEAM' },
    handlers: [
      classifyHandler([], undefined, undefined, suggestion),
      http.patch(`/api/v1/projects/${KEY}/issues/1`, opts?.failWrites ? failWrite : record),
      http.patch(`/api/v1/projects/${KEY}/issues/1/type`, record),
      http.patch(`/api/v1/projects/${KEY}/issues/1/labels`, opts?.failWrites ? failWrite : labelsOk),
      ...projectMetaHandlers,
    ],
  })
  await user.click(await screen.findByTestId('ai-classify-btn'))
  expect(await screen.findByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
  return { writes }
}

test('편집 속성 레일 — 제안 유형이 상위를 풀면 유형 PATCH 를 보내지 않고 토스트에 이유를 덧붙인다(WP-2097)', async () => {
  const { writes } = await classifyOnIssueWithParent(EPIC_SUGGESTION)

  // 유형 PATCH 는 한 번도 나가지 않는다 — 상위를 풀 유형(→ EPIC)이라 서버에 상위 해제를 묻지 않고 아예 보내지 않는다.
  expect(writes.filter((w) => w.path.endsWith('/type'))).toEqual([])
  // 우선순위·라벨 제안은 그래도 적용된다(Review Focus 5).
  expect(writes).toEqual(
    expect.arrayContaining([
      { method: 'PATCH', path: `/api/v1/projects/${KEY}/issues/1`, body: { priority: 'HIGH' } },
      { method: 'PATCH', path: `/api/v1/projects/${KEY}/issues/1/labels`, body: { add: [1], remove: [] } },
    ]),
  )
  // 출력: 통합 토스트 1개에 스킵 이유가 덧붙는다.
  expect(
    await screen.findByText('AI 제안을 적용했습니다 — 상위 연결 때문에 유형은 적용하지 않음'),
  ).toBeInTheDocument()
  expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1)
})

test('편집 속성 레일 — 상위가 있어도 유형이 상위를 풀지 않으면 유형도 그대로 적용된다(WP-2097)', async () => {
  const { writes } = await classifyOnIssueWithParent(SUGGESTION)

  // TASK → BUG 는 상위를 풀지 않는다 — 유형 PATCH 도 기존처럼 나간다.
  expect(writes).toEqual(
    expect.arrayContaining([
      { method: 'PATCH', path: `/api/v1/projects/${KEY}/issues/1/type`, body: { typeId: BUG_TYPE_ID } },
    ]),
  )
  expect(await screen.findByText('AI 제안을 적용했습니다')).toBeInTheDocument()
  expect(screen.queryByText(/상위 연결 때문에/)).not.toBeInTheDocument()
})

test('편집 속성 레일 — 적용된 제안이 하나도 없어도 유형 스킵 사실은 토스트로 알린다(WP-2097 리뷰 후속 ③)', async () => {
  const { writes } = await classifyOnIssueWithParent(EPIC_SUGGESTION, { failWrites: true })

  // 유형 PATCH 는 스킵, 우선순위·라벨 쓰기는 실패 — 통합 토스트 문구를 만들 성공이 하나도 없다.
  expect(writes.filter((w) => w.path.endsWith('/type'))).toEqual([])
  expect(writes.filter((w) => w.path.endsWith('/issues/1'))).toHaveLength(1)
  expect(writes.filter((w) => w.path.endsWith('/labels'))).toHaveLength(1)

  // 그래도 건너뛴 사실은 무음으로 지나가지 않고 토스트로 보인다(WP-2097 리뷰 후속 ③).
  expect(await screen.findByText('상위 연결 때문에 유형은 적용하지 않음')).toBeInTheDocument()
  expect(screen.queryByText('AI 제안을 적용했습니다')).not.toBeInTheDocument()
  // 이유 서브텍스트는 그대로 채워져 있다 — 왜 건너뛰었는지도 함께 보인다.
  expect(screen.getByTestId('ai-classify-reason')).toHaveTextContent('500 오류')
})

/** 프로젝트 하나의 하위 조회 핸들러 — 유형·라벨은 값, 나머지(멤버·컴포넌트 등)는 빈 목록. */
function projectHandlers(key: string, types: ReturnType<typeof systemTypes>) {
  return [
    http.get(`/api/v1/projects/${key}/types`, () => HttpResponse.json(types)),
    http.get(`/api/v1/projects/${key}/labels`, () => HttpResponse.json(LABELS)),
    http.get(`/api/v1/projects/${key}`, () => HttpResponse.json(createProject({ key, type: 'TEAM' }))),
    http.get(`/api/v1/projects/${key}/:sub`, () => HttpResponse.json([])),
  ]
}

/** 대화상자의 projectKey 를 버튼으로 바꿀 수 있는 하네스 — renderScreen 의 rerender 는 공급자를 떨구므로 상태를 안에서 쥔다. */
function ProjectSwitchHarness() {
  const [key, setKey] = useState(KEY)
  return (
    <>
      <button type="button" onClick={() => setKey('OTHER')}>프로젝트 바꾸기</button>
      <button type="button" onClick={() => setKey(KEY)}>원래 프로젝트로</button>
      <IssueCreateDialog projectKey={key} open onOpenChange={() => {}} />
    </>
  )
}

// WP-2780: 「AI 제안 받기」 응답이 오기 전에 창 안에서 프로젝트를 바꾸면, 늦게 온 응답(옛 프로젝트 기준 유형·우선순위·이유)이
// 새 프로젝트 폼에 그대로 적용되던 결함. 늦은 응답은 버려져야 하고 새 프로젝트 폼은 기본값 그대로여야 한다.
test('생성 대화상자 — AI 제안 응답 전에 프로젝트를 바꾸면 늦게 온 응답은 새 프로젝트 폼에 적용되지 않는다(WP-2780)', async () => {
  // OTHER 의 유형은 TEST 와 이름은 같고 id 만 다르다(+1000) — 옛 프로젝트 목록으로 맞춘 값이 새 폼에 들어가면 id 로 드러난다.
  const otherTypes = systemTypes().map((t) => ({ ...t, id: t.id + 1000 }))
  const otherTaskId = otherTypes.find((t) => t.name === 'TASK')!.id
  // 테스트가 쥐고 있다가 푸는 문 — 분류 요청이 서버에 닿은 뒤에도 응답을 늦춘다.
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let arrived!: () => void
  const requestArrived = new Promise<void>((resolve) => { arrived = resolve })
  let otherTypesServed!: () => void
  const otherTypesLoaded = new Promise<void>((resolve) => { otherTypesServed = resolve })
  const creates: Record<string, unknown>[] = []

  const { user } = renderScreen(<ProjectSwitchHarness />, {
    path: `/projects/${KEY}`,
    handlers: [
      http.post(`/api/v1/projects/${KEY}/issues/ai-classify`, async () => {
        arrived()
        await gate
        return HttpResponse.json({ type: 'BUG', priority: 'HIGH', labels: [], reason: 'X 프로젝트 제안' })
      }),
      ...projectHandlers(KEY, systemTypes()),
      // OTHER 유형 목록을 내준 시점을 알린다 — 새 폼 기본값(TASK)이 채워질 때를 가늠하는 기준.
      http.get('/api/v1/projects/OTHER/types', () => {
        otherTypesServed()
        return HttpResponse.json(otherTypes)
      }),
      ...projectHandlers('OTHER', otherTypes),
      http.post('/api/v1/projects/OTHER/issues', async ({ request }) => {
        creates.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(createIssue({ projectKey: 'OTHER', title: '제목' }))
      }),
    ],
  })
  const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  const aiBtn = await within(dialog).findByTestId('ai-classify-btn')
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('제목')
  await user.click(aiBtn)
  // 분류 요청이 서버에 닿았지만 응답은 아직 — 이 사이에 프로젝트를 바꾼다.
  await requestArrived
  // 모달이 바깥을 inert 로 막아 접근성 트리·포인터 클릭이 닿지 않는다 — 하네스 단추는 글자로 찾아 직접 클릭 이벤트를 보낸다.
  fireEvent.click(screen.getByText('프로젝트 바꾸기'))
  // OTHER 유형 목록이 와서 폼 기본값(TASK)을 채울 때까지 — 유형 칸이 「태스크」로 보인다.
  await otherTypesLoaded
  await waitFor(() => expect(dialog.querySelector('#issue-type')).toHaveTextContent('태스크'))

  // 이제 옛 프로젝트의 응답을 푼다 — 요청이 끝나 버튼이 다시 활성(분석 중 해제)이 될 때까지 기다린다.
  release()
  await waitFor(() => expect(within(dialog).getByTestId('ai-classify-btn')).toBeEnabled())

  // 늦은 응답은 새 폼에 들어가지 않는다 — 이유 없음, 우선순위는 기본 MID(보통).
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
  expect(dialog.querySelector('#issue-priority')).toHaveTextContent('보통')
  // 만든 payload 도 OTHER 의 TASK id + MID — TEST 목록 기준 값(BUG·HIGH)이 실리지 않는다.
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  await waitFor(() => expect(creates).toHaveLength(1))
  expect(creates[0]).toMatchObject({ typeId: otherTaskId, priority: 'MID' })
})

// WP-2783: 쥐고 있던 AI 제안 응답이 폼 초기화(닫았다 다시 열기·프로젝트 왕복) 뒤에 늦게 도착해도 새 폼에 들어가지 않는지 보는 두 테스트의 공용 도우미.

/** 분류 응답을 쥐고 있다가 release 로 푸는 핸들러 — requests() 는 지금까지 들어온 요청 수. */
function gatedClassifyHandler(projectKey: string) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let count = 0
  const handler = http.post(`/api/v1/projects/${projectKey}/issues/ai-classify`, async () => {
    count += 1
    await gate
    return HttpResponse.json(SUGGESTION)
  })
  return { handler, release, requests: () => count }
}

type Gated = ReturnType<typeof gatedClassifyHandler>
type User = ReturnType<typeof renderScreen>['user']

/** 제목을 쓰고 AI 제안 단추를 눌러, 응답을 쥔 채 요청이 서버(핸들러)에 닿을 때까지 기다린다. */
async function typeTitleAndRequestClassify(user: User, dialog: HTMLElement, gated: Gated) {
  // 제목 아래 칸은 첫 페인트 뒤에 그려진다(WP-2531) — AI 제안 버튼이 나타날 때까지 기다린다.
  await within(dialog).findByTestId('ai-classify-btn')
  await typeTitle(user, dialog)
  await user.click(within(dialog).getByTestId('ai-classify-btn'))
  await waitFor(() => expect(gated.requests()).toBe(1))
}

/** 제목 칸에 값을 붙여 넣는다 — 키 하나하나가 상관없다. */
async function typeTitle(user: User, dialog: HTMLElement) {
  await user.click(within(dialog).getByLabelText(/^제목/))
  await user.paste('로그인 버튼 클릭 시 500 오류')
}

/** 쥐고 있던 옛 응답을 풀고 처리될 틈을 준 뒤, 폼에 아무것도 들어가지 않았는지 본다(이유 문구 없음·우선순위 기본값 그대로). */
async function releaseAndExpectIgnored(gated: Gated, dialog: HTMLElement) {
  gated.release()
  // 부재 확인이라 응답이 처리될 틈을 준다(조건으로 기다릴 양성 신호가 없다).
  await new Promise((resolve) => setTimeout(resolve, 300))
  // 응답이 적용됐다면 이유 문구가 보이고 우선순위가 HIGH 로 바뀐다 — 둘 다 단언한다.
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
  expect(dialog.querySelector('#issue-priority')).toHaveTextContent('보통')
}

// WP-2783: 응답을 기다리는 중 창을 닫고 같은 프로젝트로 다시 열면, 늦게 온 옛 응답이 새 빈 폼에 들어가지 않는다.
// 사용자가 하듯 Esc → 「버리기」로 닫고 「+ 새 이슈」로 다시 연다(키트 renderCreateDialog 의 열기/닫기 배선).
test('생성 대화상자 — AI 제안 응답을 기다리다 닫고 같은 프로젝트로 다시 열면 늦게 온 응답이 새 폼에 들어가지 않는다(WP-2783)', async () => {
  const gated = gatedClassifyHandler(KEY)
  const { user } = renderCreateDialogWithButton(KEY, [gated.handler])
  const openButton = await screen.findByRole('button', { name: '+ 새 이슈' }, { timeout: SCREEN_LOAD_TIMEOUT })
  await user.click(openButton)
  const dialog = await screen.findByRole('dialog', { name: '새 이슈' })
  await typeTitleAndRequestClassify(user, dialog, gated)

  // 응답이 오기 전에 닫았다가(제목이 있어 버림 확인이 뜬다) 같은 프로젝트로 다시 연다.
  await user.keyboard('{Escape}')
  await user.click(await screen.findByTestId('issue-create-discard-confirm'))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await user.click(openButton)
  const reopened = await screen.findByRole('dialog', { name: '새 이슈' })
  await within(reopened).findByTestId('ai-classify-btn')
  // 다시 열면 제목이 비어 단추가 비활성이다 — 제목을 다시 써서, 옛 요청의 「분석 중」 잠금이 남지 않았는지(classify.reset) 의미 있게 본다.
  await typeTitle(user, reopened)
  expect(within(reopened).getByTestId('ai-classify-btn')).toBeEnabled()

  // 옛 응답이 이제 도착한다 — 새 폼에는 아무것도 들어가지 않아야 한다.
  await releaseAndExpectIgnored(gated, reopened)
})

// WP-2783: 응답을 기다리는 중 프로젝트를 바꿨다 되돌려도(A→B→A) 옛 응답이 새 폼에 들어가지 않는다 — 키 비교로는 왕복을 못 잡는다.
// 프로젝트 고르기 칸이 있는 창(selectProject)에서 사용자가 하듯 알파 → 베타 → 알파로 고른다.
test('생성 대화상자 — AI 제안 응답을 기다리다 프로젝트를 바꿨다 되돌려도 늦게 온 응답이 새 폼에 들어가지 않는다(WP-2783)', async () => {
  const gated = gatedClassifyHandler('ALPHA')
  const api = projectSwitchApi()
  const { user } = renderScreen(<IssueCreateDialog projectKey="" selectProject open onOpenChange={() => {}} />, {
    handlers: [gated.handler, ...api.handlers],
  })
  const title = await screen.findByLabelText(/제목/, {}, { timeout: SCREEN_LOAD_TIMEOUT })
  const dialog = title.closest<HTMLElement>('[role="dialog"]')!
  const field = () => within(dialog).getByRole('combobox', { name: '프로젝트' })
  const pickProject = async (name: string) => {
    await user.click(field())
    await user.click(await screen.findByRole('option', { name }))
    await waitFor(() => expect(field()).toHaveTextContent(name))
  }
  expect(field()).toHaveTextContent('알파 팀')
  await typeTitleAndRequestClassify(user, dialog, gated)

  // 응답이 오기 전에 프로젝트를 베타로 바꿨다가 알파로 되돌린다.
  await pickProject('베타 팀')
  await pickProject('알파 팀')
  // 프로젝트를 바꿔도 제목은 남는다 — 옛 요청의 「분석 중」 잠금이 남지 않고 단추가 다시 활성이다(classify.reset).
  expect(within(dialog).getByLabelText(/^제목/)).toHaveValue('로그인 버튼 클릭 시 500 오류')
  expect(within(dialog).getByTestId('ai-classify-btn')).toBeEnabled()

  // 옛 응답이 이제 도착한다 — 프로젝트 변경 초기화는 제목·본문을 남기므로 적용됐다면 눈에 보인다.
  await releaseAndExpectIgnored(gated, dialog)
})

/**
 * 늦게 응답하는 AI 제안 핸들러 + 하네스 렌더 — 요청이 서버에 닿은 뒤에도 release 를 부를 때까지 응답을 쥔다.
 * startClassify 는 제목을 넣고 「AI 제안 받기」를 눌러 요청이 서버에 닿을 때까지 기다린 뒤 대화상자를 돌려준다.
 * flushLateResponse 는 쥔 응답을 풀고 실제로 내보낸 뒤, 옛 응답의 콜백이 돌 틈을 준다 — 「일어나지 않음」 확인이라 조건 대기로 갈음할 수 없어 고정 대기를 둔다.
 */
function renderGatedSwitchHarness(respond: () => Response) {
  const response = gate()
  const arrived = gate()
  const served = gate()
  const otherTypes = systemTypes().map((t) => ({ ...t, id: t.id + 1000 }))
  const { user } = renderScreen(<ProjectSwitchHarness />, {
    path: `/projects/${KEY}`,
    handlers: [
      http.post(`/api/v1/projects/${KEY}/issues/ai-classify`, async () => {
        arrived.release()
        await response.promise
        served.release()
        return respond()
      }),
      ...projectHandlers(KEY, systemTypes()),
      ...projectHandlers('OTHER', otherTypes),
    ],
  })
  const startClassify = async () => {
    const dialog = await screen.findByRole('dialog', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await user.click(within(dialog).getByLabelText(/^제목/))
    await user.paste('제목')
    await user.click(await within(dialog).findByTestId('ai-classify-btn'))
    await arrived.promise
    return dialog
  }
  const flushLateResponse = async () => {
    response.release()
    await served.promise
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return { startClassify, flushLateResponse }
}

// WP-2780 후속: 프로젝트를 바꿨다가 요청 중에 원래 프로젝트로 되돌아와도(A→B→A) 옛 응답이 새 폼에 들어가지 않아야 한다.
// 요청 시점 키와 현재 키를 견주는 방식은 되돌아오면 같은 키라 옛 응답을 통과시킨다 — 요청 자체를 놓는 방식이어야 막힌다.
test('생성 대화상자 — AI 제안 응답 전에 프로젝트를 바꿨다 되돌려도 늦게 온 응답은 폼에 적용되지 않는다(WP-2780)', async () => {
  const { startClassify, flushLateResponse } = renderGatedSwitchHarness(() =>
    HttpResponse.json({ type: 'BUG', priority: 'HIGH', labels: [], reason: '옛 요청 제안' }),
  )
  const dialog = await startClassify()
  // 모달이 바깥을 inert 로 막아 포인터 클릭이 닿지 않는다 — 하네스 단추는 직접 클릭 이벤트를 보낸다.
  fireEvent.click(screen.getByText('프로젝트 바꾸기'))
  fireEvent.click(screen.getByText('원래 프로젝트로'))

  await flushLateResponse()
  expect(within(dialog).queryByTestId('ai-classify-reason')).not.toBeInTheDocument()
  expect(dialog.querySelector('#issue-priority')).toHaveTextContent('보통')
})

// 늦게 온 실패 응답도 새 폼과 무관하다 — 오류 토스트가 뜨지 않고, 요청 중이던 「분석 중」 상태가 풀려 새 폼에서 바로 다시 제안받을 수 있다.
test('생성 대화상자 — AI 제안 응답 전에 프로젝트를 바꾸면 늦게 온 실패 토스트도 뜨지 않고 단추가 풀린다(WP-2780)', async () => {
  const { startClassify, flushLateResponse } = renderGatedSwitchHarness(() =>
    HttpResponse.json({ error: 'issue_classify_failed' }, { status: 500 }),
  )
  const dialog = await startClassify()
  fireEvent.click(screen.getByText('프로젝트 바꾸기'))
  // 응답을 풀기 전에 이미 단추가 풀려 있다 — 옛 요청이 끝나기를 기다리지 않는다.
  await waitFor(() => expect(within(dialog).getByTestId('ai-classify-btn')).toBeEnabled())

  await flushLateResponse()
  expect(screen.queryByText('AI 제안을 받지 못했습니다')).not.toBeInTheDocument()
})
