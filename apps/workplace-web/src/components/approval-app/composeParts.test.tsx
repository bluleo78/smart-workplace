// @vitest-environment jsdom
// 기안 화면 부품(WP-3193) — 칸 입력·결재선 편집/패널·첨부. 입력 → onChange 값, 응답 → 화면을 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { ComposeAttachments } from '@/components/approval-app/ApprovalAttachments'
import { ApprovalFieldInputs } from '@/components/approval-app/ApprovalFieldInputs'
import { ApprovalStepRows } from '@/components/approval-app/ApprovalStepRows'
import { ComposeDeptField } from '@/components/approval-app/ComposeDeptField'
import { ComposeLinePanel } from '@/components/approval-app/ComposeLinePanel'
import { useDefaultLine } from '@/hooks/queries/useApprovalCompose'
import { useAttachmentDraft } from '@/hooks/useAttachmentDraft'
import type { ComposeStep, FieldInput, FieldInputs } from '@/lib/approval/compose'
import { ATTACHMENT_LIMIT_TEXT, oversizeFileMessage } from '@/lib/attachmentLimits'
import { INCOMPLETE_DATE_MESSAGE } from '@/lib/dateInput'
import { formatFileSize } from '@/lib/formatters'
import { ApprovalDocumentPage } from '@/pages/approval/ApprovalDocumentPage'
import { setBadInput } from '@/test/dateInput'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'
import type { FieldType, FormField } from '@/types/approval'

import { createApprovalDocument, createDefaultLine } from '../../test/kits/approval/factories'

const member = (userId: number, name: string) => ({
  userId, username: 'u' + userId, name, email: null, title: null, kind: 'HUMAN', active: true,
  membershipRole: 'MEMBER', membershipStatus: 'ACTIVE', department: null,
})
/** 사람 후보 — id 1 은 로그인 사용자(기안자). 요청한 kind 를 모아 사람만 고르는지 본다. */
const memberKinds: (string | null)[] = []
const members = http.get('/api/v1/members', ({ request }) => {
  memberKinds.push(new URL(request.url).searchParams.get('kind'))
  const content = [member(1, '기안자'), member(12, '박결재'), member(13, '최합의'), { ...member(14, '퇴사자'), active: false }]
  return HttpResponse.json({ content, page: 0, size: 20, totalElements: content.length, totalPages: 1 })
})

const field = (key: string, type: FieldType, over: Partial<FormField> = {}): FormField => ({
  key, type, label: key, required: false, options: [], help: '', ...over,
})

function Fields({ fields, onChange, errors = {} }: { fields: FormField[]; onChange: (k: string, v: FieldInput) => void; errors?: Record<string, string> }) {
  const [inputs, setInputs] = useState<FieldInputs>({})
  return (
    <ApprovalFieldInputs
      fields={fields}
      inputs={inputs}
      errors={errors}
      userName={() => undefined}
      onChange={(k, v) => {
        onChange(k, v)
        setInputs((prev) => ({ ...prev, [k]: v }))
      }}
    />
  )
}

