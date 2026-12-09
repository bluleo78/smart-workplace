import { type ComponentProps, useRef } from 'react'

import { Input } from '@/components/ui/input'
import { stripChannelNamePrefix } from '@/lib/channelNameInput'

/**
 * 채널 이름 입력칸 — 칸 앞에 `#` 을 고정 글자로 붙인다(WP-2583).
 * 입력·붙여넣기로 들어온 앞쪽 #·공백을 뗀 값을 onValueChange 로 넘긴다(길이는 자르지 않는다 — 80자 안내가 저장을 막는다, WP-2582).
 * 앞을 떼면 브라우저가 커서를 끝으로 옮기므로, 뗀 글자 수만큼 당긴 자리로 커서를 되돌린다(리뷰 후속 #2471 — 「AI #개발」에서 「AI」 를 지우면
 * 「 #」 도 떼어지지만 커서는 맨 앞에 남는다).
 * 채널 만들기·이름 바꾸기 창이 같이 쓴다. `id` 는 입력칸 id 이자 data-testid(접두 글자는 `<id>-prefix`)다.
 */
export function ChannelNameInput({
  id,
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof Input>, 'onChange' | 'id' | 'ref'> & { id: string; onValueChange: (value: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="relative">
      <span
        aria-hidden="true"
        data-testid={`${id}-prefix`}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
      >
        #
      </span>
      <Input
        {...props}
        id={id}
        data-testid={id}
        className="pl-6"
        ref={inputRef}
        onChange={(e) => {
          const raw = e.target.value
          const stripped = stripChannelNamePrefix(raw)
          const removed = raw.length - stripped.length
          const caret = e.target.selectionStart
          onValueChange(stripped)
          if (removed > 0 && caret != null) {
            // 값 반영(다시 그리기·제어 값 되돌리기)이 커서를 끝으로 보낸 뒤에 자리를 잡도록 마이크로태스크로 미룬다.
            const next = Math.max(0, caret - removed)
            // 포커스가 없으면 건드리지 않는다 — Safari 는 포커스 없는 칸에 setSelectionRange 를 하면 포커스를 가져간다.
            queueMicrotask(() => {
              const el = inputRef.current
              if (el && document.activeElement === el) el.setSelectionRange(next, next)
            })
          }
        }}
      />
    </div>
  )
}
