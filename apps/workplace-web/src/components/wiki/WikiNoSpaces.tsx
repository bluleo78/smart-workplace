import { BookOpen } from 'lucide-react'

import { MobileEmptyState } from '@/components/mobile/MobileEmptyState'
import { Button } from '@/components/ui/button'

/**
 * 노트 스페이스가 하나도 없을 때의 빈 상태(WP-143) — 안내 + [공간 만들기].
 * 모바일 노트 목록(사이드바 자리)과 데스크톱 /wiki 본문이 함께 쓴다. 빈 선택 상자만 보이거나
 * "노트 공간을 준비 중…"에 머무는 대신, 다음 행동(공간 생성)을 바로 제공한다.
 * onCreate 가 없으면(프로젝트 노트 탭, WP-1481 — 공간은 프로젝트가 정한다) 만들기 버튼 없이 안내만 둔다.
 * 생성 다이얼로그는 호출부가 useWikiCreateSpaceDialog 로 소유하고 onCreate 로 연다.
 */
export function WikiNoSpaces({
  className,
  onCreate,
  createButtonRef,
}: {
  className?: string
  onCreate?: () => void
  // [공간 만들기] 단추 ref — 호출부가 생성 다이얼로그의 returnFocusRef 로 넘겨, 닫힌 뒤 포커스가 이 단추로 돌아오게 한다(WP-2602).
  createButtonRef?: React.Ref<HTMLButtonElement>
}) {
  return (
    <MobileEmptyState
      data-testid="wiki-no-spaces"
      className={className}
      icon={BookOpen}
      title="노트 공간이 없습니다"
      description="공간을 만들면 페이지를 작성하고 팀과 공유할 수 있습니다."
      action={
        onCreate && (
          <Button ref={createButtonRef} className="h-11 px-5" onClick={onCreate} data-testid="wiki-no-spaces-create">
            공간 만들기
          </Button>
        )
      }
    />
  )
}
