// 노트 본문(ProseMirror 루트)의 접근 이름·역할(WP-3263, WCAG 4.1.2). 로그인 없는 공개 공유 화면도 쓰므로 아무것도 import 하지 않는다.

/** 본문의 접근 이름 — 편집·읽기 전용 화면이 같은 이름을 쓴다. */
export const WIKI_BODY_LABEL = '페이지 본문'

/**
 * 읽기 전용 본문의 속성. tiptap 기본값인 textbox 로 두면 이름 없는 입력란으로 읽히고 브라우즈 모드의 제목·링크·표 탐색을 잃어,
 * 이름을 가질 수 있는 document 역할을 준다.
 */
export const WIKI_READONLY_BODY_ATTRS: Record<string, string> = { role: 'document', 'aria-label': WIKI_BODY_LABEL }
