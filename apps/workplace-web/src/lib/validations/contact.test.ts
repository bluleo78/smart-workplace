// 외부 연락처 이메일 판정 — 서버 EMAIL_FORMAT(WP-2832 도메인, WP-2837 로컬 파트)과 같은 경계에서 거절·통과하는지 지킨다.
import { describe, expect, it } from 'vitest'

import { CONTACT_EMAIL_ASCII_MESSAGE, externalContactSchema, isValidContactEmail } from './contact'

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
