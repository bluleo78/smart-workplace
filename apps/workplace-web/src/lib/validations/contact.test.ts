// 외부 연락처 이메일 판정 — 서버 EMAIL_FORMAT(WP-2832 도메인, WP-2837 로컬 파트)과 같은 경계에서 거절·통과하는지 지킨다.
import { describe, expect, it } from 'vitest'

import {
  buildExternalContactSchema,
  CONTACT_EMAIL_ASCII_MESSAGE,
  type ExternalContactFormData,
  externalContactSchema,
  isValidContactEmail,
  toUpdateContactBody,
} from './contact'

describe('isValidContactEmail (WP-2832·WP-2837)', () => {
  it.each([
    '%%%@%%',
    'a@localhost',
    'user@example',
    'a@-x.com',
    'a@x-.com',
    'a@x.com.',
    'a@x..com',
    'kim@my_host.com',
    'a@127.0.0.1',
    'a@@x.com',
    'a..b@x.com',
    '.a@x.com',
    'a.@x.com',
    'a,b@x.com',
    'a<b@x.com',
    '"a"@x.com',
    'a'.repeat(65) + '@x.com',
    'a@' + 'b'.repeat(64) + '.com',
  ])('서버 형식(로컬 파트·도메인)에 맞지 않는 %s 는 거절한다', (value) => {
    expect(isValidContactEmail(value)).toBe(false)
  })

  // 아주 긴 값을 %s 로 찍으면 테스트 이름이 1만 자가 되므로 따로 짧은 이름을 준다.
  it('점이 많은 상한 가까운 로컬 파트도 멈추지 않고 거절한다', () => {
    expect(isValidContactEmail('a.'.repeat(120) + 'a@x.com')).toBe(false)
  })

  // WP-2869: 상한을 넘는 아주 긴 값은 형식 정규식까지 가지 않고 곧바로 통과시킨다(길이 문구는 max 가 맡는다).
  it('1만 자 넘는 값은 형식 판정 전에 길이로 넘긴다', () => {
    expect(isValidContactEmail('a.'.repeat(5000) + 'a@x.com')).toBe(true)
  })

  it.each([
    '',
    'p@x.com',
    'first.last+tag@sub.example.co.kr',
    'a@my-host.co.kr',
    'a@123.com',
    'a@х.com',
    'a'.repeat(64) + '@x.com',
    'a@' + 'b'.repeat(63) + '.com',
    "o'brien@x.com",
    'a_b-c@x.com',
    'a b@x.com',
    'a\tb@x.com',
  ])(
    '%j 는 통과한다(빈 값, 공백·제어·ASCII 밖 글자는 ASCII 규칙에 맡겨 형식 판정을 건너뜀)',
    (value) => {
      expect(isValidContactEmail(value)).toBe(true)
    },
  )

  // WP-2865: 공백·제어 문자가 섞인 값은 형식 판정이 아니라 ASCII 문구 하나로 거절한다(서버와 같은 경계).
  it.each([
    ['안쪽 공백', 'a b@x.com'],
    ['탭', 'a\tb@x.com'],
    ['제어 문자 U+0001', 'a\u0001b@x.com'],
    ['줄바꿈', 'a\nb@x.com'],
    ['DEL U+007F', 'a\u007Fb@x.com'],
    ['키릴 문자 х U+0445', 'a@х.com'],
    ['너비 0 공백 U+200B', 'a\u200Bb@x.com'],
  ])(
    '%s 가 섞인 값은 email 칸 ASCII 문구 하나로만 거절한다 (WP-2865)',
    (_description, value) => {
      const result = externalContactSchema.safeParse({
        name: '박외부',
        email: value,
        phone: '',
        organization: '',
        title: '',
        notes: '',
        visibility: 'SHARED',
      })
      expect(result.success).toBe(false)
      const emailIssues = result.error?.issues.filter((issue) => issue.path[0] === 'email') ?? []
      expect(emailIssues).toHaveLength(1)
      expect(emailIssues[0]?.message).toBe(CONTACT_EMAIL_ASCII_MESSAGE)
    },
  )

  // WP-2865: 앞뒤 공백은 trim 으로 먼저 사라지므로 정상 주소로 통과한다.
  it('앞뒤 공백이 있는 정상 주소는 trim 뒤 통과한다 (WP-2865)', () => {
    const result = externalContactSchema.safeParse({
      name: '박외부',
      email: '  p@x.com  ',
      phone: '',
      organization: '',
      title: '',
      notes: '',
      visibility: 'SHARED',
    })
    expect(result.success).toBe(true)
  })

  it('스키마가 점이 겹친 로컬 파트를 칸 오류로 돌려준다(WP-2837)', () => {
    const result = externalContactSchema.safeParse({
      name: '박외부',
      email: 'a..b@x.com',
      phone: '',
      organization: '',
      title: '',
      notes: '',
      visibility: 'SHARED',
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]).toMatchObject({ path: ['email'], message: '유효한 이메일을 입력하세요' })
  })

  it('스키마가 잘못된 도메인을 칸 오류로 돌려준다', () => {
    const result = externalContactSchema.safeParse({
      name: '박외부',
      email: 'kim@my_host.com',
      phone: '',
      organization: '',
      title: '',
      notes: '',
      visibility: 'SHARED',
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]).toMatchObject({ path: ['email'], message: '유효한 이메일을 입력하세요' })
  })
})

