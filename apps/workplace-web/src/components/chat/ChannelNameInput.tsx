import type { ComponentProps } from 'react'

import { Input } from '@/components/ui/input'
import { stripChannelNamePrefix } from '@/lib/channelNameInput'

/**
 * 채널 이름 입력칸 — 칸 앞에 `#` 을 고정 글자로 붙인다(WP-2583).
 * 입력·붙여넣기로 들어온 앞쪽 #·공백을 뗀 값을 onValueChange 로 넘긴다(길이는 자르지 않는다 — 80자 안내가 저장을 막는다, WP-2582).
 * 채널 만들기·이름 바꾸기 창이 같이 쓴다. `id` 는 입력칸 id 이자 data-testid(접두 글자는 `<id>-prefix`)다.
 */
export function ChannelNameInput({
  id,
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof Input>, 'onChange' | 'id'> & { id: string; onValueChange: (value: string) => void }) {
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
        onChange={(e) => onValueChange(stripChannelNamePrefix(e.target.value))}
      />
    </div>
  )
}
