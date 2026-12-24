// 기안 폼 규칙(WP-3193) 테스트 — 화면 값 ↔ 서버 칸 값 변환, 임시 저장·상신 검증, 기본 글 교체.
import { describe, expect, it } from 'vitest'

import { createApprovalDocument } from '@/test/kits/approval/factories'
import type { FieldType, FormField } from '@/types/approval'

import {
  type ComposeCheck,
  type ComposeStep,
  draftOfDocument,
  formatMoneyInput,
  isSameDraft,
  lineRequest,
  moneyCaret,
  nameFieldUser,
  nameLineUser,
  nextBody,
  refusedFieldUser,
  toFieldValues,
  toInputs,
  validateDraft,
  validateSubmit,
} from './compose'

const field = (key: string, type: FieldType, over: Partial<FormField> = {}): FormField => ({
  key,
  label: key,
  type,
  required: false,
  options: [],
  help: '',
  ...over,
})

const step = (userId: number | null, kind: ComposeStep['kind'] = 'APPROVAL'): ComposeStep => ({
  kind,
  userId,
  userName: userId == null ? null : `사람${userId}`,
})

/** 검증을 모두 통과하는 입력 — 각 테스트가 필요한 곳만 덮는다. */
const check = (over: Partial<ComposeCheck> = {}): ComposeCheck => ({
  form: { id: 1, enabled: true },
  title: '장비 구매',
  body: '',
  fields: [],
  inputs: {},
  steps: [step(2)],
  drafterId: 1,
  ...over,
})

/** 칸 하나만 있는 양식의 임시 저장 오류 문구. */
const draftFieldError = (f: FormField, input: ComposeCheck['inputs'][string]) =>
  validateDraft(check({ fields: [f], inputs: { [f.key]: input } }))?.fields[f.key]

describe('toFieldValues', () => {
  it('MONEY 는 쉼표를 뗀 수, NUMBER 는 문자열 그대로, USER 는 id 로 보낸다', () => {
    const fields = [field('money', 'MONEY'), field('number', 'NUMBER'), field('user', 'USER')]
    expect(toFieldValues(fields, { money: '3,420,000', number: '1.5', user: 7 })).toEqual({
      money: 3420000,
      number: '1.5',
      user: 7,
    })
  })

  it('큰 NUMBER 는 자릿수를 잃지 않는다', () => {
    const big = '123456789012345678901234567890'
    expect(toFieldValues([field('n', 'NUMBER')], { n: big })).toEqual({ n: big })
  })

  it('빈 문자열·빈 기간·고르지 않은 사람·정의에 없는 키는 싣지 않는다', () => {
    const fields = [field('t', 'TEXT'), field('m', 'MONEY'), field('r', 'DATE_RANGE'), field('u', 'USER')]
    expect(toFieldValues(fields, { t: '  ', m: '', r: { start: '', end: '' }, u: null, gone: '옛 값' })).toEqual({})
  })
})

describe('toInputs', () => {
  const fields = [
    field('text', 'TEXT'),
    field('area', 'TEXTAREA'),
    field('number', 'NUMBER'),
    field('money', 'MONEY'),
    field('date', 'DATE'),
    field('range', 'DATE_RANGE'),
    field('select', 'SELECT', { options: ['가', '나'] }),
    field('user', 'USER'),
  ]

  it('저장된 값을 다시 보내면 8종 모두 같은 값이다', () => {
    const values = {
      text: '한 줄',
      area: '여러\n줄',
      number: '1.5',
      money: 3420000,
      date: '2026-12-22',
      range: { start: '2026-12-22', end: '2026-12-23' },
      select: '나',
      user: 7,
    }
    const inputs = toInputs(fields, values)
    expect(inputs.money).toBe('3,420,000')
    expect(toFieldValues(fields, inputs)).toEqual(values)
  })

  it('값이 없는 칸은 종류에 맞는 빈 값이다', () => {
    expect(toInputs(fields, {})).toEqual({
      text: '',
      area: '',
      number: '',
      money: '',
      date: '',
      range: { start: '', end: '' },
      select: '',
      user: null,
    })
  })

  it('쪼갤 수 없는 큰 금액은 모양을 바꾸지 않아 검증에 걸린다', () => {
    const f = field('money', 'MONEY')
    const inputs = toInputs([f], { money: 1e21 })
    expect(draftFieldError(f, inputs.money)).toMatch(/^숫자를 입력해 주세요/)
  })
})

