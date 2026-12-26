import { describe, expect, it } from 'vitest'

import { decodeHtmlBytes } from './htmlCharset'

/** '주간 업무 보고' (EUC-KR) */
const TITLE = [0xc1, 0xd6, 0xb0, 0xa3, 0x20, 0xbe, 0xf7, 0xb9, 0xab, 0x20, 0xba, 0xb8, 0xb0, 0xed]
/** '日本語の報告' (Shift_JIS) */
const SJIS = [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x82, 0xcc, 0x95, 0xf1, 0x8d, 0x90]
/** '中文报告本周销售' (GBK) */
const GBK = [0xd6,0xd0,0xce,0xc4,0xb1,0xa8,0xb8,0xe6,0xb1,0xbe,0xd6,0xdc,0xcf,0xfa,0xca,0xdb]
/** '日本語' (ISO-2022-JP — 바이트가 모두 ASCII) */
const JIS = [0x1b, 0x24, 0x42, 0x46, 0x7c, 0x4b, 0x5c, 0x38, 0x6c, 0x1b, 0x28, 0x42]

/** 문자열은 UTF-8 바이트로, 숫자 배열은 그대로 이어 파일 바이트를 만든다. */
function bytes(...parts: (string | number[])[]): ArrayBuffer {
  const all = parts.flatMap((p) => (typeof p === 'string' ? [...new TextEncoder().encode(p)] : p))
  return new Uint8Array(all).buffer
}

/** UTF-16 코드 단위를 LE/BE 바이트로 편다. */
function utf16(text: string, littleEndian: boolean): number[] {
  return Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).flatMap((c) =>
    littleEndian ? [c & 0xff, c >> 8] : [c >> 8, c & 0xff],
  )
}