// 규칙을 좁히기 전에 저장된 이메일(따옴표 로컬 파트 등)을 그대로 둔 수정이 막히지 않는지 지킨다(WP-2837 리뷰 후속).
describe('저장된 이메일을 그대로 둔 수정 (WP-2837 리뷰 후속)', () => {
  const form = (email: string): ExternalContactFormData => ({
    name: '박외부',
    email,
    phone: '010-1234-5678',
    organization: '',
    title: '',
    notes: '',
    visibility: 'SHARED',
  })

  it('저장된 따옴표 이메일 그대로면 수정 스키마가 통과시킨다', () => {
    expect(buildExternalContactSchema('"a"@x.com').safeParse(form('"a"@x.com')).success).toBe(true)
  })

  it('앞뒤 공백만 붙여도 다듬은 값이 저장된 값과 같으면 통과한다', () => {
    expect(buildExternalContactSchema('"a"@x.com').safeParse(form('  "a"@x.com ')).success).toBe(true)
  })

  it('저장된 값에 앞뒤 공백이 남아 있어도 그대로 둔 이메일로 본다', () => {
    expect(buildExternalContactSchema(' "a"@x.com ').safeParse(form('"a"@x.com')).success).toBe(true)
    expect(toUpdateContactBody(form('"a"@x.com'), form(' "a"@x.com '), form(' "a"@x.com '))).not.toHaveProperty('email')
  })

  it('다른 잘못된 이메일로 바꾸면 수정 스키마도 칸 오류로 돌려준다', () => {
    const result = buildExternalContactSchema('"a"@x.com').safeParse(form('"b"@x.com'))
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]).toMatchObject({ path: ['email'], message: '유효한 이메일을 입력하세요' })
  })

  it('저장된 이메일이 없으면(만들기·빈 값) 예전처럼 형식을 판정한다', () => {
    expect(buildExternalContactSchema(null).safeParse(form('"a"@x.com')).success).toBe(false)
    expect(buildExternalContactSchema('').safeParse(form('"a"@x.com')).success).toBe(false)
  })

  it('바뀐 칸만 PATCH 바디에 넣는다(WP-3637)', () => {
    const base = form('"a"@x.com')
    expect(toUpdateContactBody(base, base, base)).toEqual({})
    const next = { ...base, notes: '새 메모', visibility: 'PERSONAL' as const }
    expect(toUpdateContactBody(next, base, next)).toEqual({
      notes: '새 메모',
      visibility: 'PERSONAL',
    })
  })

  it('지나가기만 한 칸(입력값이 저장된 값 그대로)은 저장값에 앞뒤 공백이 있어도 보내지 않는다', () => {
    const data = form('"a"@x.com')
    const stored = { ...data, name: ` ${data.name} `, phone: `${data.phone} ` }
    expect(toUpdateContactBody(data, stored, stored)).toEqual({})
  })

  it('공백·빈 줄만 덧붙여 다듬으면 저장된 값과 같은 칸은 보내지 않는다(남이 고친 값을 옛 값으로 덮지 않게)', () => {
    const base = { ...form(''), notes: '메모' }
    expect(toUpdateContactBody(base, base, { ...base, phone: `${base.phone} `, notes: '메모\n' })).toEqual({})
  })

  it('한 줄 칸의 저장값에 있던 줄바꿈을 브라우저가 지운 것은 고친 것이 아니다', () => {
    const data = form('')
    const stored = { ...data, phone: `${data.phone}\n` }
    expect(toUpdateContactBody(data, stored, data)).toEqual({})
  })

  it('앞뒤 빈 줄만 지운 메모는 고친 값이라 보낸다', () => {
    const data = { ...form(''), notes: '메모' }
    expect(toUpdateContactBody(data, { ...data, notes: '\n메모\n\n' }, data)).toEqual({ notes: '메모' })
  })

  it('줄바꿈 표기(CRLF·CR)만 다른 메모는 바뀌지 않은 것으로 본다', () => {
    const base = { ...form(''), notes: 'a\r\nb\rc' }
    const lf = { ...base, notes: 'a\nb\nc' }
    expect(toUpdateContactBody(lf, base, lf)).toEqual({})
  })

  it('이메일을 바꾸거나 비우면 바디에 넣는다', () => {
    expect(toUpdateContactBody(form('new@x.com'), form('"a"@x.com'), form('new@x.com'))).toEqual({ email: 'new@x.com' })
    expect(toUpdateContactBody(form(''), form('"a"@x.com'), form(''))).toEqual({ email: '' })
  })

  it('비운 칸은 빈 문자열로 보낸다', () => {
    const base = form('')
    const cleared = { ...base, phone: '' }
    expect(toUpdateContactBody(cleared, base, cleared)).toEqual({ phone: '' })
  })
})