describe('validateDraft', () => {
  it('제목·필수 칸·결재선이 비어도 통과한다', () => {
    const fields = [field('금액', 'MONEY', { required: true })]
    expect(validateDraft(check({ title: '', fields, inputs: {}, steps: [] }))).toBeNull()
  })

  it('사람 없는 단계·기안자 본인·중복·꺼진 양식은 보지 않는다', () => {
    const steps = [step(null), step(1), step(2), step(2)]
    expect(validateDraft(check({ form: { id: 1, enabled: false }, steps }))).toBeNull()
  })

  it('양식이 없으면 만들 수 없다', () => {
    expect(validateDraft(check({ form: null }))?.form).toBe('양식을 선택해 주세요')
  })

  it('결재선은 20단계까지다', () => {
    const steps = Array.from({ length: 21 }, (_, i) => step(i + 2))
    expect(validateDraft(check({ steps }))?.line).toBe('결재선은 20단계까지 만들 수 있습니다')
    expect(validateDraft(check({ steps: steps.slice(1) }))).toBeNull()
  })

  it('기간은 양쪽이 있고 순서가 맞아야 한다', () => {
    const f = field('r', 'DATE_RANGE')
    expect(draftFieldError(f, { start: '2026-12-22', end: '' })).toBe('시작일과 종료일을 모두 입력해 주세요')
    expect(draftFieldError(f, { start: '', end: '2026-12-22' })).toBe('시작일과 종료일을 모두 입력해 주세요')
    expect(draftFieldError(f, { start: '2026-12-23', end: '2026-12-22' })).toBe('종료일이 시작일보다 빠릅니다')
    expect(draftFieldError(f, { start: '2026-12-22', end: '2026-12-22' })).toBeUndefined()
  })

  it('없는 날짜는 막는다', () => {
    expect(draftFieldError(field('d', 'DATE'), '2026-02-30')).toBe('날짜를 올바르게 입력해 주세요')
    expect(draftFieldError(field('d', 'DATE'), '20260-01-01')).toBe('날짜를 올바르게 입력해 주세요')
  })

  it('받아들인 NUMBER 는 JSON 수로 다시 받아도 같은 수다 — 15자리를 넘으면 막는다', () => {
    const f = field('n', 'NUMBER')
    expect(toInputs([f], { n: Number('123456789012345') })).toEqual({ n: '123456789012345' })
    // 반올림된 값이 저장돼 있던 원래 값을 말없이 덮어쓰지 않는다.
    const reopened = String(toInputs([f], { n: Number('12345678901234567890') }).n)
    expect(draftFieldError(f, reopened)).toBe('숫자를 입력해 주세요(15자리까지)')
  })

  it('NUMBER 는 서버가 받는 숫자 모양과 자릿수만 통과한다', () => {
    const f = field('n', 'NUMBER')
    for (const ok of ['0', '-1.5', '.5', '1e3', '9'.repeat(15), '1e29', '0.0000000001', '1.50000000000']) {
      expect(draftFieldError(f, ok), ok).toBeUndefined()
    }
    for (const bad of ['abc', '1,000', '0x10', 'Infinity', '.', '9'.repeat(16), '1.234567890123456', '9'.repeat(31), '0.00000000001', '1e1000000000']) {
      expect(draftFieldError(f, bad), bad).toMatch(/^숫자를 입력해 주세요/)
    }
  })

  it('MONEY 는 정확히 담을 수 있는 0 이상 정수만 통과한다', () => {
    const f = field('m', 'MONEY')
    expect(draftFieldError(f, '9,007,199,254,740,991')).toBeUndefined()
    for (const bad of ['9,007,199,254,740,992', '9,007,199,254,740,992.00', '-', '.', 'abc']) {
      expect(draftFieldError(f, bad), bad).toMatch(/^숫자를 입력해 주세요/)
    }
  })

  it('MONEY 의 0 이 아닌 소수는 임시 저장·상신 모두 막는다', () => {
    const f = field('m', 'MONEY')
    for (const bad of ['1.5', '1,234.05', '.5']) {
      expect(draftFieldError(f, bad), bad).toBe('원 단위로 입력해 주세요')
      expect(validateSubmit(check({ fields: [f], inputs: { m: bad } }))?.fields.m, bad).toBe('원 단위로 입력해 주세요')
    }
  })

  it('MONEY 의 비었거나 0 뿐인 소수는 정수로 보낸다', () => {
    const f = field('m', 'MONEY')
    for (const ok of ['1,234.00', '1,234.', '1,234']) {
      expect(draftFieldError(f, ok), ok).toBeUndefined()
      expect(toFieldValues([f], { m: ok }), ok).toEqual({ m: 1234 })
    }
  })

  it('TEXT 는 200자, TEXTAREA 는 5000자까지다(코드 포인트 기준)', () => {
    expect(draftFieldError(field('t', 'TEXT'), '😀'.repeat(200))).toBeUndefined()
    expect(draftFieldError(field('t', 'TEXT'), '가'.repeat(201))).toBe('200자 이내로 입력해 주세요')
    expect(draftFieldError(field('a', 'TEXTAREA'), '가'.repeat(5000))).toBeUndefined()
    expect(draftFieldError(field('a', 'TEXTAREA'), '가'.repeat(5001))).toBe('5000자 이내로 입력해 주세요')
  })

  it('목록에 없는 선택 값은 막는다', () => {
    const f = field('s', 'SELECT', { options: ['가'] })
    expect(draftFieldError(f, '나')).toBe('목록에서 다시 골라 주세요')
  })

  it('제목 200자·본문 100,000자를 넘으면 오류다', () => {
    expect(validateDraft(check({ title: '가'.repeat(200), body: '가'.repeat(100_000) }))).toBeNull()
    const errors = validateDraft(check({ title: '가'.repeat(201), body: '가'.repeat(100_001) }))
    expect(errors?.title).toBe('제목은 200자 이내로 입력해 주세요')
    expect(errors?.body).toBe('본문은 100000자 이내로 입력해 주세요')
  })
})

