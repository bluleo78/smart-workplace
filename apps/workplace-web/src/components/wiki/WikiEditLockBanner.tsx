import { Lock } from 'lucide-react'
import type { RefObject } from 'react'

import { Button } from '@/components/ui/button'
import { useRestoreFocusAfterAction } from '@/hooks/useRestoreFocusAfterAction'
import { BUSY_OUTLINE_CLASS } from '@/lib/busyControl'

import { editLockBannerText, isEditLocked } from '../../lib/wiki/editLock'
import type { WikiPageDetail } from '../../types/wiki'

/**
 * 수정 잠금 띠(WP-3210) — 잠긴 페이지 본문 위에 「읽기만 할 수 있다」는 사실과 잠근 사람·날짜를 알린다.
 * 잠겨 있지 않으면 아무것도 그리지 않는다. 풀 수 있는 사람(편집 권한자)에게만 「잠금 해제」 단추를 둔다.
 */
export function WikiEditLockBanner({
  page,
  canToggle,
  onUnlock,
  pending = false,
  focusAfterUnlock,
}: {
  page: Pick<WikiPageDetail, 'editLockedBy' | 'editLockedAt' | 'editLockedByName'>
  /** 잠금을 풀 수 있는지(편집 권한). 아니면 단추를 두지 않는다. */
  canToggle: boolean
  onUnlock: () => void
  /** 토글 요청 중 — 연타로 요청이 겹치지 않게 단추를 잠근다. */
  pending?: boolean
  /** 키보드로 해제해 띠가 사라진 뒤 초점을 옮길 자리(페이지 제목 칸, WP-3554). */
  focusAfterUnlock: RefObject<HTMLElement | null>
}) {
  // 누른 단추가 띠와 함께 사라지면 초점이 body 로 떨어진다(WP-3554). 안 잠겨 null 을 그려도 컴포넌트는 남으므로 이른 return 보다 먼저 부른다.
  const focus = useRestoreFocusAfterAction({ active: isEditLocked(page), getTarget: () => focusAfterUnlock.current })
  if (!isEditLocked(page)) return null
  return (
    <div
      role="status"
      data-testid="wiki-edit-lock-banner"
      className="flex items-center gap-2 border-b bg-muted px-4 py-2 text-sm text-foreground"
    >
      <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1">{editLockBannerText(page.editLockedByName, page.editLockedAt)}</span>
      {canToggle && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          // 네이티브 disabled 는 초점을 body 로 떨어뜨린다 — aria-disabled 로 잠그고, 처리 중에는 누름 처리를 아예 달지 않는다(WP-3554).
          aria-disabled={pending || undefined}
          aria-busy={pending || undefined}
          className={pending ? `cursor-progress ${BUSY_OUTLINE_CLASS}` : undefined}
          {...(pending ? {} : focus.triggerProps(onUnlock))}
        >
          잠금 해제
        </Button>
      )}
    </div>
  )
}
