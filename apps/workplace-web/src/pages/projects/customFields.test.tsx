// 커스텀 필드(Phase 4c·#148·#317·#318·#779·#784·#813·WP-611) — 페이지 테스트(WP-971).
// 설정 화면의 필드 목록(한국어 타입 라벨·옵션 칩·필드별 삭제 이름)·삭제 확인·편집 PATCH 와 409 문구,
// 이슈 상세의 NUMBER 안전 범위 거부·DATE 선택/지우기 payload 는 브라우저 없이 판정되므로
// e2e/pages/projects/custom-fields.spec.ts 에서 옮겼다. 설정에서 필드 추가 → 이슈 상세에서 값 입력으로 이어지는 흐름(@flow)은 E2E 에 남는다.
// 화면 컴포넌트 테스트(WP-1002) — 설정은 커스텀 필드 관리 섹션(CustomFieldManagement), 이슈 상세는 속성 레일의 커스텀 필드 섹션
// (CustomFieldsSection)만 renderScreen 으로 띄운다. 섹션 값은 상세 화면이 넘기는 것과 같은 상세 응답의 summary.customFields 다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { expectHeldEnterIgnored } from '@/test/dialogSubmit'
import { deleteByKeyboard, waitForDeleted } from '@/test/keyboardDelete'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { FieldType,IssueFieldDef } from '@/types/customField'
import type { IssueDetailResponse } from '@/types/issue'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { makeTaskType } from '../../../e2e/factories/issueType.factory'
import { CustomFieldManagement } from './components/CustomFieldManagement'
import { CustomFieldsSection } from './components/CustomFieldsSection'

const KEY = 'WP'
const FIELDS = `/api/v1/projects/${KEY}/fields`
const ISSUE = `/api/v1/projects/${KEY}/issues/1`

/** 필드 정의 팩토리. */
const fieldDef = (over: Partial<IssueFieldDef> & Pick<IssueFieldDef, 'id' | 'name' | 'type'>): IssueFieldDef => ({
  projectId: 1,
  options: null,
  position: 1,
  version: 1,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  ...over,
})

/** 설정의 커스텀 필드 섹션(나는 OWNER — 관리 가능) — fields 는 매 GET 마다 읽는다(쓰기 핸들러가 바꾸면 재조회에 반영). 필드는 1개 이상 준다. */
async function openSettings(fields: { current: IssueFieldDef[] }) {
  const view = renderScreen(<CustomFieldManagement projectKey={KEY} isOwner />, {
    path: `/projects/${KEY}/settings`,
    handlers: [http.get(FIELDS, () => HttpResponse.json(fields.current))],
  })
  // 추가 폼은 목록보다 먼저 뜬다 — 첫 필드 행까지 기다린다.
  await screen.findByTestId(`custom-field-row-${fields.current[0].id}`, {}, { timeout: SCREEN_LOAD_TIMEOUT })
  return view
}

type FieldValue = { defId: number; name: string; type: FieldType; value: unknown }

/**
 * 이슈 상세의 커스텀 필드 섹션 — 필드 값 PUT 을 서버처럼 반영하고 본문을 puts 에 모은다.
 * 섹션 값(current)은 상세 응답의 summary.customFields 그대로다(상세 화면이 레일에 넘기는 값).
 */
