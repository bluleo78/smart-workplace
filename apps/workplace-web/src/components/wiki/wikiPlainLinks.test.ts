// @vitest-environment jsdom
import { docToMarkdown, wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'

import type { AppLinkCard } from '@/api/appLinks'

import { refreshAppLinkChips, WikiAppLinkChips } from './wikiAppLinkChips'
import { collectPlainLinkRanges, WikiPlainLinks } from './wikiPlainLinks'

// 노트 본문 맨 주소 데코레이션(WP-3121) — http(s) 맨 주소만 수집하고, 문장부호·괄호·코드·기존 링크·앱 링크 칩 우선순위를
// 지키며, 저장 마크다운을 바꾸지 않고 화면에만 <a href target="_blank" rel="noopener noreferrer"> 로 그리는지 검증한다.

const HOST = 'app.example.com'
const ISSUE = `https://${HOST}/projects/WP/issues/12`
const ISSUE_CARD: AppLinkCard = { kind: 'ISSUE', title: '로그인 오류 고치기', issueKey: 'WP-12', statusName: '진행 중', statusCategory: 'IN_PROGRESS' }

const editors: Editor[] = []
function makeEditor(content: string, opts: { editable?: boolean; withAppChips?: boolean } = {}) {
  const editor = new Editor({
    extensions: [
      ...wikiSchemaExtensions(),
      WikiPlainLinks,
      ...(opts.withAppChips ? [WikiAppLinkChips.configure({ appHosts: () => [HOST] })] : []),
    ],
    content,
    editable: opts.editable ?? false,
  })
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach((e) => {
    if (!e.isDestroyed) e.destroy()
  })
})

describe('collectPlainLinkRanges — 맨 주소 수집 규칙', () => {
  const ranges = (html: string) => {
    const editor = makeEditor(html)
    return collectPlainLinkRanges(editor.state.doc).map((r) => ({
      text: editor.state.doc.textBetween(r.from, r.to),
      href: r.href,
    }))
  }

  it('http:// 와 https:// 맨 주소만 수집하고 www. 와 javascript: 는 제외한다', () => {
    expect(ranges('<p>참고 https://example.com/plain 및 http://example.com/a 그리고 www.example.com javascript:alert(1)</p>')).toEqual([
      { text: 'https://example.com/plain', href: 'https://example.com/plain' },
      { text: 'http://example.com/a', href: 'http://example.com/a' },
    ])
  })

  it('끝 문장 부호와 짝 없는 닫는 괄호는 떼고, 짝이 맞는 괄호는 유지한다', () => {
    expect(
      ranges('<p>문장 끝 https://example.com/a. 괄호 (https://example.com/b) 위키 https://en.wikipedia.org/wiki/Foo_(bar) 끝.</p>'),
    ).toEqual([
      { text: 'https://example.com/a', href: 'https://example.com/a' },
      { text: 'https://example.com/b', href: 'https://example.com/b' },
      { text: 'https://en.wikipedia.org/wiki/Foo_(bar)', href: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
    ])
  })

  it('인라인 code 마크, 코드 블록, 기존 link 마크 안의 주소는 제외한다', () => {
    expect(
      ranges(
        '<p><code>https://example.com/inline-code</code> <a href="https://example.com/marked">https://example.com/marked</a></p><pre><code>https://example.com/block</code></pre>',
      ),
    ).toEqual([])
  })
})

describe('WikiPlainLinks — 화면 데코레이션과 칩 우선순위·마크다운 왕복', () => {
  const plainAnchors = (editor: Editor) => [...editor.view.dom.querySelectorAll<HTMLAnchorElement>('a[data-plain-link]')]

  it('Decoration.inline 으로 <a href target="_blank" rel="noopener noreferrer"> 를 렌더링한다', () => {
    const editor = makeEditor('<p>링크 https://example.com/plain 확인</p>')
    const anchors = editor.view.dom.querySelectorAll<HTMLAnchorElement>('a[href="https://example.com/plain"]')
    expect(anchors).toHaveLength(1)
    expect(anchors[0].getAttribute('target')).toBe('_blank')
    expect(anchors[0].getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('저장 마크다운(docToMarkdown)은 변경하지 않는다', () => {
    const editor = makeEditor('<p>https://example.com/plain</p>')
    expect(docToMarkdown(editor.state.doc).trim()).toBe('https://example.com/plain')
  })

  it('WikiAppLinkChips 카드가 있으면 칩을 우선하고, 카드가 없거나 편집 중 커서가 닿으면 맨 주소 데코레이션을 그린다', () => {
    const editor = makeEditor(`<p>이슈 ${ISSUE} 확인</p>`, { editable: true, withAppChips: true })
    // 카드 받기 전에는 맨 주소 링크 데코레이션이 그려진다.
    expect(plainAnchors(editor)).toHaveLength(1)

    // 카드를 받으면(커서는 맨 앞, 닿지 않음) 칩이 그려지고 맨 주소 데코레이션은 빠진다.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)))
    refreshAppLinkChips(editor.view, new Map([['/projects/WP/issues/12', ISSUE_CARD]]))
    expect(editor.view.dom.querySelectorAll('[data-testid="wiki-app-link-chip"]')).toHaveLength(1)
    expect(plainAnchors(editor)).toHaveLength(0)

    // 편집 중 커서가 주소에 닿으면 칩이 풀리고 맨 주소 데코레이션이 다시 그려진다.
    const posInUrl = 6
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, posInUrl)))
    expect(editor.view.dom.querySelectorAll('[data-testid="wiki-app-link-chip"]')).toHaveLength(0)
    expect(plainAnchors(editor)).toHaveLength(1)
  })
})
