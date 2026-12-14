import { type ComponentProps,lazy, Suspense } from 'react'

import type { MessageComposer } from './MessageComposer'
import { MessageComposerNotice, MessageComposerPlaceholderFrame } from './MessageComposerPlaceholder'

const DeferredMessageComposer = lazy(async () => {
  const { MessageComposer } = await import('./MessageComposer')
  return { default: MessageComposer }
})

type ChannelMessageComposerProps = Omit<ComponentProps<typeof MessageComposer>, 'deferEditorInitialization'>

/** 채널 화면은 가벼운 자리표시자를 먼저 그린 뒤 작성기 코드와 TipTap 편집기를 차례로 준비한다. */
export function ChannelMessageComposer(props: ChannelMessageComposerProps) {
  const notice = props.archived ? '이 채널은 보관되었습니다' : props.blockedNotice
  if (notice) return <MessageComposerNotice notice={notice} />
  if (props.disabled) return null

  return (
    <Suspense fallback={<MessageComposerPlaceholderFrame />}>
      <DeferredMessageComposer {...props} deferEditorInitialization />
    </Suspense>
  )
}
