// 드라이브 사이드바 「Microsoft 365」 묶음 — 연결 상태·권한에 따라 SharePoint·Teams 라이브러리 입구를 보인다(WP-2992).
import { Globe, Library, Users } from 'lucide-react'
import { NavLink } from 'react-router-dom'

import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { useM365Libraries } from '@/hooks/queries/useM365Drive'
import { useM365Connect } from '@/hooks/useM365Connect'
import { m365LibraryLabel, m365LibraryPath } from '@/lib/m365Drive'
import { failedWithoutData } from '@/lib/queryFailure'
import type { M365AccountLibraries, M365SiteLibraries, M365TeamLibraries } from '@/types/m365Drive'

/** 소제목(「내가 속한 팀」·계정 이메일 등) 공통 모양. */
const SUBHEAD_CLASS = 'px-3 pt-2 text-xs text-muted-foreground'

/**
 * 팀·사이트 묶음 하나 — 소제목 아래 라이브러리 줄들.
 * 라이브러리가 하나면 팀·사이트 이름만, 둘 이상이면 「이름 · 라이브러리」로 줄을 가른다(m365LibraryLabel).
 * 줄의 주소에만 ?account 를 붙여 어느 계정으로 읽을지 화면에 넘긴다.
 */
function OwnerRows({
  owners,
  accountId,
  title,
  icon: Icon,
}: {
  owners: (M365TeamLibraries | M365SiteLibraries)[]
  accountId: number
  title: string
  icon: typeof Users
}) {
  const withLibraries = owners.filter((o) => o.libraries.length > 0)
  if (withLibraries.length === 0) return null
  return (
    <>
      <div className={`${SUBHEAD_CLASS} flex items-center gap-1`}>
        <Icon className="h-3 w-3 shrink-0" aria-hidden />
        {title}
      </div>
      {withLibraries.flatMap((owner) =>
        owner.libraries.map((lib) => (
          <NavLink
            key={lib.driveId}
            to={m365LibraryPath(lib.driveId, accountId)}
            data-testid={`drive-m365-library-${lib.driveId}`}
            className={sidebarLinkClass}
          >
            <Library className="h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{m365LibraryLabel(owner.name, lib, owner.libraries.length)}</span>
          </NavLink>
        )),
      )}
    </>
  )
}

/** 계정 하나의 본문 — 권한 없음·오류·빈 목록·팀/사이트 줄을 상태별로 가른다. */
function AccountBody({
  account,
  connecting,
  onRequestConsent,
}: {
  account: M365AccountLibraries
  connecting: boolean
  onRequestConsent: () => void
}) {
  if (account.status === 'CONSENT_REQUIRED') {
    return (
      <div className="space-y-2 px-3 pt-2 text-xs text-muted-foreground">
        <p>SharePoint 권한이 아직 없습니다 — 관리자 동의 뒤 보입니다</p>
        <Button variant="outline" size="sm" disabled={connecting} onClick={onRequestConsent}>
          권한 요청
        </Button>
      </div>
    )
  }
  if (account.status === 'ERROR') {
    return <p className="px-3 pt-2 text-xs text-muted-foreground">불러오지 못했습니다</p>
  }
  const empty = ![...account.teams, ...account.sites].some((o) => o.libraries.length > 0)
  if (empty) {
    return <p className="px-3 pt-2 text-xs text-muted-foreground">표시할 라이브러리가 없습니다</p>
  }
  return (
    <>
      <OwnerRows owners={account.teams} accountId={account.accountId} title="내가 속한 팀" icon={Users} />
      <OwnerRows owners={account.sites} accountId={account.accountId} title="팔로우한 사이트" icon={Globe} />
    </>
  )
}

/**
 * 사이드바 「Microsoft 365」 묶음 — 머리는 늘 보이고, 본문은 조회 결과에 따라 달라진다.
 * 로딩 중에는 머리만 그려 깜박임을 줄이고, 미연결이면 연결 단추를, 계정이 둘 이상이면 이메일 소제목으로 나눈다.
 */
export function DriveM365Group() {
  const query = useM365Libraries()
  const { phase, start } = useM365Connect()
  const connecting = phase === 'connecting'
  const data = query.data
  const accounts = data?.accounts ?? []

  // 서버에 Microsoft 앱 설정이 없으면 연결 흐름이 동작하지 않으므로 묶음 전체를 숨긴다.
  if (data?.configured === false) return null

  return (
    <div data-testid="drive-m365">
      {/* 구분선은 묶음이 보일 때만 — 숨겨질 때 홀로 남지 않게 여기서 그린다. */}
      <div className="my-3 border-t" data-testid="drive-m365-divider" />
      <div className="flex items-center justify-between px-3" data-testid="drive-m365-header">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Microsoft 365</span>
      </div>
      {failedWithoutData(query) && (
        <LoadErrorState variant="inline" title="불러오지 못했습니다" queries={[query]} testId="drive-m365-error" />
      )}
      {data && !data.connected && (
        <div className="space-y-2 px-3 pt-2 text-xs text-muted-foreground" data-testid="drive-m365-connect">
          <p>Microsoft 계정을 연결하면 SharePoint·Teams 문서를 볼 수 있습니다</p>
          <Button variant="outline" size="sm" disabled={connecting} onClick={() => start()}>
            Microsoft 계정 연결
          </Button>
        </div>
      )}
      {data?.connected && (
        <nav aria-label="Microsoft 365 라이브러리" data-testid="drive-m365-libraries" className="space-y-1">
          {accounts.map((account) => (
            <div key={account.accountId} className="space-y-1">
              {accounts.length >= 2 && (
                <div className={SUBHEAD_CLASS} data-testid={`drive-m365-account-${account.accountId}`}>
                  {account.email}
                </div>
              )}
              <AccountBody
                account={account}
                connecting={connecting}
                onRequestConsent={() => start({ sharepoint: true })}
              />
            </div>
          ))}
        </nav>
      )}
    </div>
  )
}
