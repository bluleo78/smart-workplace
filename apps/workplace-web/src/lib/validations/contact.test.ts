// 외부 연락처 이메일 판정 — 서버 EMAIL_FORMAT(WP-2832 도메인, WP-2837 로컬 파트)과 같은 경계에서 거절·통과하는지 지킨다.
import { describe, expect, it } from 'vitest'

import {
  buildExternalContactSchema,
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
    'a b@x.com',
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
  it('점이 많은 아주 긴 로컬 파트도 멈추지 않고 거절한다', () => {
    expect(isValidContactEmail('a.'.repeat(5000) + 'a@x.com')).toBe(false)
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
  ])(
    '%s 는 통과한다(빈 값·ASCII 밖 글자는 서버 안내에 맡김)',
    (value) => {
      expect(isValidContactEmail(value)).toBe(true)
    },
  )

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
    expect(toUpdateContactBody(form('"a"@x.com'), ' "a"@x.com ')).not.toHaveProperty('email')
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

  it('이메일이 그대로면 PATCH 바디에서 빼고 나머지는 그대로 보낸다', () => {
    expect(toUpdateContactBody(form('"a"@x.com'), '"a"@x.com')).toEqual({
      name: '박외부',
      phone: '010-1234-5678',
      organization: '',
      title: '',
      notes: '',
      visibility: 'SHARED',
    })
  })

  it('이메일을 바꾸거나 비우면 바디에 넣는다', () => {
    expect(toUpdateContactBody(form('new@x.com'), '"a"@x.com')).toMatchObject({ email: 'new@x.com' })
    expect(toUpdateContactBody(form(''), '"a"@x.com')).toMatchObject({ email: '' })
  })

  it('저장된 이메일이 없고 칸도 비었으면 보낼 것이 없어 뺀다', () => {
    expect(toUpdateContactBody(form(''), null)).not.toHaveProperty('email')
  })
})
