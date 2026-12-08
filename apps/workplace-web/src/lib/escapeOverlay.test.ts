// @vitest-environment jsdom
// 글 편집 칸 판정(WP-1374) — 개인 작업 상세 모달은 이 칸들의 Esc 만 「편집 취소」로 보고 모달 닫기를 막는다.
import { describe, expect, it } from 'vitest'

import { isEditableTarget, isTextEntryTarget } from './escapeOverlay'

/** type 을 단 input. */
function input(type: string): HTMLInputElement {
  const el = document.createElement('input')
  el.type = type
  return el
}

describe('isTextEntryTarget', () => {
  it('글자를 쳐 넣는 input(text·search·email·url·tel·password·number)·type 없는 input·textarea 는 편집 칸이다', () => {
    for (const type of ['text', 'search', 'email', 'url', 'tel', 'password', 'number']) {
      expect(isTextEntryTarget(input(type)), type).toBe(true)
    }
    expect(isTextEntryTarget(document.createElement('input'))).toBe(true)
    expect(isTextEntryTarget(document.createElement('textarea'))).toBe(true)
  })

  it('contentEditable 요소는 편집 칸이다', () => {
    const el = document.createElement('div')
    el.contentEditable = 'true'
    // jsdom 은 isContentEditable 을 계산하지 않는다 — 브라우저와 같은 값을 직접 준다.
    Object.defineProperty(el, 'isContentEditable', { value: true })
    expect(isTextEntryTarget(el)).toBe(true)
  })

  it('체크박스·라디오·날짜·시각·색·범위·파일 input 과 select·버튼·문서는 편집 칸이 아니다(Esc 가 모달을 닫는다)', () => {
    for (const type of ['checkbox', 'radio', 'date', 'datetime-local', 'time', 'color', 'range', 'file']) {
      expect(isTextEntryTarget(input(type)), type).toBe(false)
    }
    expect(isTextEntryTarget(document.createElement('select'))).toBe(false)
    expect(isTextEntryTarget(document.createElement('button'))).toBe(false)
    expect(isTextEntryTarget(document)).toBe(false)
    expect(isTextEntryTarget(null)).toBe(false)
  })
})

describe('isEditableTarget', () => {
  it('input·textarea·select 와 CodeMirror 편집 영역(읽기 전용 포함)은 글 칸이다', () => {
    expect(isEditableTarget(input('text'))).toBe(true)
    expect(isEditableTarget(document.createElement('textarea'))).toBe(true)
    expect(isEditableTarget(document.createElement('select'))).toBe(true)
    const content = document.createElement('div')
    content.className = 'cm-content'
    expect(isEditableTarget(content)).toBe(true)
  })

  it('role=textbox 만 단 읽기 전용 칸(메일 서명 붙여넣기 미리보기)은 글 칸이 아니다 — 「/」·「?」 단축키가 계속 동작한다', () => {
    const preview = document.createElement('div')
    preview.setAttribute('role', 'textbox')
    expect(isEditableTarget(preview)).toBe(false)
  })

  it('버튼·일반 요소·문서·null 은 글 칸이 아니다', () => {
    expect(isEditableTarget(document.createElement('button'))).toBe(false)
    expect(isEditableTarget(document.createElement('div'))).toBe(false)
    expect(isEditableTarget(document)).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
  })
})
