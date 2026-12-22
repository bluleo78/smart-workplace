// @vitest-environment jsdom
// 본문 모드 그림 출처(WP-3158) — 게시판 그림 주소 판정, 원문 왕복, 같은 key 로 다시 그려도 편집기가 그대로인지 본다.
// 컴포넌트를 띄우는 테스트는 JSX 없이 createElement 로 그린다(.ts 파일).
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { JSONContent } from '@tiptap/core'
import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Mention from '@tiptap/extension-mention'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { undo } from '@tiptap/pm/history'
import { Node as PMNode } from '@tiptap/pm/model'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { editorOf } from '@/test/kits/richEditor'
import { renderWithProviders } from '@/test/renderWithProviders'

import { boardImageSource, issueImageSource } from './bodyImageSource'
import { bodyToDoc, serializeToBody } from './mentionSerialize'
import { createRichBodyImage } from './richImageNode'
import { RichInput } from './RichInput'

// 인증 이미지 요청은 끊고, 요청할 경로가 있을 때만 고정 blob 주소를 준다.
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => ({ url: path ? 'blob:fixed' : null, isError: false, blob: null }),
}))

const OWN = '/api/v1/boards/3/images/42'
const OTHER_BOARD = '/api/v1/boards/4/images/42'
const ISSUE = '/api/v1/projects/WP/issue-images/42'

/** 본문 모드 RichInput — 부를 때마다 새 출처 객체를 만든다(부르는 쪽이 메모하지 않는 경우). */
function boardInput(initialBody: string) {
  return createElement(RichInput, {
    members: [],
    ariaLabel: '게시글 본문',
    inputTestId: 'board-body',
    submitTestId: 'board-submit',
    initialBody,
    bodyMode: { imageSource: boardImageSource(3) },
    imageUpload: () => new Promise<{ url: string; name: string }>(() => {}),
    onSubmit: vi.fn(),
  })
}

describe('본문 모드 그림 출처', () => {
  // node 프로젝트에는 공통 셋업이 없어 그린 화면을 직접 걷는다.
  afterEach(cleanup)

  it('boardImageSource accepts only its own board path', () => {
    const source = boardImageSource(3)
    expect(source.accepts(OWN)).toBe(true)
    for (const src of [
      OTHER_BOARD,
      '/api/v1/boards/33/images/42',
      ISSUE,
      'https://example.com/api/v1/boards/3/images/42',
      'https://example.com/a.png',
      `${OWN}a`,
      `${OWN}?x=1`,
      '/api/v1/boards/3/images/',
      '',
      null,
      undefined,
    ]) {
      expect(source.accepts(src), String(src)).toBe(false)
    }
    expect(issueImageSource('WP').accepts(ISSUE)).toBe(true)
    expect(issueImageSource('WP').accepts(OWN)).toBe(false)
  })

  it('board image markdown round-trips byte-identical', () => {
    const imageSource = boardImageSource(3)
    const body = `위 ![내 그림](${OWN})\n![남](${OTHER_BOARD})\n![이슈](${ISSUE})\n![밖](https://example.com/a.png)\n\n![ 앞 공백](${OWN})\n`
    const schema = getSchema([Document, Paragraph, Text, HardBreak, Mention, createRichBodyImage(imageSource)])
    const doc = PMNode.fromJSON(schema, bodyToDoc(body, [], { images: true, imageSource }))

    expect(serializeToBody(doc.toJSON() as JSONContent)).toBe(body)
    const images: unknown[] = []
    doc.descendants((node) => {
      if (node.type.name === 'image') images.push(node.attrs.src)
    })
    expect(images).toEqual([OWN])
  })

  it('본문 모드가 아닌 코멘트 입력창은 게시판 그림 주소를 글자로 둔다', () => {
    const body = `![게시판](${OWN})`
    expect(bodyToDoc(body, [], { images: true }).content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: body }] },
    ])
  })

  it('게시판 그림은 인증 blob 으로 받아 편집칸에 그린다', async () => {
    renderWithProviders(boardInput(`![화면](${OWN})`))
    const node = await screen.findByTestId('rich-image')
    await waitFor(() => expect(node.querySelector('img')?.getAttribute('src')).toBe('blob:fixed'))
  })

  it('same key does not recreate editor', () => {
    const view = renderWithProviders(boardInput('가나다'))
    const el = screen.getByTestId('board-body')
    const editor = editorOf(el)
    act(() => {
      editor.commands.insertContentAt(2, 'X')
      editor.commands.setTextSelection(3)
    })

    view.rerender(boardInput('가나다'))

    expect(editorOf(screen.getByTestId('board-body'))).toBe(editor)
    expect(editor.state.selection.from).toBe(3)
    // 다시 그린 뒤에도 붙여넣은 게시판 그림이 노드가 되고, 다시 그리기 전 입력까지 실행 취소된다.
    act(() => {
      fireEvent.paste(el, {
        clipboardData: {
          getData: (type: string) => (type === 'text/plain' ? `![붙임](${OWN})` : ''),
          types: ['text/plain'],
          files: [] as unknown as FileList,
          items: [] as unknown as DataTransferItemList,
        },
      })
    })
    expect(editor.getHTML()).toContain(`src="${OWN}"`)
    act(() => {
      while (undo(editor.state, editor.view.dispatch));
    })
    expect(serializeToBody(editor.getJSON())).toBe('가나다')
  })
})