describe('validateSubmit', () => {
  it('모두 맞으면 null', () => {
    expect(validateSubmit(check({ steps: [step(2), step(3, 'AGREEMENT'), step(4, 'REFERENCE')] }))).toBeNull()
  })

  it('제목이 공백이면 막는다', () => {
    expect(validateSubmit(check({ title: '  ' }))?.title).toBe('제목을 입력해 주세요')
  })

  it('필수 칸이 비면 칸 이름을 알린다', () => {
    const fields = [field('amount', 'MONEY', { label: '금액', required: true })]
    expect(validateSubmit(check({ fields, inputs: { amount: '' } }))?.fields.amount).toBe(
      '필수 칸을 입력해 주세요: 금액',
    )
  })

  it('모양 오류도 함께 알린다', () => {
    const fields = [field('n', 'NUMBER', { required: true })]
    expect(validateSubmit(check({ fields, inputs: { n: 'abc' } }))?.fields.n).toBe('숫자를 입력해 주세요')
  })

  it.each([
    ['결재 단계 없음', [step(2, 'REFERENCE')], '결재자를 지정해 주세요'],
    ['빈 결재선', [], '결재자를 지정해 주세요'],
    ['사람 없는 단계', [step(2), step(null)], '2번째 결재선 단계의 사람을 골라 주세요'],
    // 번호는 보기 화면처럼 결재·합의만 센다 — 앞의 참조는 세지 않는다.
    ['참조 뒤의 결재 단계', [step(3, 'REFERENCE'), step(null), step(2)], '1번째 결재선 단계의 사람을 골라 주세요'],
    ['사람 없는 참조', [step(2), step(null, 'REFERENCE')], '참조할 사람을 골라 주세요'],
    ['기안자 본인', [step(1)], '기안자 본인은 결재선에 넣을 수 없습니다'],
    ['중복', [step(2), step(2, 'REFERENCE')], '같은 사람을 결재선에 두 번 넣을 수 없습니다'],
  ])('결재선: %s', (_name, steps, message) => {
    expect(validateSubmit(check({ steps }))?.line).toBe(message)
  })

  it('꺼진 양식과 양식 없음을 막는다', () => {
    expect(validateSubmit(check({ form: { id: 1, enabled: false } }))?.form).toBe(
      '사용이 중지된 양식입니다. 다른 양식을 골라 주세요',
    )
    expect(validateSubmit(check({ form: null }))?.form).toBe('양식을 선택해 주세요')
  })
})

