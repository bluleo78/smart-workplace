// 드라이브 사이드바 「Microsoft 365」 묶음 — 연결 상태·권한에 따라 내 OneDrive(WP-3354)와 SharePoint·Teams 라이브러리 입구를 보인다(WP-2992).
import { ChevronDown, ChevronRight, Cloud, Globe, HardDrive } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Link, useMatch, useSearchParams } from 'react-router-dom'

import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useM365Libraries } from '@/hooks/queries/useM365Drive'
import { useM365Connect } from '@/hooks/useM365Connect'
import { usePersistentToggle } from '@/hooks/usePersistentToggle'
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import { readM365Unconfigured, writeM365Unconfigured } from '@/lib/m365ConfiguredMemory'
import { m365LibraryLabel, m365LibraryPath, m365SelectedAccountId, MY_ONEDRIVE_NAME, parseAccount } from '@/lib/m365Drive'
import { failedWithoutData, pausedWithoutData } from '@/lib/queryFailure'
import type { M365AccountLibraries, M365SiteLibraries, M365TeamLibraries } from '@/types/m365Drive'

/** 계정 이메일 소제목 모양. */
const SUBHEAD_CLASS = 'px-3 pt-2 text-xs text-muted-foreground'

/**
 * 라이브러리 줄 하나 — 내 OneDrive·팀·사이트가 같은 모양을 쓴다. 주소에만 ?account 를 붙여 어느 계정으로 읽을지 넘긴다.
 * NavLink 는 쿼리를 보지 않아 같은 라이브러리를 가진 계정의 줄이 모두 선택되므로, Link 에 선택 여부를 받아 그린다(WP-3343).
 */
function LibraryRow({
  driveId,
  accountId,
  label,
  title,
  icon: Icon,
  selected,
}: {
  driveId: string
  accountId: number
  label: string
  /** 지금 주소가 가리키는 줄인지. */
  selected: boolean
  /** 줄 설명 — 팀·사이트를 가를 때만 쓴다. */
  title?: string
  icon: typeof HardDrive
}) {
  return (
    <Link
      to={m365LibraryPath(driveId, accountId)}
      title={title}
      data-testid={`drive-m365-library-${driveId}`}
      className={sidebarLinkClass({ isActive: selected })}
      aria-current={selected ? 'page' : undefined}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{label}</span>
    </Link>
  )
}

/**
 * 팀 또는 사이트의 라이브러리 줄들 — 소제목 없이 「공간」 줄과 같은 모양으로 한 목록에 잇는다(WP-3313).
 * 팀인지 사이트인지는 아이콘(드라이브·지구본)과 줄 설명(title)이 알려 준다.
 * 라이브러리가 하나면 팀·사이트 이름만, 둘 이상이면 「이름 · 라이브러리」로 줄을 가른다(m365LibraryLabel).
 */
function OwnerRows({
  owners,
  accountId,
  title,
  icon,
  hiddenDriveIds,
  selectedDriveId,
}: {
  owners: (M365TeamLibraries | M365SiteLibraries)[]
  accountId: number
  title: string
  icon: typeof HardDrive
  /** 다른 줄이 이미 보여 주는 라이브러리 — 줄만 빼고 이름 규칙의 개수에는 그대로 센다. */
  hiddenDriveIds?: Set<string>
  /** 이 계정에서 선택 표시할 라이브러리 — 없으면 null. */
  selectedDriveId: string | null
}) {
  return owners.flatMap((owner) =>
    owner.libraries.filter((lib) => !hiddenDriveIds?.has(lib.driveId)).map((lib) => (
      <LibraryRow
        key={lib.driveId}
        driveId={lib.driveId}
        accountId={accountId}
        label={m365LibraryLabel(owner.name, lib, owner.libraries.length)}
        title={title}
        icon={icon}
        selected={lib.driveId === selectedDriveId}
      />
    )),
  )
}