describe('칸 입력', () => {
  test('8종 칸이 각각 맞는 값으로 onChange 를 부른다', async () => {
    const onChange = vi.fn()
    const fields = [
      field('한줄', 'TEXT'),
      field('여러줄', 'TEXTAREA'),
      field('수량', 'NUMBER'),
      field('금액', 'MONEY'),
      field('사용일', 'DATE'),
      field('기간', 'DATE_RANGE'),
      field('구분', 'SELECT', { options: ['가', '나'] }),
      field('담당', 'USER'),
    ]
    const { user } = renderScreen(<Fields fields={fields} onChange={onChange} />, { handlers: [members] })
    const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })

    change('한줄', '제목')
    expect(onChange).toHaveBeenLastCalledWith('한줄', '제목')
    change('여러줄', '두\n줄')
    expect(onChange).toHaveBeenLastCalledWith('여러줄', '두\n줄')
    change('수량', '1.5')
    expect(onChange).toHaveBeenLastCalledWith('수량', '1.5')
    expect(screen.getByLabelText('수량')).toHaveAttribute('inputmode', 'decimal')
    change('금액', '3420000')
    expect(onChange).toHaveBeenLastCalledWith('금액', '3,420,000')
    expect(screen.getByLabelText('금액')).toHaveValue('3,420,000')
    expect(screen.getByText('원')).toBeInTheDocument()
    change('사용일', '2026-12-24')
    expect(onChange).toHaveBeenLastCalledWith('사용일', '2026-12-24')
    change('기간 시작일', '2026-12-24')
    expect(onChange).toHaveBeenLastCalledWith('기간', { start: '2026-12-24', end: '' })
    change('기간 종료일', '2026-12-26')
    expect(onChange).toHaveBeenLastCalledWith('기간', { start: '2026-12-24', end: '2026-12-26' })
    expect(within(screen.getByLabelText('구분')).getAllByRole('option').map((o) => o.textContent)).toEqual(['선택', '가', '나'])
    await user.selectOptions(screen.getByLabelText('구분'), '나')
    expect(onChange).toHaveBeenLastCalledWith('구분', '나')
    await user.click(screen.getByRole('button', { name: '담당: 사람 고르기' }))
    await user.click(await screen.findByTestId('member-search-row-12'))
    expect(onChange).toHaveBeenLastCalledWith('담당', 12)
    // 고른 이름은 바깥이 이름을 몰라도 보이고, 지우면 null.
    expect(screen.getByRole('button', { name: '담당: 박결재' })).toBeInTheDocument()
    expect(memberKinds.at(-1)).toBe('HUMAN')
    await user.click(screen.getByRole('button', { name: '담당 지우기' }))
    expect(onChange).toHaveBeenLastCalledWith('담당', null)
  })

  test('금액을 키로 쳐도 소수점이 사라져 금액이 불어나지 않는다', async () => {
    const onChange = vi.fn()
    const { user } = renderScreen(<Fields fields={[field('금액', 'MONEY')]} onChange={onChange} />)
    await user.type(screen.getByLabelText('금액'), '1234.00')
    expect(screen.getByLabelText('금액')).toHaveValue('1,234.00')
    expect(onChange.mock.calls.map(([, v]) => v)).not.toContain('123,400')
  })

  test('금액 가운데를 고쳐도 커서가 끝으로 튀지 않는다', async () => {
    const { user } = renderScreen(<Fields fields={[field('금액', 'MONEY')]} onChange={() => {}} />)
    const input = screen.getByLabelText<HTMLInputElement>('금액')
    await user.type(input, '1234567')
    input.setSelectionRange(3, 3) // 1,2|34,567
    await user.keyboard('{Backspace}95')
    expect(input).toHaveValue('19,534,567')
  })

  test('양식에서 빠진 선택지는 보이고, 「선택」으로 비울 수 있다', async () => {
    const onChange = vi.fn()
    const { user } = renderScreen(
      <ApprovalFieldInputs fields={[field('구분', 'SELECT', { options: ['나'] })]} inputs={{ 구분: '가' }} errors={{}} userName={() => undefined} onChange={onChange} />,
    )
    const select = screen.getByLabelText('구분')
    expect(select).toHaveDisplayValue('가 (목록에 없음)')
    await user.selectOptions(select, '선택')
    expect(onChange).toHaveBeenLastCalledWith('구분', '')
  })

  test('덜 넣은 날짜는 칸을 벗어날 때 알리고, 기간은 다른 쪽을 벗어나도 남는다', () => {
    renderScreen(<Fields fields={[field('기간', 'DATE_RANGE')]} onChange={() => {}} />)
    const start = screen.getByLabelText('기간 시작일')
    setBadInput(start, true)
    fireEvent.blur(start)
    fireEvent.blur(screen.getByLabelText('기간 종료일'))
    expect(screen.getByRole('alert')).toHaveTextContent(INCOMPLETE_DATE_MESSAGE)
    setBadInput(start, false)
    fireEvent.blur(start)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('필수 표식·도움말·오류를 칸에 잇는다', () => {
    renderScreen(<Fields fields={[field('사유', 'TEXT', { required: true, help: '짧게 적어 주세요' })]} onChange={() => {}} errors={{ 사유: '필수 칸을 입력해 주세요: 사유' }} />)
    const input = screen.getByLabelText(/^사유/)
    expect(screen.getByText('*')).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-required', 'true')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('짧게 적어 주세요 필수 칸을 입력해 주세요: 사유')
    expect(screen.getByRole('alert')).toHaveTextContent('필수 칸을 입력해 주세요: 사유')
  })
})

const step = (userId: number | null, userName: string | null, kind: ComposeStep['kind'] = 'APPROVAL'): ComposeStep => ({ kind, userId, userName })

function Rows({ onChange, initial, max = 20 }: { onChange: (s: ComposeStep[]) => void; initial: ComposeStep[]; max?: number }) {
  const [steps, setSteps] = useState(initial)
  return (
    <ApprovalStepRows
      steps={steps}
      max={max}
      excludeUserIds={new Set([1])}
      onChange={(next) => {
        onChange(next)
        setSteps(next)
      }}
    />
  )
}