describe('nextBody', () => {
  it('빈 본문과 앞 기본 글 그대로면 새 기본 글로 바꾼다', () => {
    expect(nextBody('', '앞', '새')).toBe('새')
    expect(nextBody(' \n', '앞', '새')).toBe('새')
    expect(nextBody('앞', '앞', '새')).toBe('새')
  })

  it('고친 본문은 그대로 둔다', () => {
    expect(nextBody('앞 고침', '앞', '새')).toBe('앞 고침')
  })
})

describe('formatMoneyInput', () => {
  it.each([
    ['3420000', '3,420,000'],
    ['3,420,0000', '34,200,000'],
    ['12원', '12'],
    ['007', '7'],
    ['0', '0'],
    ['abc', ''],
    ['1234.', '1,234.'],
    ['1234.50', '1,234.50'],
    ['1,234.00', '1,234.00'],
    ['1.2.3', '1.23'],
    ['0.5', '0.5'],
    ['.5', '.5'],
    ['1234.5678원', '1,234.5678'],
    ['-50,000', '-50,000'],
    ['−50000', '-50,000'],
    ['₩ -50,000.5', '-50,000.5'],
    ['-', '-'],
    ['50-000', '50,000'],
    ['–50,000', '-50,000'],
    ['-50,000', '-50,000'],
    ['(50,000)', '-50,000'],
    ['금액 -50,000원', '-50,000'],
    ['공급가 - 50,000원', '50,000'],
  ])('%s → %s', (raw, shown) => {
    expect(formatMoneyInput(raw)).toBe(shown)
  })
})

describe('lineRequest', () => {
  it('사람 없는 단계를 빼고 순서를 지킨다', () => {
    expect(lineRequest([step(3, 'AGREEMENT'), step(null), step(2)])).toEqual([
      { kind: 'AGREEMENT', userId: 3 },
      { kind: 'APPROVAL', userId: 2 },
    ])
  })
})

describe('작성 내용', () => {
  const fields = [field('amount', 'MONEY')]
  const doc = createApprovalDocument({ status: 'DRAFT', fields, fieldValues: { amount: 12000 } })

  it('저장된 결재선은 손댄 것으로, 빈 결재선은 기본값을 따르게(null) 읽는다', () => {
    expect(draftOfDocument(doc).steps).toEqual([
      { kind: 'AGREEMENT', userId: 3, userName: '이합의' },
      { kind: 'APPROVAL', userId: 4, userName: '박결재' },
      { kind: 'REFERENCE', userId: 5, userName: '최참조' },
    ])
    expect(draftOfDocument({ ...doc, line: [] }).steps).toBeNull()
  })

  it('같은 금액의 다른 표기·빈 칸은 바뀐 것이 아니고, 값·부서·결재선이 다르면 바뀐 것이다', () => {
    const saved = draftOfDocument(doc)
    const typed = (value: unknown) => ({ ...saved, inputs: { [doc.formId]: { amount: value } } })
    expect(isSameDraft(saved, typed('12,000'), fields)).toBe(true)
    expect(isSameDraft(typed(''), { ...saved, inputs: {} }, fields)).toBe(true)
    expect(isSameDraft(saved, typed('12,001'), fields)).toBe(false)
    expect(isSameDraft(saved, { ...saved, deptId: 20 }, fields)).toBe(false)
    expect(isSameDraft(saved, { ...saved, steps: null }, fields)).toBe(false)
  })
})