/** 계정 하나의 본문 — 권한 없음·오류·빈 목록·내 OneDrive/팀/사이트 줄을 상태별로 가른다. */
function AccountBody({
  account,
  connecting,
  onRequestConsent,
  selectedDriveId,
}: {
  account: M365AccountLibraries
  /** 이 계정에서 선택 표시할 라이브러리 — 다른 계정이 선택됐으면 null. */
  selectedDriveId: string | null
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
  const { oneDrive } = account
  const oneDriveRow = oneDrive && (
    <LibraryRow
      driveId={oneDrive.driveId}
      accountId={account.accountId}
      label={MY_ONEDRIVE_NAME}
      icon={Cloud}
      selected={oneDrive.driveId === selectedDriveId}
    />
  )
  if (account.status === 'ERROR') {
    // 팀·사이트만 실패했으면 읽어 둔 내 OneDrive 는 열 수 있게 남긴다.
    return (
      <>
        {oneDriveRow && <div className="mt-2">{oneDriveRow}</div>}
        <p className="px-3 pt-2 text-xs text-muted-foreground">불러오지 못했습니다</p>
      </>
    )
  }
  const empty = !oneDrive && ![...account.teams, ...account.sites].some((o) => o.libraries.length > 0)
  if (empty) {
    return <p className="px-3 pt-2 text-xs text-muted-foreground">표시할 라이브러리가 없습니다</p>
  }
  // 속한 팀의 사이트를 팔로우하면 같은 라이브러리가 양쪽에 온다 — 한 목록에서는 같은 줄이 둘로 보여 팀 줄만 남긴다.
  // 내 OneDrive 가 사이트 라이브러리로도 오면 맨 위 줄만 남긴다.
  const siteHiddenDriveIds = new Set(account.teams.flatMap((team) => team.libraries.map((lib) => lib.driveId)))
  if (oneDrive) siteHiddenDriveIds.add(oneDrive.driveId)
  return (
    // 「공간」 목록과 같은 간격(mt-2 space-y-1) — 내 OneDrive, 팀, 사이트 순.
    <div className="mt-2 space-y-1">
      {oneDriveRow}
      <OwnerRows
        owners={account.teams}
        accountId={account.accountId}
        title="내가 속한 팀"
        icon={HardDrive}
        selectedDriveId={selectedDriveId}
      />
      <OwnerRows
        owners={account.sites}
        accountId={account.accountId}
        title="팔로우한 사이트"
        icon={Globe}
        hiddenDriveIds={siteHiddenDriveIds}
        selectedDriveId={selectedDriveId}
      />
    </div>
  )
}

/**
 * 아직 데이터가 없는 본문(WP-3421) — 실패했거나 연결이 끊겨 멈췄으면 안내·다시 시도, 아니면 로딩 표시.
 * 감싸는 요소를 두지 않는다 — LoadErrorState 는 부모(묶음 본문 div)에 남은 목록으로 초점을 옮긴다.
 */
function PendingBody({ query }: { query: ReturnType<typeof useM365Libraries> }) {
  if (failedWithoutData(query) || pausedWithoutData(query)) {
    return (
      <LoadErrorState
        variant="inline"
        title="Microsoft 365 목록을 불러오지 못했습니다"
        queries={[query]}
        testId="drive-m365-group-error"
      />
    )
  }
  return (
    <div
      role="status"
      aria-label="Microsoft 365 목록을 불러오는 중"
      data-testid="drive-m365-loading"
      className="mt-2 space-y-1 px-3"
    >
      <Skeleton className="h-7" />
      <Skeleton className="h-7" />
      <Skeleton className="h-7" />
    </div>
  )
}

/**
 * 사이드바 「Microsoft 365」 묶음 — 응답 전에도 제목을 먼저 그려, 목록이 말없이 뒤늦게 나타나지 않게 한다(WP-3421).
 * 앱 미설정이면 머리까지 통째로 숨긴다. 미설정을 기억한 브라우저는 데이터가 없는 동안(로딩·실패)에도 숨겨, 머리가 깜박이거나 오류만 남지 않게 한다.
 * 데이터 없이 실패했거나 연결이 끊겨 멈췄으면 안내·다시 시도, 아직 받는 중이면 로딩 표시를 보인다. 재조회만 실패하면 목록을 그대로 둔다.
 * 그린 뒤에는 미연결이면 연결 단추를, 계정이 둘 이상이면 이메일 소제목으로 나눈다.
 * 머리 줄을 누르면 본문을 접고 펼치며, 상태는 이 브라우저에 기억한다(WP-3313).
 */
export function DriveM365Group() {
  const query = useM365Libraries()
  const { phase, start } = useM365Connect()
  const connecting = phase === 'connecting'
  const data = query.data
  const [open, toggle] = usePersistentToggle('drive.m365.open', true)
  // 펼친 본문 id — 사이드바가 두 번 그려지는 화면이 있어도 겹치지 않게 useId 로 만든다.
  const bodyId = useId()
  // 선택 표시할 줄(WP-3343) — 라이브러리 화면 주소의 driveId 와 계정으로 정한다.
  const selectedDriveId = useMatch('/drive/m365/drives/:driveId/*')?.params.driveId ?? null
  const [searchParams] = useSearchParams()
  const selectedAccountId =
    selectedDriveId == null ? null : m365SelectedAccountId(data, selectedDriveId, parseAccount(searchParams.get('account')))
  // 지난번 미설정 기억 — 마운트 때 한 번 읽는다. 조회는 기억과 상관없이 늘 나가, 그 뒤 설정되면 다시 보인다(WP-3421).
  const [rememberedUnconfigured] = useState(readM365Unconfigured)
  useEffect(() => {
    if (data) writeM365Unconfigured(data.configured === false)
  }, [data])

  // 앱 설정이 없으면 연결 흐름이 동작하지 않으므로 묶음 전체를 숨긴다. 데이터가 없으면 기억으로 판정한다.
  if (data ? data.configured === false : rememberedUnconfigured) return null
  const Chevron = open ? ChevronDown : ChevronRight

  return (
    <div data-testid="drive-m365">
      {/* 구분선은 묶음이 보일 때만 — 숨겨질 때 홀로 남지 않게 여기서 그린다. */}
      <div className="my-3 border-t" data-testid="drive-m365-divider" />
      <div className="flex items-center justify-between px-3" data-testid="drive-m365-header">
        {/* 머리 줄 전체가 단추. 모바일 목록 래퍼는 `.justify-between > .uppercase` 로 섹션 머리말을 알아보므로 바깥에 uppercase 를 두고,
            「Microsoft 365」는 고유명사라 글자만 normal-case 로 되돌린다.
            min-h-6(WCAG 2.5.8 최소 24px)은 -my-1 로 상쇄해 머리 줄 높이를 「공간」과 같게 둔다. 터치 영역은 「공간」의 ＋ 와 같다.
            글자색을 단추에서 물려받지 않는 까닭: 모바일 래퍼가 머리말 단추를 본문색으로 바꿔 「공간」 라벨보다 진해진다. */}
        <button
          type="button"
          data-testid="drive-m365-toggle"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={toggle}
          className={`group -my-1 flex min-h-6 w-full items-center justify-between rounded text-muted-foreground uppercase hover:text-foreground ${HIT_AREA_COARSE_TIGHT}`}
        >
          <span className="text-xs font-semibold text-muted-foreground normal-case group-hover:text-foreground">Microsoft 365</span>
          <Chevron className="h-4 w-4 shrink-0" aria-hidden />
        </button>
      </div>
      {open && (
        <div id={bodyId}>
          {data === undefined ? (
            <PendingBody query={query} />
          ) : !data.connected ? (
            <div className="space-y-2 px-3 pt-2 text-xs text-muted-foreground" data-testid="drive-m365-connect">
              <p>Microsoft 계정을 연결하면 OneDrive·SharePoint·Teams 문서를 볼 수 있습니다</p>
              <Button variant="outline" size="sm" disabled={connecting} onClick={() => start()}>
                Microsoft 계정 연결
              </Button>
            </div>
          ) : (
            <nav aria-label="Microsoft 365 라이브러리" data-testid="drive-m365-libraries" className="space-y-1">
              {data.accounts.map((account) => (
                <div key={account.accountId} className="space-y-1">
                  {data.accounts.length >= 2 && (
                    <div className={SUBHEAD_CLASS} data-testid={`drive-m365-account-${account.accountId}`}>
                      {account.email}
                    </div>
                  )}
                  <AccountBody
                    account={account}
                    selectedDriveId={account.accountId === selectedAccountId ? selectedDriveId : null}
                    connecting={connecting}
                    onRequestConsent={() => start({ sharepoint: true })}
                  />
                </div>
              ))}
            </nav>
          )}
        </div>
      )}
    </div>
  )
}