describe('결재선 단계 편집', () => {
  test('더하고·고르고·종류를 바꾸고·옮기고·빼면 순서대로 onChange', async () => {
    const onChange = vi.fn()
    const { user } = renderScreen(<Rows initial={[step(12, '박결재')]} onChange={onChange} />, { handlers: [members] })
    await user.click(screen.getByRole('button', { name: '단계 추가' }))
    expect(onChange).toHaveBeenLastCalledWith([step(12, '박결재'), step(null, null)])
    await user.click(screen.getByRole('button', { name: '사람 고르기' }))
    await screen.findByTestId('member-search-row-13')
    // 기안자(제외)와 비활성 구성원은 후보에 없다.
    expect(screen.queryByTestId('member-search-row-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('member-search-row-14')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('member-search-row-13'))
    expect(onChange).toHaveBeenLastCalledWith([step(12, '박결재'), step(13, '최합의')])
    await user.selectOptions(screen.getByLabelText('2번째 단계 종류'), 'AGREEMENT')
    expect(onChange).toHaveBeenLastCalledWith([step(12, '박결재'), step(13, '최합의', 'AGREEMENT')])
    await user.click(screen.getByRole('button', { name: '1번째 단계 아래로' }))
    expect(onChange).toHaveBeenLastCalledWith([step(13, '최합의', 'AGREEMENT'), step(12, '박결재')])
    await user.click(screen.getByRole('button', { name: '1번째 단계 삭제' }))
    expect(onChange).toHaveBeenLastCalledWith([step(12, '박결재')])
  })

  // 오류 문구·보기 화면의 번호와 같은 줄을 가리켜야 한다(WP-3399).
  test('줄 이름의 번호는 결재·합의만 세고 참조는 따로 센다', () => {
    const initial = [step(12, '박결재', 'REFERENCE'), step(13, '최합의'), step(15, '정참조', 'REFERENCE'), step(16, '한결재', 'AGREEMENT')]
    renderScreen(<Rows initial={initial} onChange={() => {}} />, { handlers: [members] })
    expect(screen.getAllByRole('combobox').map((el) => el.getAttribute('aria-label'))).toEqual([
      '1번째 참조 종류', '1번째 단계 종류', '2번째 참조 종류', '2번째 단계 종류',
    ])
    expect(screen.getByRole('button', { name: '1번째 참조 삭제' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2번째 단계 위로' })).toBeInTheDocument()
  })

  test('최대 단계면 더하기가 비활성', () => {
    renderScreen(<Rows initial={[step(12, '박결재')]} max={1} onChange={() => {}} />, { handlers: [members] })
    expect(screen.getByRole('button', { name: '단계 추가' })).toBeDisabled()
  })
})

/** 새 기안 화면이 할 일을 흉내낸다 — 손대기 전에는 기본 결재선, 손댄 뒤에는 자기 결재선. */
function Panel({ error }: { error?: string }) {
  const [own, setOwn] = useState<ComposeStep[] | null>(null)
  const suggestion = useDefaultLine(1, null)
  return (
    <ComposeLinePanel
      suggestion={suggestion}
      steps={own ?? suggestion.data?.steps ?? []}
      customized={own != null}
      onStepsChange={setOwn}
      onReset={() => setOwn(null)}
      drafterId={1}
      error={error}
    />
  )
}

/** 기안 부서 칸 — 고른 부서로 기본 결재선을 다시 부른다. */
function Dept({ onDeptChange = () => {} }: { onDeptChange?: (id: number) => void }) {
  const [deptId, setDeptId] = useState<number | null>(null)
  const suggestion = useDefaultLine(1, deptId)
  return (
    <ComposeDeptField
      suggestion={suggestion}
      deptId={deptId}
      onDeptChange={(id) => {
        onDeptChange(id)
        setDeptId(id)
      }}
    />
  )
}

const LINE = '/api/v1/approval/forms/1/default-line'
const lineItems = () =>
  within(screen.getByRole('list', { name: '결재선 단계' }))
    .getAllByRole('listitem')
    .map((li) =>
      ['[data-part="number"]', '[data-part="name"]', '[data-slot="badge"]'].map((s) => li.querySelector(s)?.textContent).join(' '),
    )

describe('결재선 패널', () => {
  test('기본 결재선을 보이고 편집 → 완료, 기본 결재선으로 되돌린다', async () => {
    const { user } = renderScreen(<Panel />, { handlers: [members, http.get(LINE, () => HttpResponse.json(createDefaultLine()))] })
    expect(await screen.findByRole('list', { name: '결재선 단계' })).toBeInTheDocument()
    expect(lineItems()).toEqual(['1 박결재 결재'])
    expect(screen.getByText('조직도 기준 기본 결재선')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '기본 결재선으로' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '편집' }))
    await user.selectOptions(screen.getByLabelText('1번째 단계 종류'), 'AGREEMENT')
    await user.click(screen.getByRole('button', { name: '완료' }))
    expect(lineItems()).toEqual(['1 박결재 합의'])
    expect(screen.queryByText('조직도 기준 기본 결재선')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '기본 결재선으로' }))
    expect(lineItems()).toEqual(['1 박결재 결재'])
  })

  test('실패하면 「편집」이 보이고 다시 시도가 다시 부른다', async () => {
    let calls = 0
    const { user } = renderScreen(<Panel />, {
      handlers: [http.get(LINE, () => (++calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(createDefaultLine())))],
    })
    expect(await screen.findByText('기본 결재선을 불러오지 못했습니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '편집' })).toBeInTheDocument()
    expect(screen.queryByText('결재자가 없습니다')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('박결재')).toBeInTheDocument()
    expect(calls).toBe(2)
  })

  test('받는 중에는 스켈레톤이고 편집이 없다, 비었으면 「결재자 추가」만 있다', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    renderScreen(<Panel error="결재자를 지정해 주세요" />, {
      handlers: [
        http.get(LINE, async () => {
          await gate
          return HttpResponse.json(createDefaultLine({ steps: [] }))
        }),
      ],
    })
    expect(screen.getByRole('status', { name: '기본 결재선을 불러오는 중' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '편집' })).not.toBeInTheDocument()
    expect(screen.queryByText('결재자가 없습니다')).not.toBeInTheDocument()
    release()
    expect(await screen.findByRole('button', { name: '결재자 추가' })).toBeInTheDocument()
    expect(screen.getByText('결재자가 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '편집' })).not.toBeInTheDocument()
    expect(screen.getAllByText('결재자를 지정해 주세요')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent('결재자를 지정해 주세요')
  })
})

describe('기안 부서', () => {
  const departments = [{ id: 10, name: '경영지원팀' }, { id: 20, name: '개발팀' }]

  test('부서가 하나면 글자, 없으면 「기안 부서」가 없다', async () => {
    const one = renderScreen(<Dept />, { handlers: [http.get(LINE, () => HttpResponse.json(createDefaultLine()))] })
    expect(await screen.findByText('경영지원팀')).toBeInTheDocument()
    expect(screen.getByText('기안 부서')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '기안 부서' })).not.toBeInTheDocument()
    one.unmount()

    let answered = false
    renderScreen(<Dept />, {
      handlers: [
        http.get(LINE, () => {
          answered = true
          return HttpResponse.json(createDefaultLine({ departments: [], departmentId: null }))
        }),
      ],
    })
    await waitFor(() => expect(answered).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('approval-dept-skeleton')).not.toBeInTheDocument())
    expect(screen.queryByText('기안 부서')).not.toBeInTheDocument()
  })

  test('처음 불러오는 동안은 자리를 잡아 둔다', () => {
    renderScreen(<Dept />, { handlers: [http.get(LINE, () => new Promise<never>(() => {}))] })
    expect(screen.getByTestId('approval-dept-skeleton')).toBeInTheDocument()
  })

  test('부서가 둘이면 고를 수 있고 바꾸면 onDeptChange, 받는 동안에도 선택은 남는다', async () => {
    const onDeptChange = vi.fn()
    const requested: (string | null)[] = []
    const { user } = renderScreen(<Dept onDeptChange={onDeptChange} />, {
      handlers: [
        http.get(LINE, ({ request }) => {
          const dept = new URL(request.url).searchParams.get('deptId')
          requested.push(dept)
          return HttpResponse.json(createDefaultLine({ departments, departmentId: Number(dept ?? 10) }))
        }),
      ],
    })
    const select = await screen.findByRole('combobox', { name: '기안 부서' })
    expect(select).toHaveTextContent('경영지원팀')
    await user.click(select)
    await user.click(await screen.findByRole('option', { name: '개발팀' }))
    expect(onDeptChange).toHaveBeenCalledWith(20)
    expect(screen.getByRole('combobox', { name: '기안 부서' })).toBe(select)
    await waitFor(() => expect(requested).toEqual([null, '20']))
    expect(select).toHaveTextContent('개발팀')
  })
})

function Attachments({ onPickDrive }: { onPickDrive: (id: number, name: string) => void }) {
  const draft = useAttachmentDraft(async (files) => ({
    data: files.map((f, i) => ({ fileId: 100 + i, originalName: f.name, mimeType: f.type, sizeBytes: f.size })),
  }))
  return <ComposeAttachments draft={draft} onPickDrive={onPickDrive} />
}

describe('첨부', () => {
  test('용량 안내는 한도 상수에서 온다', () => {
    expect(ATTACHMENT_LIMIT_TEXT).toBe('25MB')
    expect(oversizeFileMessage('보고서.pdf')).toBe(`보고서.pdf는 ${ATTACHMENT_LIMIT_TEXT} 한도를 초과합니다`)
    renderScreen(<Attachments onPickDrive={() => {}} />, {
      handlers: [http.get('/api/v1/drive/spaces', () => HttpResponse.json([]))],
    })
    expect(screen.getByRole('heading', { level: 2, name: '첨부' })).toBeInTheDocument()
    expect(screen.getByText(`파일당 ${ATTACHMENT_LIMIT_TEXT}`)).toBeInTheDocument()
  })

  const spaces = http.get('/api/v1/drive/spaces', () => HttpResponse.json([{ id: 5, type: 'PERSONAL', name: '내 드라이브' }]))

  test('파일을 고르거나 끌어 놓으면 첨부 줄이 생기고 뺄 수 있다', async () => {
    const { user } = renderScreen(<Attachments onPickDrive={() => {}} />, { handlers: [spaces] })
    expect(screen.getByText('여기로 끌어 놓아도 됩니다')).toBeInTheDocument()
    await user.upload(screen.getByTestId('approval-attachment-input'), new File(['abc'], '견적서.txt', { type: 'text/plain' }))
    const list = await screen.findByRole('list', { name: '첨부 파일' })
    expect(list).toHaveTextContent('견적서.txt')
    expect(list).toHaveTextContent(formatFileSize(3))
    await user.click(screen.getByRole('button', { name: '견적서.txt 첨부 빼기' }))
    expect(screen.queryByRole('list', { name: '첨부 파일' })).not.toBeInTheDocument()
    fireEvent.drop(screen.getByRole('region', { name: '첨부' }), { dataTransfer: { types: ['Files'], files: [new File(['a'], '끌어.txt')] } })
    expect(await screen.findByText('끌어.txt')).toBeInTheDocument()
  })

  test('드라이브에서 고르면 id 와 이름을 넘기고 창을 닫는다', async () => {
    const onPickDrive = vi.fn()
    const { user } = renderScreen(<Attachments onPickDrive={onPickDrive} />, {
      handlers: [
        spaces,
        http.get('/api/v1/drive/spaces/5/items', () =>
          HttpResponse.json({ folders: [], files: [{ id: 77, fileId: 9, name: '계약서.pdf', category: 'DOCUMENT', mimeType: 'application/pdf' }] }),
        ),
      ],
    })
    const pick = screen.getByRole('button', { name: '드라이브에서 고르기' })
    await waitFor(() => expect(pick).toBeEnabled())
    await user.click(pick)
    await user.click(await screen.findByTestId('file-picker-file-77'))
    expect(onPickDrive).toHaveBeenCalledWith(77, '계약서.pdf')
    expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument()
  })

  test('문서 화면에 첨부 이름·크기가 보이고, 열면 그 문서의 내용 주소를 요청한다', async () => {
    const requested: string[] = []
    const doc = createApprovalDocument({ id: 3, attachments: [{ fileId: 31, name: '영수증.png', mimeType: 'image/png', sizeBytes: 2048 }] })
    const content = http.get('/api/v1/approval/documents/:id/attachments/:fileId/content', ({ request }) => {
      requested.push(new URL(request.url).pathname)
      return new HttpResponse('png', { headers: { 'content-type': 'image/png' } })
    })
    const { user } = renderScreen(
      withAppProviders(
        <Routes>
          <Route path="/approval/documents/:id" element={<ApprovalDocumentPage />} />
        </Routes>,
      ),
      { path: '/approval/documents/3', handlers: [members, content, http.get('/api/v1/approval/documents/3', () => HttpResponse.json(doc))] },
    )
    const list = await screen.findByRole('list', { name: '첨부 파일' })
    expect(list).toHaveTextContent('영수증.png')
    expect(list).toHaveTextContent(formatFileSize(2048))
    await user.click(within(list).getByRole('button', { name: /영수증\.png/ }))
    await waitFor(() => expect(requested[0]).toBe('/api/v1/approval/documents/3/attachments/31/content'))
  })
})
