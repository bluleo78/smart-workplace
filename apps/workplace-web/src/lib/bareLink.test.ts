// 「주소 그대로인 링크」 판정(WP-3174) — 라벨을 붙인 링크는 칩으로 바꾸지 않는다.
import { describe, expect, it } from 'vitest'

import { cutBareUrl, isBareLink } from './bareLink'

const URL_ = 'https://example.org/wiki/open/1'

describe('isBareLink', () => {
  it('글자가 주소와 같으면 참', () => {
    expect(isBareLink(URL_, URL_)).toBe(true)
  })

  it('끝 빗금 하나 차이는 무시한다', () => {
    expect(isBareLink(`${URL_}/`, URL_)).toBe(true)
    expect(isBareLink(URL_, `${URL_}/`)).toBe(true)
    expect(isBareLink(`${URL_}//`, URL_)).toBe(false)
  })

  it('인코딩된 한글 주소와 풀어 쓴 글자는 같다', () => {
    expect(isBareLink('https://example.org/%ED%95%9C%EA%B8%80', 'https://example.org/한글')).toBe(true)
  })

  it('라벨 링크는 거짓', () => {
    expect(isBareLink(URL_, '회의록')).toBe(false)
  })

  it('잘못된 % 는 던지지 않고 원문으로 비교한다', () => {
    expect(isBareLink('https://example.org/100%', 'https://example.org/100%')).toBe(true)
    expect(isBareLink('https://example.org/%E0%A4%A', '라벨')).toBe(false)
  })
})

const U = 'https://app.test/projects/WP/issues/1'

describe('cutBareUrl', () => {
  it.each([
    [`${U}에서`, U],
    [`${U}/에서`, `${U}/`],
    [`${U}(확인)`, U],
    [`${U}.(확인)`, U],
    [`${U}」에서`, U],
    [`${U}」(WP-12)`, U],
    [`${U})」에서`, U],
    [`${U}」「${U}」`, U],
    [`${U}?q=한글`, `${U}?q=한글`],
    [`${U}?q=「WP」`, `${U}?q=「WP」`],
    [`${U}#회의`, `${U}#회의`],
    [`${U}#comment-5에서`, `${U}#comment-5`],
    ['https://app.test/wiki/Foo_(bar)에서', 'https://app.test/wiki/Foo_(bar)'],
    // 물음표 뒤에 이어 쓴 말은 `이름=` 이 없으면 값이 아니다.
    [`${U}?확인해주세요`, U],
    [`${U}?tab=a&확인`, `${U}?tab=a&`],
    // 한글 값 뒤의 괄호·새 주소 앞에서 다시 끊는다.
    [`${U}#회의(확인필요)`, `${U}#회의`],
    [`${U}#회의-2차`, `${U}#회의-2차`],
    [`${U}?q=메모,${U}`, `${U}?q=메모`],
    [`${U}?q=메모&next=${U}`, `${U}?q=메모&next=${U}`],
    // 경로에서는 여는 낫표에서 끊는다.
    [`${U}「WP-12」`, U],
    [`${U}（OK）`, U],
    [`${U}?「WP-12」`, U],
    [`${U}#（OK）`, `${U}#`],
  ])('%s → %s', (text, url) => {
    expect(cutBareUrl(text)).toBe(url)
  })
})