async function openIssue(def: IssueFieldDef, initial: FieldValue[] = []) {
  const puts: Array<{ values: Array<{ defId: number; value: unknown }> }> = []
  const writes: string[] = []
  let summary = { ...createIssue({ id: 1, number: 1, title: 't' }), type: makeTaskType(), customFields: initial }
  const detail = (): IssueDetailResponse => createIssueDetail({ summary, body: '' })
  const view = renderScreen(<CustomFieldsSection projectKey={KEY} issueNumber={1} current={detail().summary.customFields} />, {
    path: `/projects/${KEY}/issues/1`,
    handlers: [
      http.get(FIELDS, () => HttpResponse.json([def])),
      // 저장 뒤 상세 재조회(무효화) — 서버처럼 바뀐 값을 돌려준다.
      http.get(ISSUE, () => HttpResponse.json(detail())),
      http.all(`${ISSUE}/fields`, async ({ request }) => {
        writes.push(request.method)
        const body = (await request.json()) as (typeof puts)[number]
        puts.push(body)
        const map = new Map(summary.customFields.map((e) => [e.defId, e]))
        for (const v of body.values) {
          if (v.value == null) map.delete(v.defId)
          else map.set(v.defId, { defId: v.defId, name: def.name, type: def.type, value: v.value })
        }
        summary = { ...summary, customFields: [...map.values()] }
        return HttpResponse.json(detail())
      }),
    ],
  })
  await screen.findByTestId('custom-fields-section', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  return { ...view, puts, writes }
}

describe('커스텀 필드 — 설정 화면', () => {
  // 빈 목록은 openSettings(첫 행 대기)를 쓸 수 없어 직접 렌더한다 (WP-1653).
  function renderEmpty(isOwner: boolean) {
    return renderScreen(<CustomFieldManagement projectKey={KEY} isOwner={isOwner} />, {
      path: `/projects/${KEY}/settings`,
      handlers: [http.get(FIELDS, () => HttpResponse.json([]))],
    })
  }

  test('빈 목록 — 소유자는 「프로젝트 필드가 없습니다」와 위 폼으로 추가하라는 안내를 본다 (WP-1653)', async () => {
    renderEmpty(true)
    const empty = await screen.findByTestId('custom-field-empty', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    const title = within(empty).getByText('프로젝트 필드가 없습니다')
    const desc = within(empty).getByText('위에서 이름과 타입을 정해 추가하면 모든 이슈 상세에 입력 칸이 생깁니다.')
    expect(title).toBeInTheDocument()
    expect(title).toHaveClass('text-sm', 'font-medium')
    expect(desc).toBeInTheDocument()
    expect(desc).toHaveClass('text-xs', 'text-muted-foreground')
  })

  test('빈 목록 — 소유자가 아니면 소유자가 추가한다는 안내를 보고 폼은 없다 (WP-1653)', async () => {
    renderEmpty(false)
    const empty = await screen.findByTestId('custom-field-empty', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(within(empty).getByText('프로젝트 소유자가 필드를 추가하면 모든 이슈 상세에 입력 칸이 생깁니다.')).toBeInTheDocument()
    expect(screen.queryByText('위에서 이름과 타입을 정해 추가하면 모든 이슈 상세에 입력 칸이 생깁니다.')).toBeNull()
    expect(screen.queryByTestId('custom-field-create-form')).toBeNull()
  })

  test('목록 조회 실패 — 「없습니다」 대신 오류와 다시 시도를 보이고, 다시 시도하면 결과를 반영한다 (WP-1653)', async () => {
    renderScreen(<CustomFieldManagement projectKey={KEY} isOwner />, {
      path: `/projects/${KEY}/settings`,
      handlers: [http.get(FIELDS, () => HttpResponse.json({}, { status: 500 }))],
    })
    await screen.findByTestId('custom-field-load-error', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(screen.queryByTestId('custom-field-empty')).toBeNull()
    const retry = screen.getByRole('button', { name: '다시 시도' })
    server.use(http.get(FIELDS, () => HttpResponse.json([])))
    fireEvent.click(retry)
    await screen.findByTestId('custom-field-empty', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(screen.queryByTestId('custom-field-load-error')).toBeNull()
  })

  test('빈 목록 — 소유자가 「필드 추가」를 누르면 이름 칸에 포커스가 간다 (WP-1653)', async () => {
    renderEmpty(true)
    const btn = await screen.findByTestId('custom-field-empty-add', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    fireEvent.click(btn)
    expect(document.getElementById('cf-name')).toHaveFocus()
  })

  test('필드가 있으면 빈 상태 안내가 없다 (WP-1653)', async () => {
    await openSettings({ current: [fieldDef({ id: 1, name: '고객사', type: 'TEXT' })] })
    expect(screen.queryByTestId('custom-field-empty')).toBeNull()
  })

  test('타입은 한국어 라벨로 보이고, 타입 고르기는 shadcn Select(combobox)로 한국어 옵션을 고른다 (#317)', async () => {
    const { user } = await openSettings({ current: [fieldDef({ id: 300, name: '텍스트필드', type: 'TEXT' })] })
    const row = screen.getByTestId('custom-field-row-300')
    expect(row).toHaveTextContent('텍스트')
    expect(row).not.toHaveTextContent('TEXT')
    const trigger = screen.getByTestId('cf-type-select')
    expect(trigger).toHaveRole('combobox')
    // Radix Select 는 jsdom 에 없는 포인터 캡처를 쓰므로 키보드로 열고 고른다(같은 선택 상태를 레이아웃 없이 만든다).
    trigger.focus()
    await user.keyboard('{Enter}')
    // 타입별 라벨 전체는 fieldNumber.test 의 FIELD_TYPE_LABEL 단위 테스트(WP-412) — 여기서는 옵션이 한국어로 그려지고 고른 값이 반영되는지.
    const date = await screen.findByTestId('cf-type-option-DATE')
    expect(date).toHaveTextContent('날짜')
    date.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(trigger).toHaveTextContent('날짜'))
  })

  test('필드마다 삭제 버튼의 접근성 이름이 필드명을 담아 서로 구분된다 (#779)', async () => {
    await openSettings({
      current: [fieldDef({ id: 501, name: '스토리포인트', type: 'NUMBER' }), fieldDef({ id: 502, name: '비고', type: 'TEXT', position: 2 })],
    })
    expect(within(screen.getByTestId('custom-field-row-501')).getByRole('button', { name: '스토리포인트 삭제' })).toBeInTheDocument()
    expect(within(screen.getByTestId('custom-field-row-502')).getByRole('button', { name: '비고 삭제' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '스토리포인트 삭제' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '비고 삭제' })).toHaveLength(1)
  })

  test('SELECT·MULTI_SELECT 옵션은 raw 배열 문구가 아니라 옵션별 칩으로 보인다 (#784)', async () => {
    await openSettings({
      current: [
        fieldDef({ id: 601, name: '우선순위', type: 'SELECT', options: ['낮음', '보통', '높음'] }),
        fieldDef({ id: 602, name: '태그', type: 'MULTI_SELECT', options: ['긴급', '검토필요'], position: 2 }),
      ],
    })
    const rowSelect = screen.getByTestId('custom-field-row-601')
    const rowMulti = screen.getByTestId('custom-field-row-602')
    for (const opt of ['낮음', '보통', '높음']) expect(within(rowSelect).getByText(opt, { exact: true })).toBeInTheDocument()
    for (const opt of ['긴급', '검토필요']) expect(within(rowMulti).getByText(opt, { exact: true })).toBeInTheDocument()
    expect(rowSelect).not.toHaveTextContent('[낮음, 보통, 높음]')
    expect(rowMulti).not.toHaveTextContent('[긴급, 검토필요]')
    expect([...rowSelect.querySelectorAll('span')].filter((s) => s.textContent?.includes('['))).toHaveLength(0)
  })

  // WP-1561 — 이름이 비었거나 공백뿐인 채 「추가」하면 예전엔 아무 반응이 없었다. 칸 아래 안내·포커스, 요청 없음, 입력하면 안내가 사라진다.
  test('추가 — 공백뿐인 이름은 칸 아래 「이름을 입력해 주세요」, 요청 없음, 이름 칸 포커스 (WP-1561)', async () => {
    const posts: unknown[] = []
    const { user } = await openSettings({ current: [fieldDef({ id: 700, name: '기존필드', type: 'TEXT' })] })
    server.use(
      http.post(FIELDS, async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json(fieldDef({ id: 701, name: 'x', type: 'TEXT' }))
      }),
    )
    const form = screen.getByTestId('custom-field-create-form')
    const input = within(form).getByLabelText('이름')
    await user.click(input)
    await user.paste('   ')
    const add = within(form).getByRole('button', { name: '프로젝트 필드 추가' })
    // 보이는 글자 「추가」만으로는 이 단추를 찾을 수 없어야 한다(접근 이름이 섹션 이름을 담는다).
    expect(within(form).queryByRole('button', { name: '추가' })).toBeNull()
    expect(add).toBeEnabled()
    await user.click(add)
    expect(within(form).getByRole('alert')).toHaveTextContent('이름을 입력해 주세요')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-describedby', 'cf-name-error')
    expect(input).toHaveFocus()
    expect(posts).toEqual([])

    await user.paste('비고')
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'false')
  })

  test('삭제는 이슈 값까지 지워진다는 확인 대화상자를 거쳐 DELETE 하고 목록에서 빠진다 (#148)', async () => {
    const fields = { current: [fieldDef({ id: 200, name: '삭제필드', type: 'TEXT' })] }
    const deletes: string[] = []
    const { user } = await openSettings(fields)
    // 쓰기 핸들러는 화면을 띄운 뒤 붙여도 된다 — 버튼을 누르기 전까지 요청이 없다.
    server.use(
      http.delete(`${FIELDS}/200`, () => {
        deletes.push('DELETE')
        fields.current = []
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await user.click(screen.getByTestId('custom-field-delete-200'))
    const dialog = await screen.findByTestId('custom-field-delete-dialog')
    // 무엇을 지우는지 창에서 이름으로 확인한다(WP-3664).
    expect(dialog).toHaveTextContent('「삭제필드」 필드는 이슈 값들과 함께 삭제')
    expect(deletes).toEqual([])
    await user.click(screen.getByTestId('custom-field-delete-confirm'))
    await waitFor(() => expect(deletes).toEqual(['DELETE']))
    await waitFor(() => expect(screen.queryByTestId('custom-field-row-200')).not.toBeInTheDocument())
  })

  /** WP-3664 — 삭제가 목록에 반영되는 목. status 가 500 이면 목록은 그대로 두고 실패한다. 요청한 id 는 deletes 에. */
  async function openDeletable(names: string[], status = 204) {
    const fields = { current: names.map((name, i) => fieldDef({ id: 801 + i, name, type: 'TEXT', position: i + 1 })) }
    const deletes: number[] = []
    const view = await openSettings(fields)
    server.use(
      http.delete(`${FIELDS}/:id`, ({ params }) => {
        const id = Number(params.id)
        deletes.push(id)
        if (status !== 204) return HttpResponse.json({ status, message: '삭제 실패' }, { status })
        fields.current = fields.current.filter((f) => f.id !== id)
        return new HttpResponse(null, { status })
      }),
    )
    return { ...view, deletes }
  }

  test('삭제 — 키보드로 지우면 초점이 다음 필드의 삭제 단추로, 끝이면 앞 필드로, 다 지우면 이름 칸으로 간다(WP-3664)', async () => {
    const { user } = await openDeletable(['A', 'B', 'C'])

    await deleteByKeyboard(user, 'B')
    await waitForDeleted('B')
    await waitFor(() => expect(screen.getByRole('button', { name: 'C 삭제' })).toHaveFocus())
    // 누르고 있던 Enter 가 확인 창을 열지 않는다.
    expectHeldEnterIgnored(screen.getByRole('button', { name: 'C 삭제' }))

    await deleteByKeyboard(user, 'C')
    await waitForDeleted('C')
    await waitFor(() => expect(screen.getByRole('button', { name: 'A 삭제' })).toHaveFocus())

    await deleteByKeyboard(user, 'A')
    await waitForDeleted('A')
    await waitFor(() => expect(document.getElementById('cf-name')).toHaveFocus())
  })

  test('삭제 — 실패(500)하면 그 필드의 삭제 단추에 초점이 남는다(WP-3664)', async () => {
    const { user, deletes } = await openDeletable(['남는필드'], 500)

    await deleteByKeyboard(user, '남는필드')
    await waitFor(() => expect(deletes).toEqual([801]))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('custom-field-row-801')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '남는필드 삭제' })).toHaveFocus())
  })

  // WP-611 — 필드 이름·옵션을 고칠 방법이 없어 옵션 하나를 더하려면 필드를 지워 모든 이슈 값을 잃어야 했다.
  test('편집 — 이름·옵션을 고쳐 PATCH(공백·빈 옵션 정리)하고, 쓰는 옵션을 빼면 409 문구를 대화상자 안에 보인다 (WP-611)', async () => {
    const fields = { current: [fieldDef({ id: 400, name: '진행 단계', type: 'SELECT', options: ['기획', '개발'] })] }
    const patches: unknown[] = []
    let rejectNext = false
    const { user } = await openSettings(fields)
    server.use(
      http.patch(`${FIELDS}/400`, async ({ request }) => {
        const body = (await request.json()) as { name: string; options: string[]; version: number }
        patches.push(body)
        if (rejectNext) {
          return HttpResponse.json({ status: 409, message: '2건의 이슈가 참조 중인 옵션은 삭제할 수 없습니다: 기획' }, { status: 409 })
        }
        fields.current = [{ ...fields.current[0], name: body.name, options: body.options, version: body.version + 1 }]
        return HttpResponse.json(fields.current[0])
      }),
    )
    const row = screen.getByTestId('custom-field-row-400')
    expect(row).toHaveTextContent('진행 단계')

    // 편집 — 이름과 옵션이 채워져 열린다. 이름을 바꾸고 옵션을 하나 더한다.
    await user.click(screen.getByTestId('custom-field-edit-400'))
    let dialog = await screen.findByTestId('custom-field-edit-dialog')
    const name = within(dialog).getByLabelText(/^이름/)
    const options = within(dialog).getByLabelText(/^옵션 \(콤마 구분\)/)
    expect(name).toHaveValue('진행 단계')
    expect(options).toHaveValue('기획, 개발')
    await user.clear(name)
    await user.paste('개발 단계')
    await user.clear(options)
    await user.paste('기획, 개발,  검수 ,')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(screen.queryByTestId('custom-field-edit-dialog')).not.toBeInTheDocument())
    expect(patches[0]).toEqual({ name: '개발 단계', type: 'SELECT', options: ['기획', '개발', '검수'], version: 1 })
    await waitFor(() => expect(screen.getByTestId('custom-field-row-400')).toHaveTextContent('개발 단계'))
    expect(screen.getByTestId('custom-field-row-400')).toHaveTextContent('검수')

    // 쓰는 중인 옵션(기획)을 빼면 서버가 거절 — 대화상자를 닫지 않고 그 문구를 보인다.
    rejectNext = true
    await user.click(screen.getByTestId('custom-field-edit-400'))
    dialog = await screen.findByTestId('custom-field-edit-dialog')
    const options2 = within(dialog).getByLabelText(/^옵션 \(콤마 구분\)/)
    await user.clear(options2)
    await user.paste('개발, 검수')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('2건의 이슈가 참조 중인 옵션은 삭제할 수 없습니다: 기획')
    expect(screen.getByTestId('custom-field-edit-dialog')).toBeInTheDocument()

    // 옵션을 다시 고치면 옛 409 문구가 지금 입력과 모순된 채 남지 않는다(WP-1558).
    await user.click(options2)
    await user.paste(', 기획')
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  })

  // WP-2645 — 다른 곳의 변경을 모르는 채 저장하면 서버가 version 불일치로 409 를 준다. 문구를 보이고 목록을 다시 받아 둔다.
  const CONFLICT_MSG = '다른 곳에서 이 필드를 먼저 고쳤습니다. 다이얼로그를 닫고 다시 열어 최신 내용을 확인한 뒤 고쳐 주세요'

  test('낡은 기준으로 저장하면 충돌 문구를 보이고 필드 목록을 다시 받는다 (WP-2645)', async () => {
    const fields = { current: [fieldDef({ id: 410, name: '고객사', type: 'TEXT', version: 3 })] }
    let gets = 0
    const patches: Array<{ version: number }> = []
    const { user } = await openSettings(fields)
    server.use(
      http.get(FIELDS, () => {
        gets += 1
        return HttpResponse.json(fields.current)
      }),
      http.patch(`${FIELDS}/410`, async ({ request }) => {
        patches.push((await request.json()) as { version: number })
        return HttpResponse.json({ status: 409, message: CONFLICT_MSG, errors: { code: 'FIELD_DEF_VERSION_CONFLICT' } }, { status: 409 })
      }),
    )
    await user.click(screen.getByTestId('custom-field-edit-410'))
    const dialog = await screen.findByTestId('custom-field-edit-dialog')
    const before = gets
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(CONFLICT_MSG)
    expect(patches[0].version).toBe(3)
    expect(screen.getByTestId('custom-field-edit-dialog')).toBeInTheDocument()
    await waitFor(() => expect(gets).toBe(before + 1))
  })

  test('코드 없는 409 는 목록을 다시 받지 않는다 (WP-2645)', async () => {
    const fields = { current: [fieldDef({ id: 411, name: '고객사', type: 'TEXT' })] }
    let gets = 0
    const { user } = await openSettings(fields)
    server.use(
      http.get(FIELDS, () => {
        gets += 1
        return HttpResponse.json(fields.current)
      }),
      http.patch(`${FIELDS}/411`, () => HttpResponse.json({ status: 409, message: '이미 같은 이름의 필드가 있습니다' }, { status: 409 })),
    )
    await user.click(screen.getByTestId('custom-field-edit-411'))
    const dialog = await screen.findByTestId('custom-field-edit-dialog')
    const before = gets
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('이미 같은 이름의 필드가 있습니다')
    // 목록 재조회가 있다면 곧 일어난다 — 잠깐 기다린 뒤에도 그대로여야 한다.
    await new Promise((r) => setTimeout(r, 200))
    expect(gets).toBe(before)
  })

  test('저장 뒤 다시 열면 새 version 으로 저장한다 (WP-2645)', async () => {
    const fields = { current: [fieldDef({ id: 412, name: '고객사', type: 'TEXT', version: 1 })] }
    const patches: Array<{ version: number }> = []
    const { user } = await openSettings(fields)
    server.use(
      http.patch(`${FIELDS}/412`, async ({ request }) => {
        const body = (await request.json()) as { name: string; version: number }
        patches.push(body)
        fields.current = [{ ...fields.current[0], name: body.name, version: body.version + 1 }]
        return HttpResponse.json(fields.current[0])
      }),
    )
    for (const nextName of ['고객사A', '고객사B']) {
      await user.click(screen.getByTestId('custom-field-edit-412'))
      const dialog = await screen.findByTestId('custom-field-edit-dialog')
      const name = within(dialog).getByLabelText(/^이름/)
      await user.clear(name)
      await user.paste(nextName)
      await user.click(within(dialog).getByRole('button', { name: '저장' }))
      await waitFor(() => expect(screen.queryByTestId('custom-field-edit-dialog')).not.toBeInTheDocument())
      await waitFor(() => expect(screen.getByTestId('custom-field-row-412')).toHaveTextContent(nextName))
    }
    expect(patches.map((p) => p.version)).toEqual([1, 2])
  })

  test('저장 직후 목록 다시 받기가 끝나기 전에 다시 열어 저장해도 새 version 을 보낸다 (WP-2645)', async () => {
    const fields = { current: [fieldDef({ id: 413, name: '담당팀', type: 'TEXT', version: 1 })] }
    const patches: Array<{ version: number }> = []
    const { user } = await openSettings(fields)
    server.use(
      // 첫 저장 뒤 목록 다시 받기는 끝나지 않는다 — 캐시에 남은 행만으로 다시 연다.
      http.get(FIELDS, () => (patches.length > 0 ? new Promise<never>(() => {}) : HttpResponse.json(fields.current))),
      http.patch(`${FIELDS}/413`, async ({ request }) => {
        const body = (await request.json()) as { name: string; version: number }
        patches.push(body)
        return HttpResponse.json({ ...fields.current[0], name: body.name, version: body.version + 1 })
      }),
    )
    for (const nextName of ['담당팀A', '담당팀B']) {
      await user.click(screen.getByTestId('custom-field-edit-413'))
      const dialog = await screen.findByTestId('custom-field-edit-dialog')
      const name = within(dialog).getByLabelText(/^이름/)
      await user.clear(name)
      await user.paste(nextName)
      await user.click(within(dialog).getByRole('button', { name: '저장' }))
      await waitFor(() => expect(screen.queryByTestId('custom-field-edit-dialog')).not.toBeInTheDocument())
    }
    expect(patches.map((p) => p.version)).toEqual([1, 2])
  })
})

describe('커스텀 필드 — 이슈 상세 값', () => {
  test('NUMBER 에 안전 정수 범위를 넘는 값을 넣으면 경고 토스트를 띄우고 이전 값으로 되돌리며 저장하지 않는다 (#813)', async () => {
    const def = fieldDef({ id: 700, name: '숫자필드테스트', type: 'NUMBER' })
    const { writes } = await openIssue(def, [{ defId: 700, name: def.name, type: 'NUMBER', value: 5 }])
    const input = screen.getByTestId('field-input-700')
    expect(input).toHaveValue(5)
    // Number.MAX_SAFE_INTEGER(2^53-1) 를 훨씬 넘는 23자리 정수.
    // 값을 한 번에 넣는다 — 글자마다 넣으면 중간값(9, 99…)이 디바운스 저장을 일으킨다.
    fireEvent.change(input, { target: { value: '99999999999999999999999' } })
    expect(await screen.findByText(/안전한 정수 범위/)).toBeInTheDocument()
    // 지수표기(1e+23)로 남지 않고 기존 유효값(5)으로 돌아간다.
    await waitFor(() => expect(input).toHaveValue(5))
    // 정밀도를 잃은 값이 서버로 가지 않는다 — 디바운스(300ms)보다 넉넉히 기다려 본다.
    await new Promise((r) => setTimeout(r, 500))
    expect(writes).toEqual([])
  })

  test('DATE 는 버튼 트리거의 달력에서 고르면 ISO 날짜로 PUT 하고, 지우기는 null 로 PUT 한다 (#318)', async () => {
    const def = fieldDef({ id: 400, name: '마감목표일', type: 'DATE' })
    const { user, puts } = await openIssue(def)
    const valueOf = () => puts.at(-1)?.values.find((v) => v.defId === 400)?.value
    // 트리거는 native 입력이 아니라 버튼(PopoverTrigger)이고, 값이 없으면 「날짜 선택」.
    const trigger = screen.getByTestId('field-input-400')
    expect(trigger).toHaveRole('button')
    expect(trigger).toHaveTextContent('날짜 선택')

    await user.click(trigger)
    // 이번 달 15일(달력 버튼 이름은 「YYYY년 M월 15일 …」).
    await user.click(await screen.findByRole('button', { name: /월 15일/ }))
    await waitFor(() => expect(valueOf()).toMatch(/^\d{4}-\d{2}-15$/))
    await waitFor(() => expect(screen.getByTestId('field-input-400')).not.toHaveTextContent('날짜 선택'))

    await user.click(await screen.findByTestId('field-input-400-clear'))
    await waitFor(() => expect(valueOf()).toBeNull())
    await waitFor(() => expect(screen.getByTestId('field-input-400')).toHaveTextContent('날짜 선택'))
  })
})
