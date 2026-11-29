// 편집기 서식 동작 정의(WP-2177) — 노트 서식 막대·채팅 서식 줄·노드 지시 편집칸이 같은 아이콘·이름·단축키 표기를 쓰도록 한 곳에 둔다.
// 단축키는 tiptap 기본 키맵(StarterKit·Heading·CodeBlock)이 이미 거는 키를 표기만 한다 — 여기서 키를 새로 걸지 않는다.
import type { Editor } from '@tiptap/core'
import { Bold, Heading3, Italic, List, ListOrdered, type LucideIcon, SquareCode, Table } from 'lucide-react'

import { shortcutKeys } from '@/lib/platform'

/** 단축키 표기 — macOS 계열은 ⌘·⇧·⌥, 그 밖은 Ctrl+·Shift+·Alt+(lib/platform 의 shortcutKeys 한 곳에서 판정). */
const { mod: MOD, shift: SHIFT, alt: ALT } = shortcutKeys()

/** 서식 단추 하나 — 이름(aria-label)·단축키 표기·아이콘·눌림 판정·실행. */
export interface EditorFormatAction {
  key: string
  label: string
  /** 단축키 표기. 단축키가 없는 동작(표 넣기)은 비운다. */
  shortcut?: string
  icon: LucideIcon
  isActive: (e: Editor) => boolean
  run: (e: Editor) => void
}

/** 단추 title — 단축키가 있으면 「이름 (단축키)」, 없으면 이름만. */
export function formatActionTitle(a: Pick<EditorFormatAction, 'label' | 'shortcut'>): string {
  return a.shortcut ? `${a.label} (${a.shortcut})` : a.label
}

export const BOLD_ACTION = {
  key: 'bold',
  label: '굵게',
  shortcut: `${MOD}B`,
  icon: Bold,
  isActive: (e: Editor) => e.isActive('bold'),
  run: (e: Editor) => e.chain().focus().toggleBold().run(),
} satisfies EditorFormatAction

export const ITALIC_ACTION = {
  key: 'italic',
  label: '기울임',
  shortcut: `${MOD}I`,
  icon: Italic,
  isActive: (e: Editor) => e.isActive('italic'),
  run: (e: Editor) => e.chain().focus().toggleItalic().run(),
} satisfies EditorFormatAction

/**
 * 제목 — 3단계 제목을 켜고 끈다. 단추 하나로 둔 것은 도구 줄 폭을 아끼려는 것이고(단계 고르기 메뉴는 노트 서식 막대 몫),
 * 3단계인 것은 AI 가 함께 받는 공통 지시(shared)가 ## 로 절을 나누고 노드 지시는 그 아래 ### 로 절을 쓰기 때문이다
 * (docs/workflows/ai-dev-flow.yaml) — 노드 지시에서 ## 를 쓰면 공통 지시 절과 같은 단계가 된다.
 * 다른 단계 제목은 `## ` 처럼 마크다운으로 치면 입력 규칙이 바꾼다. 단축키는 tiptap Heading 기본(Mod-Alt-3).
 */
export const HEADING3_ACTION = {
  key: 'heading3',
  label: '제목',
  shortcut: `${MOD}${ALT}3`,
  icon: Heading3,
  isActive: (e: Editor) => e.isActive('heading', { level: 3 }),
  run: (e: Editor) => e.chain().focus().toggleHeading({ level: 3 }).run(),
} satisfies EditorFormatAction

export const BULLET_LIST_ACTION = {
  key: 'bulletList',
  label: '글머리 목록',
  shortcut: `${MOD}${SHIFT}8`,
  icon: List,
  isActive: (e: Editor) => e.isActive('bulletList'),
  run: (e: Editor) => e.chain().focus().toggleBulletList().run(),
} satisfies EditorFormatAction

export const ORDERED_LIST_ACTION = {
  key: 'orderedList',
  label: '번호 목록',
  shortcut: `${MOD}${SHIFT}7`,
  icon: ListOrdered,
  isActive: (e: Editor) => e.isActive('orderedList'),
  run: (e: Editor) => e.chain().focus().toggleOrderedList().run(),
} satisfies EditorFormatAction

export const CODE_BLOCK_ACTION = {
  key: 'codeBlock',
  label: '코드 블록',
  shortcut: `${MOD}${ALT}C`,
  icon: SquareCode,
  isActive: (e: Editor) => e.isActive('codeBlock'),
  run: (e: Editor) => e.chain().focus().toggleCodeBlock().run(),
} satisfies EditorFormatAction

/**
 * 표 — 머리행이 있는 3×3 표를 커서 자리에 넣는다. 표 확장(WikiTable 등)이 있는 편집기에서만 쓴다.
 * 아이콘은 lucide Table — 메일 작성 서식 줄의 표 넣기와 같은 아이콘이라 앱 안에서 「표 넣기」가 한 모양으로 보인다.
 */
export const TABLE_ACTION = {
  key: 'table',
  label: '표',
  icon: Table,
  isActive: (e: Editor) => e.isActive('table'),
  // 표 안에서는 넣지 않는다 — 셀 안에 표를 또 넣으면 마크다운(GFM)으로 쓸 수 없어 표 전체가 HTML 로 저장된다.
  run: (e: Editor) => (e.isActive('table') ? false : e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()),
} satisfies EditorFormatAction

/** 고정 서식 줄 단추 모양 — 데스크톱 32px, 모바일 44px 터치 타깃(채팅 서식 줄·지시 편집칸 공용). */
export const FORMAT_BUTTON_CLASS =
  'size-8 shrink-0 text-muted-foreground hover:text-foreground max-lg:size-11 [&_svg]:size-4 max-lg:[&_svg]:size-5'
