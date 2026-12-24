// 쓰기 동의 전 안내(WP-3310) — 올리거나 정리하려 할 때(WP-3356) 목록 위에 띄운다. 목록·미리 보기·내려받기는 그대로라 화면을 대신하지 않는다.
import { pageGutterClass } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import type { M365ConnectPhase } from '@/hooks/useM365Connect'
import { cn } from '@/lib/utils'

/**
 * 안내 한 줄과 「권한 요청」. 연결 흐름(useM365Connect)은 화면이 들고 있다 — 이 안내는 폴더를 옮기면 잠깐 내려가기 때문.
 *
 * @param phase 연결 중이면 단추를 끈다
 * @param onRequest 권한 요청 팝업 열기 — 클릭 처리 안에서 바로 불러야 팝업이 차단되지 않는다
 */
export function M365WriteConsentNotice({ phase, onRequest }: { phase: M365ConnectPhase; onRequest: () => void }) {
  return (
    <div
      role="status"
      data-testid="drive-m365-write-consent"
      className={cn('flex flex-wrap items-center justify-between gap-2 border-b bg-muted py-2 text-sm', pageGutterClass)}
    >
      <p className="min-w-0">쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="ml-auto"
        disabled={phase === 'connecting'}
        onClick={onRequest}
      >
        권한 요청
      </Button>
    </div>
  )
}
