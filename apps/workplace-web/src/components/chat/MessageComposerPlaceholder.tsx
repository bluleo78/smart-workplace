import { pageGutterClass } from '@/components/layout/Page'
import { FORMAT_TOOLBAR_KEY } from '@/components/mentions/formatToolbarPreference'
import { usePersistentToggle } from '@/hooks/usePersistentToggle'
import { cn } from '@/lib/utils'

import { rejectComposerFileDrop } from './composerFileDrop'

/** 편집기 코드가 준비되기 전에도 채널 작성창 자리와 저장된 도구 줄 높이를 보존한다. */
export function MessageComposerPlaceholder() {
  const [toolbarOpen] = usePersistentToggle(FORMAT_TOOLBAR_KEY, false)
  return (
    <>
      {toolbarOpen && (
        <div aria-hidden="true" className="mb-1 h-11 lg:h-8" data-testid="message-composer-toolbar-placeholder" />
      )}
      <div aria-hidden="true" className="h-11 lg:h-9" data-testid="message-composer-placeholder" />
    </>
  )
}

/** 채널용 lazy chunk 가 내려오는 동안 실제 작성창과 같은 자리·높이를 먼저 그린다. */
export function MessageComposerPlaceholderFrame() {
  return (
    <div
      className={cn('relative border-t py-3', pageGutterClass, 'max-lg:px-3')}
      data-testid="message-composer"
      onDragOver={rejectComposerFileDrop}
      onDrop={rejectComposerFileDrop}
    >
      <MessageComposerPlaceholder />
    </div>
  )
}

/** 보관·차단된 대화는 편집기 청크를 기다리지 않고 기존 안내를 즉시 보여 준다. */
export function MessageComposerNotice({ notice }: { notice: string }) {
  return (
    <div className={cn('border-t py-3', pageGutterClass, 'max-lg:px-3')}>
      <p className="text-sm text-muted-foreground" data-testid="composer-blocked-notice">
        {notice}
      </p>
    </div>
  )
}