describe('decodeHtmlBytes', () => {
  it('meta charset 이 밝힌 EUC-KR 로 읽고 선언을 utf-8 로 바꾼다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset="euc-kr"><p>', TITLE, '</p>'))).toBe(
      '<meta charset="utf-8"><p>주간 업무 보고</p>',
    )
  })

  it('http-equiv 의 content 에 적힌 선언도 따른다', () => {
    const head = '<META http-equiv=Content-Type content="text/html; charset=ks_c_5601-1987">'
    expect(decodeHtmlBytes(bytes(head, TITLE))).toBe(
      '<META http-equiv=Content-Type content="text/html; charset=utf-8">주간 업무 보고',
    )
  })

  it('Shift_JIS 선언을 따른다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset=shift_jis>', SJIS))).toBe('<meta charset=utf-8>日本語の報告')
  })

  it('ISO-2022-JP 는 올바른 UTF-8 로 보여도 선언을 따른다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset="iso-2022-jp">', JIS))).toContain('日本語')
  })

  it.each([
    ['선언 없음', ''],
    ['브라우저가 모르는 cp949', '<meta charset="cp949">'],
    ['utf-8 로 틀리게 선언', '<meta charset="utf-8">'],
    ['iso-8859-1 로 틀리게 선언', '<meta charset="iso-8859-1">'],
    ['설명 글에 다른 인코딩 이름이 든', '<meta name="description" content="charset=windows-1252 쓰는 법"><meta charset="euc-kr">'],
  ])('%s EUC-KR 파일의 한글을 살린다', (_, head) => {
    expect(decodeHtmlBytes(bytes(head, TITLE))).toContain('주간 업무 보고')
  })

  it('UTF-8 인데 meta 만 euc-kr 로 남은 파일은 UTF-8 로 읽고 선언만 맞춘다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset="euc-kr"><p>한글</p>'))).toBe('<meta charset="utf-8"><p>한글</p>')
  })

  it('선언이 맞는 UTF-8 파일은 한 글자도 바꾸지 않는다', () => {
    const source = '<meta charset="UTF-8"><meta name="description" content="charset=euc-kr 이란"><p>한글</p>'
    expect(decodeHtmlBytes(bytes(source))).toBe(source)
  })

  it('주석 안 선언은 무시하고 건드리지 않는다', () => {
    const comment = '<!-- <meta charset="shift_jis"> -->'
    expect(decodeHtmlBytes(bytes(comment, '<meta charset="euc-kr">', TITLE))).toBe(
      comment + '<meta charset="utf-8">주간 업무 보고',
    )
  })

  const BODY = '<p>한글</p>'
  it.each([
    ['UTF-8 BOM', bytes([0xef, 0xbb, 0xbf], BODY)],
    ['UTF-16LE BOM', bytes([0xff, 0xfe], utf16(BODY, true))],
    ['UTF-16BE BOM', bytes([0xfe, 0xff], utf16(BODY, false))],
    ['BOM 없는 UTF-16LE', bytes(utf16(BODY, true))],
    ['BOM 없는 UTF-16BE', bytes(utf16(BODY, false))],
  ])('%s 는 BOM 없는 글자로 읽는다', (_, buffer) => {
    expect(decodeHtmlBytes(buffer)).toBe(BODY)
  })

  it('UTF-16 파일의 선언은 utf-8 로 바꾼다', () => {
    expect(decodeHtmlBytes(bytes([0xff, 0xfe], utf16('<meta charset="utf-16">', true)))).toBe(
      '<meta charset="utf-8">',
    )
  })

  it('긴 UTF-8 문서에 잘못된 바이트 하나는 그대로 들인다', () => {
    const long = '가'.repeat(200)
    expect(decodeHtmlBytes(bytes(long, [0xff], '나'))).toBe(long + '\uFFFD나')
  })

  it('읽을 수 없으면 null', () => {
    expect(decodeHtmlBytes(bytes('<p>', Array<number>(20).fill(0xff), '</p>'))).toBeNull()
  })

  it('파일에 원래 적혀 있던 U+FFFD 는 그대로 둔다', () => {
    expect(decodeHtmlBytes(bytes('<p>\uFFFD</p>'))).toBe('<p>\uFFFD</p>')
  })

  it('BOM 은 UTF-8 인데 내용이 EUC-KR 인 파일도 한글을 살린다', () => {
    expect(decodeHtmlBytes(bytes([0xef, 0xbb, 0xbf], TITLE))).toBe('주간 업무 보고')
  })

  it('BOM 이 있어도 읽을 수 없으면 null', () => {
    expect(decodeHtmlBytes(bytes([0xef, 0xbb, 0xbf], Array<number>(20).fill(0xff)))).toBeNull()
  })

  it('읽을 수 없는 UTF-16 파일은 null', () => {
    // 짝 없는 서로게이트(U+D800)는 대체 문자가 된다.
    expect(decodeHtmlBytes(bytes([0xff, 0xfe], utf16('\uD800'.repeat(20), true)))).toBeNull()
  })

  it('64KB 안에서 열려 밖에서 닫히는 주석 속 선언은 쓰지 않는다', () => {
    const comment = '<!-- <meta charset="shift_jis">' + 'a'.repeat(70 * 1024) + ' -->'
    expect(decodeHtmlBytes(bytes(comment, TITLE))).toBe(comment + '주간 업무 보고')
  })

  it('UTF-16 이 아닌 파일의 utf-16 선언은 무시하고 한글을 살린다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset="utf-16">', TITLE))).toContain('주간 업무 보고')
  })

  // Node 의 euc-kr 디코더는 0x81~0xA0 을 브라우저와 다르게 읽는다 — 「엉뚱한 한글이 없다」가 아니라 기대 글자 그대로 비교한다.
  it.each([
    ['선언 없음', '<p>'],
    ['utf-8 로 틀리게 선언', '<meta charset="utf-8"><p>'],
    ['설명 글만 있음', '<meta name="description" content="x"><p>'],
  ])('서유럽(windows-1252) 글자를 한글로 바꾸지 않는다 — %s', (_name, head) => {
    expect(decodeHtmlBytes(bytes(head, 'I don', [0x92], 't know caf', [0xe9]))).toBe(head + 'I don’t know café')
  })

  it('windows-1252 로 바르게 선언한 파일은 그대로 읽는다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset="windows-1252">caf', [0xe9]))).toBe('<meta charset="utf-8">café')
  })

  it('브라우저가 모르는 코드 페이지 이름(cp936)도 그 인코딩으로 읽는다', () => {
    expect(decodeHtmlBytes(bytes('<meta charset="cp936">', GBK))).toBe('<meta charset="utf-8">中文报告本周销售')
  })

  it.each(['가나다', 'plain text’s “quote”'])('짧은 UTF-8 문서에 잘못된 바이트가 하나 섞여도 읽는다 — %s', (text) => {
    expect(decodeHtmlBytes(bytes(text, [0xff]))).toBe(text + '\uFFFD')
  })

  it('XHTML 의 xml 선언도 따르고, meta 와 함께 utf-8 로 바꾼다', () => {
    const doc = (label: string) => `<?xml version="1.0" encoding="${label}"?><meta charset="${label}">`
    expect(decodeHtmlBytes(bytes(doc('shift_jis'), SJIS))).toBe(doc('utf-8') + '日本語の報告')
  })

  it('바로 닫힌 주석(<!-->) 뒤의 선언은 쓴다', () => {
    expect(decodeHtmlBytes(bytes('<!--><meta charset="shift_jis">', SJIS))).toBe('<!--><meta charset="utf-8">日本語の報告')
  })

  // 줄바꿈 없는 공백(A0)·« 가 이어지면 두 바이트 글자처럼 보인다 — 선언을 버리면 거절되거나 엉뚱한 한글이 된다.
  it.each([
    ['iso-8859-1', ['Il dit ', [0xab, 0xa0], 'bonjour', [0xa0, 0xbb], ' et ', [0xab, 0xa0], 'merci', [0xa0, 0xbb], ', d', [0xe9], 'j', [0xe0]], 'Il dit «\u00a0bonjour\u00a0» et «\u00a0merci\u00a0», déjà'],
    ['windows-1252', [[0xa0, 0xa0, 0xa0, 0xa0], 'caf', [0xe9]], '\u00a0\u00a0\u00a0\u00a0café'],
    ['windows-1251', [[0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]], 'Привет'],
  ] as [string, (string | number[])[], string][])('%s 로 바르게 선언한 파일은 그 선언으로 읽는다', (label, body, text) => {
    expect(decodeHtmlBytes(bytes(`<meta charset="${label}"><p>`, ...body))).toBe('<meta charset="utf-8"><p>' + text)
  })

  it.each([
    ['windows-1252', ['Home ', [0xbb, 0xbb], ' Products ', [0xbb, 0xbb], ' Phones'], 'Home »» Products »» Phones'],
    ['iso-8859-15', ['Prix : 20 ', [0xb0, 0xb0]], 'Prix : 20 °°'],
    ['iso-8859-2', ['Strona g', [0xb3, 0xf3], 'wna'], 'Strona główna'],
    ['iso-8859-2', ['Za', [0xbf, 0xf3, 0xb3, 0xe6], ' g', [0xea, 0xb6], 'l', [0xb1], ' ja', [0xbc, 0xf1]], 'Zażółć gęślą jaźń'],
    ['iso-8859-15', ['INFORMA', [0xc7, 0xc3], 'O'], 'INFORMAÇÃO'],
    ['windows-1251', [[0xc4, 0xce, 0xc3, 0xce, 0xc2, 0xce, 0xd0]], 'ДОГОВОР'],
    ['windows-874', [[0xc3, 0xd2, 0xa4, 0xd2]], 'ราคา'],
    ['windows-1256', [[0xc7, 0xe1, 0xc7, 0xce, 0xc8, 0xc7, 0xd1]], 'الاخبار'],
  ] as [string, (string | number[])[], string][])('한글처럼 이어진 바이트가 있어도 %s 선언을 따른다', (label, body, text) => {
    expect(decodeHtmlBytes(bytes(`<meta charset="${label}">`, ...body))).toBe('<meta charset="utf-8">' + text)
  })

  /** '이야기를' (EUC-KR) — 우연히 UTF-8 글자 셋과 잘못된 바이트 하나로도 읽힌다. */
  const STORY = [0xc0, 0xcc, 0xbe, 0xdf, 0xb1, 0xe2, 0xb8, 0xa6]
  it.each(['<meta charset="euc-kr">', '<meta charset="iso-8859-1">', ''])('짧은 EUC-KR 글을 UTF-8 로 잘못 보지 않는다 — %s', (head) => {
    expect(decodeHtmlBytes(bytes(head, STORY))).toContain('이야기를')
  })

  it('한자가 섞인 한국어를 windows-1252 로 틀리게 선언해도 살린다', () => {
    // '年度 決算 보고'
    const text = [0xd2, 0xb4, 0xd3, 0xf8, 0x20, 0xcc, 0xbd, 0xdf, 0xa9, 0x20, 0xba, 0xb8, 0xb0, 0xed]
    expect(decodeHtmlBytes(bytes('<meta charset="windows-1252">', text))).toContain('決算 보고')
  })

  // 1바이트 인코딩은 무엇이든 깨짐 없이 읽혀, 선언만 믿으면 UTF-8 한글이 통째로 깨진다.
  it.each(['iso-8859-15', 'iso-8859-2', 'windows-1250', 'windows-1252', 'euc-kr'])('%s 선언이 남은 UTF-8 한글 문서에 잘못된 바이트가 섞여도 그 글자만 깨진다', (label) => {
    expect(decodeHtmlBytes(bytes(`<meta charset="${label}">`, '주간 업무 보고', [0xff], '끝'))).toBe('<meta charset="utf-8">주간 업무 보고\uFFFD끝')
  })

  it('windows-1252 선언이 남은 짧은 UTF-8 에서 한 글자가 손상돼도 나머지는 읽는다', () => {
    // '간'(EA B0 84)의 첫 바이트가 빠져 잘못된 바이트가 둘 이어진다.
    expect(decodeHtmlBytes(bytes('<meta charset="windows-1252">주', [0xb0, 0x84], ' 업무 보고'))).toMatch(/>주\uFFFD+ 업무 보고$/)
  })

  it('utf-8 로 바르게 선언한 짧은 글에서 한 바이트가 빠져도 그 글자만 깨진다', () => {
    // '가공하지' 에서 '지'(EC A7 80)의 마지막 바이트가 빠졌다 — EUC-KR 로는 깨짐 없이 「媛怨듯吏」 로 읽힌다.
    expect(decodeHtmlBytes(bytes('<meta charset="utf-8">가공하', [0xec, 0xa7]))).toBe('<meta charset="utf-8">가공하\uFFFD')
  })

  it.each(['iso-8859-15', 'windows-1250'])('%s 로 틀리게 선언한 EUC-KR 파일도 한글을 살린다', (label) => {
    expect(decodeHtmlBytes(bytes(`<meta charset="${label}">`, TITLE))).toBe('<meta charset="utf-8">주간 업무 보고')
  })

  it.each([
    `<script>var t='<meta charset=euc-kr>'</script>`,
    '<style>/* <meta charset=euc-kr> */</style>',
    '<meta content="text/html; charset=euc-kr">',
    '<meta name="description" content="charset=euc-kr" >',
    '<p><?xml version="1.0" encoding="euc-kr"?></p>',
    '<meta data-charset="euc-kr">',
    '<meta name="description" content="charset=euc-kr > utf-8 변환">',
    '<meta name="description" content="<b>charset=euc-kr</b>">',
  ])('인코딩 선언이 아닌 글자는 바꾸지 않는다 — %s', (source) => {
    expect(decodeHtmlBytes(bytes(source))).toBe(source)
  })

  it('script 안의 글자에 속지 않고 그 뒤 진짜 선언을 쓴다', () => {
    const script = `<script>var t='<meta charset=shift_jis>'</script>`
    expect(decodeHtmlBytes(bytes(script, '<meta charset="euc-kr">', TITLE))).toBe(script + '<meta charset="utf-8">주간 업무 보고')
  })

  it('값에 > 가 든 속성 뒤의 선언도 쓴다', () => {
    expect(decodeHtmlBytes(bytes('<meta content="a > b" charset="shift_jis">', SJIS))).toBe('<meta content="a > b" charset="utf-8">日本語の報告')
  })

  it.each([0, 1, 2, 3, 4, 5, 6])('선언 이름이 64KB 경계에 걸려도 글자가 망가지지 않는다 — 경계까지 %i자', (inside) => {
    const tag = '<meta charset='
    const source = ' '.repeat(64 * 1024 - tag.length - inside) + tag + 'utf-8>'
    expect(decodeHtmlBytes(bytes(source))).toBe(source)
  })

  it('선언이 아주 많은 큰 파일도 바로 끝난다', () => {
    const body = 'a'.repeat(4 * 1024 * 1024)
    expect(decodeHtmlBytes(new TextEncoder().encode('<meta charset=a>'.repeat(4000) + body).buffer)).toBe('<meta charset=utf-8>'.repeat(4000) + body)
  }, 2000)

  // 태그 끝을 찾느라 <meta 마다 끝까지 훑으면 몇 초씩 화면이 멈춘다.
  it.each(['<meta ', '<meta a="', '<!-- ', '<script '])('닫히지 않은 「%s」 가 많아도 바로 끝난다', (tag) => {
    const source = tag.repeat(12_000)
    expect(decodeHtmlBytes(bytes(source))).toBe(source)
  }, 1000)

  it('빈 파일은 빈 글자', () => {
    expect(decodeHtmlBytes(bytes())).toBe('')
  })
})
