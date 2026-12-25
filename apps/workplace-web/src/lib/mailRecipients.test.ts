import { describe, expect, it } from 'vitest'

import {
  parseAddressList,
  parseRecipientInput,
  recipientAddressLabel,
  recipientDisplayName,
  recipientShortName,
  replyAllCc,
  summarizeRecipients,
} from './mailRecipients'

describe('parseAddressList', () => {
  it('이름 있는 주소·주소만·따옴표 안 쉼표를 사람 단위로 나눈다', () => {
    expect(parseAddressList('홍길동 <hong@example.com>, "김, 철수" <kim@example.com>; ops@example.com')).toEqual([
      { name: '홍길동', address: 'hong@example.com' },
      { name: '김, 철수', address: 'kim@example.com' },
      { name: null, address: 'ops@example.com' },
    ])
  })

  it('주소 없는 그룹 표기는 받는 사람이 아니다', () => {
    expect(parseAddressList('undisclosed-recipients:;')).toEqual([])
    expect(parseAddressList('"Undisclosed recipients": ;, a@b.c')).toEqual([{ name: null, address: 'a@b.c' }])
    expect(parseAddressList('"list@corp":;')).toEqual([])
    // 그룹 표기(세미콜론으로 닫음)가 아니면 잘못 쓴 주소로 남겨 오류 칩으로 알린다
    expect(parseAddressList('foo:, a@b.c').map((r) => r.address)).toEqual(['foo:', 'a@b.c'])
  })

  it('닫히지 않은 꺾쇠 뒤의 구분자도 나눈다 — 여러 주소가 한 수신인으로 묶이지 않게 (WP-945)', () => {
    expect(parseAddressList('Kim <kim@x.com, lee@y.com').map((r) => r.address)).toEqual(['Kim <kim@x.com', 'lee@y.com'])
  })
  it('빈 값·빈 토큰은 버린다', () => {
    expect(parseAddressList(null)).toEqual([])
    expect(parseAddressList(' , a@b.c ,')).toEqual([{ name: null, address: 'a@b.c' }])
  })

  it('줄이 접힌 헤더도 한 사람으로 읽고, 인코딩된 이름은 원문 그대로 둔다', () => {
    expect(parseAddressList('"Global Logistics Partnership and\r\n Integration Team" <team@example.com>')).toEqual([
      { name: 'Global Logistics Partnership and Integration Team', address: 'team@example.com' },
    ])
    expect(parseAddressList('=?utf-8?Q?Kim=2C_Lee?= <kim@example.com>, a@example.com')).toEqual([
      { name: '=?utf-8?Q?Kim=2C_Lee?=', address: 'kim@example.com' },
      { name: null, address: 'a@example.com' },
    ])
  })
})