// WP-2869: 255자를 넘는 이메일은 길이 문구 하나로만 거절한다(형식·ASCII 판정은 건너뛴다).
describe('255자를 넘는 이메일 (WP-2869)', () => {
  const base = { name: '박외부', phone: '', organization: '', title: '', notes: '', visibility: 'SHARED' as const }
  // 정확히 256자(trim 뒤)인 세 값 — ASCII, 안쪽 공백, 키릴 문자
  const longAscii = 'a'.repeat(250) + '@x.com'
  const longSpace = 'a'.repeat(120) + ' ' + 'b'.repeat(129) + '@x.com'
  const longCyrillic = '\u0430'.repeat(250) + '@x.com'

  it.each([
    ['ASCII', longAscii],
    ['안쪽 공백', longSpace],
    ['키릴 문자', longCyrillic],
  ])('%s 256자 이메일은 email 칸 길이 문구 하나만 낸다', (_description, value) => {
    expect(value.length).toBe(256)
    const result = externalContactSchema.safeParse({ ...base, email: value })
    expect(result.success).toBe(false)
    const emailIssues = result.error?.issues.filter((issue) => issue.path[0] === 'email') ?? []
    expect(emailIssues).toHaveLength(1)
    expect(emailIssues[0]?.message).toBe('255자 이내')
  })

  it('정확히 255자인 정상 주소는 통과한다', () => {
    const local = 'a'.repeat(64)
    const domain = 'b'.repeat(63) + '.' + 'c'.repeat(63) + '.' + 'd'.repeat(58) + '.com'
    const value = local + '@' + domain
    expect(value.length).toBe(255)
    const result = externalContactSchema.safeParse({ ...base, email: value })
    expect(result.success).toBe(true)
  })
})

// 2,000자를 넘는 옛 메모를 고치지 않았으면 다른 칸을 저장할 수 있어야 한다(WP-3660).
describe('저장된 긴 메모를 그대로 둔 수정 (WP-3660)', () => {
  const LONG = '가'.repeat(2001)
  const TOO_LONG_MESSAGE = '메모는 2000자 이하여야 합니다'
  // 나머지 칸은 정상이고 메모만 바꾼 폼 값
  const form = (notes: string): ExternalContactFormData => ({
    name: '박외부',
    email: '',
    phone: '010-1',
    organization: '',
    title: '',
    notes,
    visibility: 'SHARED',
  })
  // notes 칸에 난 오류 문구만 모은다
  const noteErrors = (result: ReturnType<typeof externalContactSchema.safeParse>) =>
    result.error?.issues.filter((issue) => issue.path[0] === 'notes').map((issue) => issue.message) ?? []

  it('저장된 2,001자 메모 그대로면 통과한다', () => {
    expect(buildExternalContactSchema(null, LONG).safeParse(form(LONG)).success).toBe(true)
  })

  it('줄바꿈 표기만 다르거나 앞뒤 공백만 덧붙인 긴 메모도 그대로로 본다', () => {
    expect(buildExternalContactSchema(null, 'a\r\n' + LONG).safeParse(form('a\n' + LONG)).success).toBe(true)
    expect(buildExternalContactSchema(null, LONG).safeParse(form(LONG + '\n')).success).toBe(true)
  })

  it('저장된 값 앞뒤의 빈 줄은 그대로 두면 통과하고, 빈 줄만 지우면 고친 메모라 길이를 본다', () => {
    const stored = '\n' + LONG + '\n\n'
    expect(buildExternalContactSchema(null, stored).safeParse(form(stored)).success).toBe(true)
    expect(noteErrors(buildExternalContactSchema(null, stored).safeParse(form(LONG)))).toEqual([TOO_LONG_MESSAGE])
  })

  it('긴 메모를 다른 긴 메모로 고치면 길이 안내 하나를 낸다', () => {
    expect(noteErrors(buildExternalContactSchema(null, LONG).safeParse(form(LONG + '나')))).toEqual([TOO_LONG_MESSAGE])
  })

  it('만들기는 2,001자 메모를 거절하고, 다듬어 2,000자인 메모는 받는다', () => {
    expect(noteErrors(externalContactSchema.safeParse(form(LONG)))).toEqual([TOO_LONG_MESSAGE])
    expect(externalContactSchema.safeParse(form(' ' + '가'.repeat(2000) + ' ')).success).toBe(true)
  })

  it('통과시킨 긴 메모는 PATCH 바디에 넣지 않는다', () => {
    const base = form(LONG)
    const next = { ...base, phone: '010-2' }
    expect(toUpdateContactBody(next, base, next)).toEqual({ phone: '010-2' })
  })
})
