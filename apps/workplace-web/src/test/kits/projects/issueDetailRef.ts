// 이슈 상세 화면 페이지 테스트 공용 도구(WP-980 b4) — 코멘트·반응·동시 편집·본문 이미지 페이지 테스트가 같이 쓴다.
// 상세 화면이 부르는 조회(프로젝트·멤버·상세·하위 섹션)를 MSW 로 깔고, 상세는 ref 로 들고 있어 쓰기 핸들러가 서버처럼 고칠 수 있다.
import { act } from '@testing-library/react'
import type { Editor } from '@tiptap/core'

import { issueImageSource } from '@/components/mentions/bodyImageSource'
import { bodyToDoc } from '@/components/mentions/mentionSerialize'
import type { IssueDetailResponse } from '@/types/issue'

import { createIssueDetail } from '../../../../e2e/factories/issue.factory'

export const KEY = 'WP'
export const ISSUE_NUMBER = 1
/** createIssue() 기본 id — 코멘트·반응 API 경로(/issues/{issueId}/...)에 쓰인다. */
export const ISSUE_ID = 100
/** createUser() 기본 id — renderPage 의 로그인 사용자. */
export const ME_ID = 1
export const DETAIL_PATH = `/projects/${KEY}/issues/${ISSUE_NUMBER}`
export const DETAIL_API = `/api/v1/projects/${KEY}/issues/${ISSUE_NUMBER}`

export type DetailRef = { current: IssueDetailResponse }

/** 새 상세 ref — 기본은 코멘트 없는 상세. */
export function detailRefOf(overrides: Partial<IssueDetailResponse> = {}): DetailRef {
  return { current: createIssueDetail(overrides) }
}

/**
 * RichInput(TipTap) 내용을 통째로 바꾼다 — jsdom 은 contenteditable 키 입력을 브라우저처럼 처리하지 못해
 * 편집기 명령으로 값을 채운다(일반 입력의 fireEvent.change 와 같은 역할). 키 입력 자체는 E2E(@input)가 본다.
 */
export function setRichText(el: HTMLElement, text: string) {
  const editor = richEditorOf(el)
  act(() => {
    editor.commands.setContent(text ? `<p>${text}</p>` : '', true)
  })
}

/**
 * 이슈 본문 편집칸(본문 모드 RichInput, WP-1656) 내용을 원문 text 로 통째로 바꾼다 — 편집칸이 원문을 여는 것과 같은 규칙
 * (줄 = 문단, 빈 줄 = 빈 문단, projectKey 의 이슈 이미지만 이미지 노드)으로 문서를 만들어 넣는다. Textarea 의 fireEvent.change 자리.
 * setRichText 는 한 문단 HTML 이라 줄바꿈·꺾쇠를 원문 그대로 옮기지 못한다.
 */
export function setRichBody(el: HTMLElement, text: string, projectKey = KEY) {
  const editor = richEditorOf(el)
  act(() => {
    editor.commands.setContent(bodyToDoc(text, [], { images: true, imageSource: issueImageSource(projectKey) }), true)
  })
}

/** 요소(편집칸 또는 그 안팎)에서 TipTap 편집기를 찾는다. */
export function richEditorOf(el: HTMLElement): Editor {
  const host = (el.closest('.ProseMirror') ?? el.querySelector('.ProseMirror') ?? el) as HTMLElement & { editor?: Editor }
  if (!host.editor) throw new Error('TipTap 편집기를 찾지 못했다')
  return host.editor
}