// IMAP 메일의 받는사람은 헤더 원문(RFC 2047 인코딩)으로 저장된다 — 화면에 보일 때만 푼다(WP-3537).
describe('recipientDisplayName', () => {
  const shown = (name: string | null) => recipientDisplayName({ name, address: 'a@example.com' })

  it('인코딩된 이름(B·Q)을 문자셋에 맞춰 푼다', () => {
    expect(shown('=?UTF-8?B?7ZmN6ri464+Z?=')).toBe('홍길동')
    expect(shown('=?utf-8?Q?Kim=2C_Lee?=')).toBe('Kim, Lee')
    expect(shown('홍길동')).toBe('홍길동')
    expect(shown(null)).toBeNull()
  })

  it('풀고 나니 빈 이름이면 이름이 없는 것으로 본다 — 주소가 대신 보이게', () => {
    expect(shown('=?UTF-8?B??=')).toBeNull()
    expect(shown('=?utf-8?Q?_?=')).toBeNull()
  })

  it.each(['EUC-KR', 'cp949', 'MS949', 'x-windows-949', 'ks_c_5601-1987'])('한글 문자셋 %s 를 푼다', (charset) => {
    expect(shown('=?' + charset + '?B?yKux5rW/?=')).toBe('홍길동')
  })

  it('여러 조각으로 나뉜 이름은 이어 붙이고, 글자 중간에서 잘린 조각도 푼다', () => {
    // 「홍길동」 9바이트를 4 + 5 바이트로 나눈 조각
    expect(shown('=?UTF-8?B?7ZmN6g==?= =?UTF-8?B?uLjrj5k=?=')).toBe('홍길동')
    // ISO-2022-JP 는 조각마다 문자 모드를 켜고 끈다 — 바이트를 먼저 합치면 풀리지 않는다
    expect(shown('=?ISO-2022-JP?B?GyRCOzNFRBsoQg==?= =?ISO-2022-JP?B?GyRCQkBPOhsoQg==?=')).toBe('山田太郎')
    // 글자 모드를 켠 채로 조각을 나누는 발신기도 있다 — 둘째 조각만 풀면 오류 없이 영문자로 읽힌다
    expect(shown('=?ISO-2022-JP?B?GyRCOzNFRA==?= =?ISO-2022-JP?B?QkBPOhsoQg==?=')).toBe('山田太郎')
    // 공백 없이 붙여 쓰는 발신기도 있다
    expect(shown('=?UTF-8?B?7ZmN6g==?==?UTF-8?B?uLjrj5k=?=')).toBe('홍길동')
  })

  it('모르는 문자셋·깨진 인코딩·끝이 잘린 바이트는 원문 그대로 둔다', () => {
    for (const raw of ['=?x-unknown?B?7ZmN?=', '=?UTF-8?B?%%%?=', '=?UTF-8?B?7ZmN6g==?=']) expect(shown(raw)).toBe(raw)
  })

  it('요약의 이름에도 쓴다', () => {
    expect(recipientShortName({ name: '=?UTF-8?B?7ZmN6ri464+Z?=', address: 'hong@example.com' })).toBe('홍길동')
  })
})

describe('summarizeRecipients', () => {
  const to = parseAddressList('홍길동 <hong@example.com>, a@example.com, b@example.com')
  const cc = parseAddressList('c@example.com, d@example.com')

  it('받는사람은 첫 사람 이름 + 외 N명, 참조는 인원수', () => {
    expect(summarizeRecipients(to, cc, [])).toBe('받는사람 홍길동 외 2명 · 참조 2명')
  })

  it('이름이 없으면 주소 로컬파트, 한 명이면 "외" 없이', () => {
    expect(recipientShortName({ name: null, address: 'devops-team@example.com' })).toBe('devops-team')
    expect(summarizeRecipients(parseAddressList('qa@example.com'), [], cc)).toBe('받는사람 qa · 숨은참조 2명')
  })

  it('아무도 없으면 빈 문자열', () => {
    expect(summarizeRecipients([], [], [])).toBe('')
  })
})

