import { Schema } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'

import { extractTocItems, pickActiveIndex, sameTocItems } from './wikiToc'

// WP-3209: 목차 순수 함수 테스트 — 최소 스키마로 문서를 만든다.
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*', attrs: { level: { default: 1 } } },
    text: { group: 'inline' },
  },
})

const h = (level: number, text: string) =>
  schema.nodes.heading.create({ level }, text ? schema.text(text) : undefined)

describe('extractTocItems', () => {
  it('H1~H3 만 문서 순서로 뽑고 H4·빈·공백 제목은 제외하며 pos 는 서로 다르다', () => {
    const doc = schema.nodes.doc.create(null, [
      h(1, '가'),
      schema.nodes.paragraph.create(null, schema.text('본문')),
      h(2, '나'),
      h(4, '넷'),
      h(2, ''),
      h(3, '   '),
      h(3, '다'),
      h(2, '같음'),
      h(2, '같음'),
    ])
    const items = extractTocItems(doc)
    expect(items.map((i) => [i.level, i.text])).toEqual([
      [1, '가'], [2, '나'], [3, '다'], [2, '같음'], [2, '같음'],
    ])
    expect(new Set(items.map((i) => i.pos)).size).toBe(items.length)
    expect(doc.nodeAt(items[0].pos)?.type.name).toBe('heading')
  })
})

describe('pickActiveIndex', () => {
  it('threshold 이하인 마지막 index, 없으면 -1', () => {
    expect(pickActiveIndex([0, 300, 900], 10)).toBe(0)
    expect(pickActiveIndex([0, 300, 900], 350)).toBe(1)
    expect(pickActiveIndex([50, 300], 10)).toBe(-1)
    expect(pickActiveIndex([], 10)).toBe(-1)
  })

  it('바닥까지 스크롤하면 화면 안에 보이는 마지막 제목이 활성이다', () => {
    // 끝 제목 둘(500·600)은 더 올라갈 수 없어 threshold 에 못 닿는다 — 보이는 높이 700 안에서 마지막이 600.
    expect(pickActiveIndex([0, 300, 500, 600], 10)).toBe(0)
    expect(pickActiveIndex([0, 300, 500, 600], 10, 700)).toBe(3)
    // 화면 밖(800)은 제외.
    expect(pickActiveIndex([0, 300, 500, 800], 10, 700)).toBe(2)
    // 바닥이어도 threshold 를 넘은 쪽이 더 뒤면 그쪽.
    expect(pickActiveIndex([0, 5, 8], 10, 700)).toBe(2)
  })
})

describe('extractTocItems 칩', () => {
  it('제목 안 글자 없는 인라인 칩의 label 을 글자로 살린다', () => {
    const s = new Schema({
      nodes: {
        doc: { content: 'block+' },
        heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } } },
        chip: { group: 'inline', inline: true, atom: true, attrs: { label: { default: '' } } },
        text: { group: 'inline' },
      },
    })
    const doc = s.nodes.doc.create(null, [s.nodes.heading.create({ level: 1 }, [s.text('안녕 '), s.nodes.chip.create({ label: '@홍길동' })])])
    expect(extractTocItems(doc).map((i) => i.text)).toEqual(['안녕 @홍길동'])
  })
})

describe('extractTocItems 렌더된 글자', () => {
  it('resolveText 가 있으면 멘션만 있는 제목도 렌더된 이름으로 목차에 남고, null 이면 문서 글자를 쓴다', () => {
    const s = new Schema({
      nodes: {
        doc: { content: 'block+' },
        heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } } },
        mention: { group: 'inline', inline: true, atom: true },
        text: { group: 'inline' },
      },
    })
    const doc = s.nodes.doc.create(null, [
      s.nodes.heading.create({ level: 1 }, [s.nodes.mention.create()]),
      s.nodes.heading.create({ level: 2 }, [s.text('회의 '), s.nodes.mention.create()]),
      s.nodes.heading.create({ level: 2 }, [s.text('그냥')]),
    ])
    expect(extractTocItems(doc).map((i) => i.text)).toEqual(['회의', '그냥']) // 해석기 없으면 멘션만 있는 제목은 사라진다(수정 전 동작)
    const texts = ['홍길동', '회의 홍길동', null]
    const order: number[] = []
    doc.forEach((_, offset) => order.push(offset))
    const items = extractTocItems(doc, (pos) => texts[order.indexOf(pos)])
    expect(items.map((i) => i.text)).toEqual(['홍길동', '회의 홍길동', '그냥'])
  })
})

describe('sameTocItems', () => {
  it('pos·level·text 가 같으면 같다', () => {
    const a = [{ pos: 0, level: 1 as const, text: '가' }]
    expect(sameTocItems(a, [{ ...a[0] }])).toBe(true)
    expect(sameTocItems(a, [{ ...a[0], text: '나' }])).toBe(false)
    expect(sameTocItems(a, [])).toBe(false)
  })
})
