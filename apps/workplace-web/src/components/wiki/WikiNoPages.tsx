import { FileText } from 'lucide-react'

import { AiLabel } from '@/components/ai/AiLabel'
import { MobileEmptyState } from '@/components/mobile/MobileEmptyState'
import { Button } from '@/components/ui/button'
import { busyOutlineProps, busyPrimaryProps } from '@/lib/busyControl'
import { cn } from '@/lib/utils'

import type { NewWikiPageStart } from './useCreateWikiPageAndOpen'

/**
 * 모바일 노트 목록에서 공간에 페이지가 하나도 없을 때의 빈 상태(WP-179) — 안내 + [새 페이지 만들기]·[AI 초안으로 시작].
 * 모바일은 공간 화면이 목록(페이지 트리)이라 데스크톱 본문 빈 상태(WikiPageView)가 보이지 않으므로, 같은 두 진입점을 여기서 준다.
 * 생성·이동은 호출부가 useCreateWikiPageAndOpen 으로 소유하고 onCreate 로 넘긴다.
 * 만드는 중(pending)에도 단추를 끄지 않는다 — 끄면 키보드 초점이 본문으로 떨어진다. 알리기만 하고 누르기는 여기서 무시한다(WP-3607).
 */
export function WikiNoPages({
  className,
  onCreate,
  pending,
}: {
  className?: string
  /** 없으면(읽기 전용 공간, WP-602) 만들기 버튼 없이 안내만 둔다. */
  onCreate?: (start: NewWikiPageStart) => void
  pending: boolean
}) {
  const primary = busyPrimaryProps(pending)
  const outline = busyOutlineProps(pending)
  const create = (start: NewWikiPageStart) => {
    if (!pending) onCreate?.(start)
  }
  return (
    <MobileEmptyState
      data-testid="wiki-no-pages"
      className={className}
      icon={FileText}
      title="아직 페이지가 없습니다"
      description={onCreate ? '새 페이지를 만들거나 AI 초안으로 시작해 보세요.' : '이 공간은 읽기만 할 수 있습니다.'}
      action={
        onCreate && <div className="flex w-56 flex-col gap-2">
          <Button {...primary} className={cn('h-11 w-full', primary.className)} onClick={() => create('title')} data-testid="wiki-no-pages-create">
            새 페이지 만들기
          </Button>
          <Button
            variant="outline"
            {...outline}
            className={cn('h-11 w-full', outline.className)}
            onClick={() => create('aiDraft')}
            data-testid="wiki-no-pages-ai-draft"
          >
            <AiLabel>AI 초안으로 시작</AiLabel>
          </Button>
        </div>
      }
    />
  )
}
