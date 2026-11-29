// 채팅 서식 도구(WP-101, 「A안」) — 입력창 왼쪽 「Aa」 토글과, 열면 입력창 위에 나오는 서식 버튼 줄.
// 버튼은 에디터 포커스를 빼앗지 않는다(keepFocusProps — 누를 때 iOS 키보드가 내려가지 않게, WP-224). 켜진 서식은 aria-pressed 로 표시.
// 모바일(한 줄 입력)은 줄이 넘치면 가로로 스크롤한다. 링크만 주소 입력 팝오버가 포커스를 가져간다(입력칸이 키보드를 이어받는다).
import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { Code, Strikethrough, Underline } from 'lucide-react';

import {
  BOLD_ACTION,
  BULLET_LIST_ACTION,
  CODE_BLOCK_ACTION,
  type EditorFormatAction,
  FORMAT_BUTTON_CLASS,
  ITALIC_ACTION,
  ORDERED_LIST_ACTION,
} from '@/components/editor/editorFormatActions';
import { EditorLinkButton } from '@/components/editor/EditorLinkButton';
import { Button } from '@/components/ui/button';
import { keepFocusProps } from '@/lib/keepFocus';
import { shortcutKeys } from '@/lib/platform';
import { HIDE_SCROLLBAR } from '@/lib/scrollStyles';
import { ghostToggleClass } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';

/** 단축키 표기 — macOS 계열은 ⌘·⇧, 그 밖은 Ctrl+·Shift+(lib/platform 의 shortcutKeys 한 곳에서 판정). */
const { mod: MOD, shift: SHIFT } = shortcutKeys();

/** 채팅 서식 단추 — 모두 단축키가 있어 aria-label 에 함께 읽힌다. */
type FormatAction = EditorFormatAction & { shortcut: string };

/** 버튼 묶음 — 묶음 사이에 구분선. 순서: 글자 꾸밈 | 코드 | 목록 (그 뒤 링크). 굵게·기울임·코드 블록·목록은 공용 정의(editorFormatActions). */
const GROUPS: FormatAction[][] = [
  [
    BOLD_ACTION,
    ITALIC_ACTION,
    { key: 'underline', label: '밑줄', shortcut: `${MOD}U`, icon: Underline, isActive: (e) => e.isActive('underline'), run: (e) => e.chain().focus().toggleUnderline().run() },
    { key: 'strike', label: '취소선', shortcut: `${MOD}${SHIFT}S`, icon: Strikethrough, isActive: (e) => e.isActive('strike'), run: (e) => e.chain().focus().toggleStrike().run() },
  ],
  [
    { key: 'code', label: '인라인 코드', shortcut: `${MOD}E`, icon: Code, isActive: (e) => e.isActive('code'), run: (e) => e.chain().focus().toggleCode().run() },
    CODE_BLOCK_ACTION,
  ],
  [
    BULLET_LIST_ACTION,
    ORDERED_LIST_ACTION,
  ],
];

/**
 * 「Aa」 토글 — 서식 도구 줄 여닫기. 입력창 왼쪽 ＋ 옆. 열림 상태는 호출처(RichInput)가 기기별로 기억한다(usePersistentToggle).
 */
export function ChatFormatToggle({ open, onToggle, testId }: { open: boolean; onToggle: () => void; testId: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={open ? '서식 도구 닫기' : '서식 도구 열기'}
      title="서식"
      aria-pressed={open}
      aria-controls={`${testId}-toolbar`}
      data-testid={testId}
      onClick={onToggle}
      {...keepFocusProps}
      className={cn(
        'text-sm font-semibold text-foreground/70 hover:text-foreground max-lg:size-11 max-lg:rounded-full',
        ghostToggleClass(open),
      )}
    >
      Aa
    </Button>
  );
}

/** 서식 버튼 줄. role=toolbar. 켜진 서식은 에디터 상태(useEditorState)로 바로 반영된다. */
export function ChatFormatToolbar({ editor, testId }: { editor: Editor; testId: string }) {
  // 선택·문서가 바뀔 때마다 켜짐 상태를 다시 읽는다 — 그 밖의 렌더는 일으키지 않는다.
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      ...Object.fromEntries(GROUPS.flat().map((a) => [a.key, a.isActive(e)])),
      link: e.isActive('link'),
    }) as Record<string, boolean>,
  });

  return (
    <div
      role="toolbar"
      aria-label="서식"
      id={`${testId}-toolbar`}
      data-testid={`${testId}-toolbar`}
      // 모바일은 한 줄 가로 스크롤(스크롤바 숨김), 데스크톱은 폭 안에서 한 줄.
      className={`flex items-center gap-0.5 overflow-x-auto ${HIDE_SCROLLBAR}`}
    >
      {GROUPS.map((group, gi) => (
        <div key={gi} className="flex shrink-0 items-center gap-0.5">
          {gi > 0 && <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />}
          {group.map((a) => (
            <Button
              key={a.key}
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`${a.label} (${a.shortcut})`}
              title={`${a.label} (${a.shortcut})`}
              aria-pressed={active[a.key]}
              data-testid={`${testId}-${a.key}`}
              onClick={() => a.run(editor)}
              {...keepFocusProps}
              className={cn(FORMAT_BUTTON_CLASS, ghostToggleClass(active[a.key]))}
            >
              <a.icon aria-hidden />
            </Button>
          ))}
        </div>
      ))}
      <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />
      <EditorLinkButton editor={editor} active={active.link} testId={`${testId}-link`} />
    </div>
  );
}
