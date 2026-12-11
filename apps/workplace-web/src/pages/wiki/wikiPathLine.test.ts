// 노트 「최근」·「즐겨찾기」 행 제목 아래 경로 줄 — WP-2699: 「공간 › 상위 › 부모」를
// 넓은 폭에서 감출 공간 구간(prefix)과 남길 상위 구간(rest)으로 가른다.
import { describe, expect, test } from 'vitest'

import { wikiPathLine } from './wikiPathLine'

describe('wikiPathLine', () => {
  test('조상 둘 — 공간 이름은 prefix(뒤에 구분자 포함), 상위 페이지들은 rest', () => {
    expect(wikiPathLine({ spaceName: '제품팀', ancestorTitles: ['로드맵', '1분기'] })).toEqual({
      prefix: '제품팀 › ',
      rest: '로드맵 › 1분기',
    })
  })

  test('조상 없음(루트) — prefix 는 공간 이름만, rest 는 빈 문자열', () => {
    expect(wikiPathLine({ spaceName: '제품팀', ancestorTitles: [] })).toEqual({
      prefix: '제품팀',
      rest: '',
    })
  })
})