describe('moneyCaret — 금액을 꾸민 뒤 커서 자리', () => {
  // | 가 커서다.
  it.each([
    ['가운데 숫자를 지움', '1,|34,567', '1|34,567'],
    ['가운데에 숫자를 넣음', '1,29|34,567', '12,9|34,567'],
    ['쉼표만 지움 — 다음 백스페이스가 숫자를 지우게 쉼표 앞', '1|234', '1|,234'],
    ['끝에 이어 침', '1,2345|', '12,345|'],
    ['맨 앞', '|1234', '|1,234'],
    ['앞의 0 이 떨어짐', '0|1234', '|1,234'],
  ])('%s', (_, before, after) => {
    const raw = before.replace('|', '')
    const formatted = formatMoneyInput(raw)
    const at = moneyCaret(raw, before.indexOf('|'), formatted, false)
    expect(formatted.slice(0, at) + '|' + formatted.slice(at)).toBe(after)
  })

  it('Delete 로 쉼표를 지우면 쉼표 뒤로 간다', () => {
    expect(moneyCaret('1234', 1, '1,234', true)).toBe(2)
  })
})

describe('음수 금액', () => {
  it('붙여 넣은 음수는 양수로 바뀌지 않고 임시 저장·상신 모두 막힌다', () => {
    const f = field('m', 'MONEY')
    const m = formatMoneyInput('-50,000')
    expect(draftFieldError(f, m)).toBe('0 이상의 금액을 입력해 주세요')
    expect(validateSubmit(check({ fields: [f], inputs: { m } }))?.fields.m).toBe('0 이상의 금액을 입력해 주세요')
  })
})

describe('refusedFieldUser', () => {
  it('사람 칸을 거절한 문구의 번호만 읽는다', () => {
    expect(refusedFieldUser('선택할 수 없는 사용자입니다: 12')).toBe(12)
    expect(refusedFieldUser('결재선에 넣을 수 없는 사용자입니다: 12')).toBeNull()
    expect(refusedFieldUser('상신하지 못했습니다')).toBeNull()
  })
})

describe('nameFieldUser', () => {
  it('아는 이름만 바꾸고 다른 문구는 그대로 둔다', () => {
    const nameOf = (id: number) => (id === 12 ? '김재무' : undefined)
    expect(nameFieldUser('선택할 수 없는 사용자입니다: 12', nameOf)).toBe('선택할 수 없는 사용자입니다: 김재무')
    expect(nameFieldUser('선택할 수 없는 사용자입니다: 9', nameOf)).toBe('선택할 수 없는 사용자입니다: 9')
    expect(nameFieldUser('다른 오류: 12', nameOf)).toBe('다른 오류: 12')
  })
})

describe('nameLineUser', () => {
  it('결재선에 있는 사용자의 번호만 이름으로 바꾼다', () => {
    const head = '결재선에 넣을 수 없는 사용자입니다: '
    expect(nameLineUser(head + '2', [step(1), step(2)])).toBe(head + '사람2')
    expect(nameLineUser(head + '9', [step(2)])).toBe(head + '9')
    expect(nameLineUser('다른 오류: 2', [step(2)])).toBe('다른 오류: 2')
  })
})
