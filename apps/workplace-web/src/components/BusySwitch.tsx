import type { ComponentProps } from 'react'

import { Switch } from '@/components/ui/switch'
import { BUSY_SWITCH_CLASS } from '@/lib/busyControl'
import { cn } from '@/lib/utils'

/**
 * 저장 중에도 키보드 초점을 잃지 않는 스위치(WP-847).
 *
 * 연타로 요청 순서가 엇갈리지 않게 저장하는 동안 스위치를 `disabled` 로 잠갔더니, 초점이 있던 스위치가 꺼지는 순간
 * 브라우저가 초점을 body 로 보내 키보드·스크린리더 사용자가 바뀐 상태를 듣지 못하고 처음부터 다시 찾아가야 했다.
 * `busy` 동안은 `disabled` 대신 `aria-disabled`·`aria-busy` 로 알리고 바꾸기만 무시한다 — 초점은 그대로 남는다.
 * 값은 늘 `checked` 로 제어한다는 전제다(무시한 바꾸기가 화면에 남지 않도록). 불러오기 전처럼 정말 쓸 수 없는 때는 `disabled` 를 그대로 쓴다.
 *
 * `locked` 는 쓸 수 없는 까닭을 스위치 설명(`aria-describedby`)으로 읽혀야 하는 때다(WP-2608 리뷰 후속) — 네이티브
 * `disabled` 면 Tab 초점을 받지 못해 설명이 읽히지 않으므로, `aria-disabled` 로 쓸 수 없음을 알리고 바꾸기만 무시한다.
 * `busy` 와 달리 진행 중이 아니라 `aria-busy` 는 달지 않는다.
 */
export function BusySwitch({
  busy = false,
  locked = false,
  onCheckedChange,
  className,
  ...props
}: ComponentProps<typeof Switch> & { busy?: boolean; locked?: boolean }) {
  // 바꾸기를 무시해야 하는 때 — 저장 중이거나, 까닭을 읽게 초점은 남긴 채 막아 둔 때.
  const inert = busy || locked
  return (
    <Switch
      {...props}
      aria-disabled={inert || undefined}
      aria-busy={busy || undefined}
      // 진짜 disabled 면 Switch 가 이미 흐리므로 색까지 옅게 하지 않는다(WP-3328).
      className={cn(inert && !props.disabled && BUSY_SWITCH_CLASS, busy ? 'cursor-progress' : locked && 'cursor-not-allowed', className)}
      onCheckedChange={(checked) => {
        if (!inert) onCheckedChange?.(checked)
      }}
    />
  )
}
