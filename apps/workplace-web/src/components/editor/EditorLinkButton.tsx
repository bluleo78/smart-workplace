// 서식 줄의 링크 단추 + 주소 입력 팝오버 — 채팅 서식 줄(WP-101)과 노드 지시 편집칸(WP-2177)이 같은 모양·동작으로 쓴다.
import type { Editor } from '@tiptap/core';
import { Link2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import { safeHref } from '@/components/mentions/chatMarkdown';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { normalizeLinkInput } from '@/components/wiki/wikiLinkUrl';
import { keepFocusProps } from '@/lib/keepFocus';
import { ghostToggleClass } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';

import { FORMAT_BUTTON_CLASS } from './editorFormatActions';

/**
 * 링크 — 누르면 주소 입력 팝오버. 고른 글이 있으면 그 글에, 없으면 주소 자체를 글로 넣는다. 이미 링크 안이면 주소를 고친다(비우면 링크 해제).
 * 열 수 없는 주소(javascript: 등)는 받지 않는다 — 렌더러도 http(s)·mailto 만 링크로 그린다.
 * 채팅 서식 줄(WP-101)에서 꺼내 지시 편집칸(WP-2177)과 함께 쓴다.
 */
export function EditorLinkButton({
  editor,
  active,
  testId,
  disabled = false,
}: {
  editor: Editor;
  active: boolean;
  testId: string;
  /** 읽기 전용 편집기 — 주소 입력을 열지 않고, 열려 있던 입력은 닫으며 넣기도 막는다. */
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);

  // 입력을 연 채 읽기 전용이 되면(노드가 사라짐 등) 팝오버를 닫는다 — 잠긴 편집칸에 링크를 넣게 두지 않는다.
  // 렌더 중 상태 조정이라 다시 쓸 수 있게 돼도 저절로 다시 열리지 않는다(effect 로 하면 한 번은 열린 채 그려진다).
  if (disabled && open) setOpen(false);

  const onOpenChange = (next: boolean) => {
    if (next && disabled) return;
    if (next) {
      setValue((editor.getAttributes('link').href as string | undefined) ?? '');
      setInvalid(false);
    }
    setOpen(next);
  };

  const apply = (e: FormEvent) => {
    e.preventDefault();
    // 닫히기 전 같은 틱의 제출도 읽기 전용이면 문서를 바꾸지 않는다.
    if (disabled) {
      setOpen(false);
      return;
    }
    const raw = value.trim();
    if (raw === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setOpen(false);
      return;
    }
    const normalized = normalizeLinkInput(raw);
    const href = normalized ? safeHref(normalized) : null;
    if (!href) {
      setInvalid(true);
      return;
    }
    const chain = editor.chain().focus().extendMarkRange('link');
    if (editor.state.selection.empty && !active) {
      // 고른 글이 없으면 주소를 글로 넣는다(링크 마크를 붙여 넣고, 이어 쓰는 글엔 링크가 이어지지 않게 마크를 끈다).
      chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).unsetMark('link').run();
    } else {
      chain.setLink({ href }).run();
    }
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="링크"
          title="링크"
          aria-pressed={active}
          data-testid={testId}
          disabled={disabled}
          {...keepFocusProps}
          className={cn(FORMAT_BUTTON_CLASS, ghostToggleClass(active))}
        >
          <Link2 aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        aria-label={active ? '링크 고치기' : '링크 넣기'}
        className="w-80 max-w-[calc(100vw-2rem)] rounded-lg p-2"
        data-testid={`${testId}-popover`}
        // 닫히면 에디터로 포커스를 돌린다(트리거 버튼은 포커스를 받지 않는 버튼이라 Radix 기본 복원 대상이 없다).
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // 잠긴 편집기에서는 tiptap 의 focus 명령이 아무것도 하지 않아 초점이 body 로 떨어진다 — 본문 요소에 직접 준다(WP-3331).
          // 팝오버를 닫는 렌더가 편집기를 잠그는 effect 보다 먼저일 수 있어 disabled 도 함께 본다.
          if (disabled || !editor.isEditable) editor.view.dom.focus({ preventScroll: true });
          else editor.commands.focus();
        }}
      >
        <form onSubmit={apply} className="flex flex-col gap-1.5" noValidate>
          <div className="flex items-center gap-2">
            <Input
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              autoFocus
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setInvalid(false);
              }}
              placeholder="https://"
              aria-label="링크 주소"
              aria-invalid={invalid || undefined}
              data-testid={`${testId}-input`}
              // 모바일 16px(포커스 시 iOS 확대 방지)·44px.
              className="h-8 max-lg:h-11 max-lg:text-base"
            />
            <Button type="submit" size="sm" className="max-lg:h-11" data-testid={`${testId}-apply`}>
              {active ? '고치기' : '넣기'}
            </Button>
          </div>
          {invalid && (
            <p role="alert" className="text-sm text-destructive" data-testid={`${testId}-error`}>
              올바른 링크 주소를 입력하세요
            </p>
          )}
        </form>
      </PopoverContent>
    </Popover>
  );
}
