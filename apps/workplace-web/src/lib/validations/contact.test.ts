// 외부 연락처 이메일 판정 — 서버 EMAIL_FORMAT(WP-2832)과 같은 경계에서 거절·통과하는지 지킨다.
import { describe, expect, it } from 'vitest'

import { externalContactSchema, isValidContactEmail } from './contact'

describe('isValidContactEmail (WP-2832)', () => {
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
  ])('도메인 형식이 아닌 %s 는 거절한다', (value) => {
    expect(isValidContactEmail(value)).toBe(false)
  })

  it.each(['', 'p@x.com', 'first.last+tag@sub.example.co.kr', 'a@my-host.co.kr', 'a@123.com', 'a@х.com'])(
    '%s 는 통과한다(빈 값·ASCII 밖 글자는 서버 안내에 맡김)',
    (value) => {
      expect(isValidContactEmail(value)).toBe(true)
    },
  )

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