describe('replyAllCc', () => {
  it('따옴표 안 쉼표가 든 수신자를 한 사람으로 두고, 나·보낸 사람·중복을 뺀다', () => {
    const to = '"김, 철수" <kim@example.com>, 나 <Me@example.com>'
    const cc = '홍길동 <hong@example.com>; sender@example.com; KIM@example.com'
    // 이름에 쉼표가 있으면 따옴표로 감싸 작성창 입력으로 다시 나눠도 한 사람으로 남는다.
    expect(replyAllCc(to, cc, 'me@example.com', 'sender@example.com')).toEqual([
      '"김, 철수" <kim@example.com>',
      '홍길동 <hong@example.com>',
    ])
  })

  // 작성창에는 저장된 표기를 그대로 넘긴다(WP-3537) — 서버는 ASCII 뿐인 이름을 손대지 않아 인코딩된 이름이 두 번 인코딩되지 않고 나간다(WP-3580).
  it('인코딩된 이름은 풀지 않고 원문 그대로 넘기고, 작성창에서 다시 나눠도 같다', () => {
    const to = '=?UTF-8?B?7ZmN6ri464+Z?= <hong@example.com>, =?UTF-8?B?7ZmN6g==?=\r\n =?UTF-8?B?uLjrj5k=?= <hong2@example.com>'
    const cc = '=?utf-8?Q?Team=3A_A?= <team@example.com>, =?utf-8?Q?Kim_=28Sales?= <kim@example.com>'
    const out = replyAllCc(to, cc)
    expect(out).toEqual([
      '=?UTF-8?B?7ZmN6ri464+Z?= <hong@example.com>',
      '=?UTF-8?B?7ZmN6g==?= =?UTF-8?B?uLjrj5k=?= <hong2@example.com>',
      '=?utf-8?Q?Team=3A_A?= <team@example.com>',
      '=?utf-8?Q?Kim_=28Sales?= <kim@example.com>',
    ])
    expect(parseRecipientInput(out.join(', '))).toEqual(out)
  })

  it('따옴표가 필요한 이름은 감싼 채 넘기고, 주소 없는 그룹은 넣지 않는다', () => {
    const out = replyAllCc('undisclosed-recipients:;', '"Team: Sales" <a@b.com>')
    expect(out).toEqual(['"Team: Sales" <a@b.com>'])
    expect(parseRecipientInput(out.join(', '))).toEqual(out)
  })

  it('받는사람·참조가 없으면 빈 목록', () => {
    expect(replyAllCc(null, null, 'me@example.com')).toEqual([])
  })
})

describe('recipientAddressLabel', () => {
  it('이름이 없으면 주소만, 구분자·따옴표·꺾쇠가 든 이름만 따옴표로 감싼다', () => {
    expect(recipientAddressLabel({ name: null, address: 'a@b.c' })).toBe('a@b.c')
    expect(recipientAddressLabel({ name: '홍길동', address: 'hong@x.com' })).toBe('홍길동 <hong@x.com>')
    expect(recipientAddressLabel({ name: '김, 철수', address: 'kim@x.com' })).toBe('"김, 철수" <kim@x.com>')
    expect(recipientAddressLabel({ name: 'A "B" C', address: 'abc@x.com' })).toBe('"A B C" <abc@x.com>')
  })

  // 서버의 주소 검사는 따옴표 없는 이름의 콜론·괄호 등을 문법으로 읽어 발송을 거절한다(WP-3537).
  it.each(['Team: Sales', 'Kim (Sales', 'Kim) Sales', 'a@b', '[공지] 총무'])('이름 「%s」 는 따옴표로 감싼다', (name) => {
    expect(recipientAddressLabel({ name, address: 'a@b.com' })).toBe(`"${name}" <a@b.com>`)
  })

  it('이름 안의 역슬래시는 닫는 따옴표를 깨므로 뺀다', () => {
    expect(recipientAddressLabel({ name: 'Kim\\', address: 'a@b.com' })).toBe('"Kim" <a@b.com>')
  })
})

describe('parseRecipientInput', () => {
  it('쉼표·세미콜론으로 나누던 동작은 그대로, 따옴표 안 쉼표만 지킨다', () => {
    expect(parseRecipientInput('a@x.com, b@x.com; c@x.com')).toEqual(['a@x.com', 'b@x.com', 'c@x.com'])
    expect(parseRecipientInput(' , a@x.com ,, ')).toEqual(['a@x.com'])
    expect(parseRecipientInput('"김, 철수" <kim@x.com>, 홍길동 <hong@x.com>')).toEqual([
      '"김, 철수" <kim@x.com>',
      '홍길동 <hong@x.com>',
    ])
  })

  it('전체답장 참조를 입력칸에 이어 붙였다가 다시 나눠도 같은 사람들이다(왕복)', () => {
    const cc = replyAllCc('"김, 철수" <kim@x.com>, 이영희 <lee@x.com>', null)
    expect(parseRecipientInput(cc.join(', '))).toEqual(cc)
  })
})
