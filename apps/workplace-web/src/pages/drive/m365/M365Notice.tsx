// Microsoft 365 드라이브 안내 — 미연결·권한 없음·볼 권한 없음·찾을 수 없음 네 가지 막힌 상태를 한 모양으로 보인다(WP-2992).
import { FolderSearch } from 'lucide-react'

import { emptyStateDescriptionClass, emptyStateIconClass, emptyStateTitleClass } from '@/components/layout/empty-state'
import { Button } from '@/components/ui/button'
import { useM365Libraries } from '@/hooks/queries/useM365Drive'
import { useM365Connect } from '@/hooks/useM365Connect'
import type { M365ErrorKind } from '@/lib/m365Drive'
import { cn } from '@/lib/utils'

/** 종류별 문구 — 제목·설명(선택). 행동 단추는 not-connected·consent 만 둔다. */
const COPY: Record<Exclude<M365ErrorKind, 'other'>, { title: string; description?: string }> = {
  'not-connected': { title: 'Microsoft 계정 연결', description: 'Microsoft 계정을 연결하면 OneDrive·SharePoint·Teams 문서를 볼 수 있습니다' },
  consent: { title: 'SharePoint 권한이 아직 없습니다 — 관리자 동의 뒤 보입니다' },
  forbidden: { title: '볼 권한이 없습니다' },
  'not-found': { title: '찾을 수 없습니다' },
}

/**
 * 막힌 상태 안내 한 칸 — 아이콘·제목(h2)·설명·행동.
 * 연결·권한 요청은 팝업 훅(useM365Connect)이 맡고, 성공하면 m365 쿼리가 무효화되어 화면이 스스로 다시 불러온다.
 * 라이브러리 화면과 파일 링크 이동 화면이 함께 쓴다.
 */
export function M365Notice({ kind, testId }: { kind: Exclude<M365ErrorKind, 'other'>; testId: string }) {
  const { phase, start } = useM365Connect()
  const { title, description } = COPY[kind]
  const connecting = phase === 'connecting'
  // 서버에 Microsoft 앱 설정이 없으면 연결 흐름이 동작하지 않으므로 단추 없이 문구만 보인다.
  const configured = useM365Libraries().data?.configured !== false
  return (
    <div data-testid={testId} className="flex flex-col items-center gap-2 px-4 py-12 text-center">
      <FolderSearch className={emptyStateIconClass} aria-hidden />
      <h2 className={emptyStateTitleClass}>{title}</h2>
      {description && <p className={cn('max-w-sm', emptyStateDescriptionClass)}>{description}</p>}
      {configured && kind === 'not-connected' && (
        <Button className="mt-2" size="sm" disabled={connecting} onClick={() => start()}>
          Microsoft 계정 연결
        </Button>
      )}
      {configured && kind === 'consent' && (
        <Button className="mt-2" size="sm" disabled={connecting} onClick={() => start({ sharepoint: true })}>
          권한 요청
        </Button>
      )}
    </div>
  )
}
