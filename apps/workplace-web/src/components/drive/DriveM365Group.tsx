// 드라이브 사이드바 「Microsoft 365」 묶음 — 연결 상태·권한에 따라 내 OneDrive(WP-3354)와 SharePoint·Teams 라이브러리 입구를 보인다(WP-2992).
import { ChevronDown, ChevronRight, Cloud, Globe, HardDrive } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useMatch, useSearchParams } from 'react-router-dom'

import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useM365Libraries } from '@/hooks/queries/useM365Drive'
import { useListUnavailable } from '@/hooks/useListUnavailable'
import { useM365Connect } from '@/hooks/useM365Connect'
import { usePersistentToggle } from '@/hooks/usePersistentToggle'
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import { readM365Unconfigured, writeM365Unconfigured } from '@/lib/m365ConfiguredMemory'
import {
  type M365LibraryGroup,
  m365LibraryGroups,
  m365LibraryPath,
  m365SelectedAccountId,
  parseAccount,
} from '@/lib/m365Drive'
import type { M365AccountLibraries } from '@/types/m365Drive'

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
 * 종류별 줄 모양 — 팀·사이트는 소제목 없이 「공간」 줄과 같은 모양으로 한 목록에 잇고(WP-3313), 어느 쪽인지는 아이콘(드라이브·지구본)과
 * 줄 설명(title)이 알려 준다.
 */
const ROW_KINDS: Record<M365LibraryGroup['libraries'][number]['kind'], { icon: typeof HardDrive; title?: string }> = {
  onedrive: { icon: Cloud },
  team: { icon: HardDrive, title: '내가 속한 팀' },
  site: { icon: Globe, title: '팔로우한 사이트' },
}

/** 계정 하나의 본문 — 권한 없음·오류·빈 목록·내 OneDrive/팀/사이트 줄을 상태별로 가른다. */
function AccountBody({
  account,
  connecting,
  onRequestConsent,
  selectedDriveId,
  query,
  focusAfterRetry,
}: {
  account: M365AccountLibraries
  /** 이 계정에서 선택 표시할 라이브러리 — 다른 계정이 선택됐으면 null. */
  selectedDriveId: string | null
  connecting: boolean
  onRequestConsent: () => void
  /** 안내의 「다시 시도」가 다시 받을 목록 조회 — 계정별 조회가 없어 모든 계정을 함께 다시 받는다. */
  query: ReturnType<typeof useM365Libraries>
  focusAfterRetry: () => HTMLElement | null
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
  // 순서·중복 제거·이름은 복사 창의 선택지와 같은 규칙(m365LibraryGroups).
  const libraries = m365LibraryGroups(account).flatMap((group) => group.libraries)
  // ERROR 는 팀·사이트 목록 중 한쪽만 실패했을 수도 있다 — 읽은 줄은 열 수 있게 남기고, 일부만 실패했다는 안내를 아래에 붙인다.
  // 응답은 200 이라 캐시(5분)에 남으므로, 새로 고치지 않고도 다시 받게 「다시 시도」를 둔다(WP-3409).
  const failed = account.status === 'ERROR'
  if (libraries.length === 0 && !failed) {
    return <p className="px-3 pt-2 text-xs text-muted-foreground">표시할 라이브러리가 없습니다</p>
  }
  return (
    <>
      {libraries.length > 0 && (
        // 「공간」 목록과 같은 간격(mt-2 space-y-1).
        <div className="mt-2 space-y-1">
          {libraries.map((l) => (
            <LibraryRow
              key={l.driveId}
              driveId={l.driveId}
              accountId={account.accountId}
              label={l.name}
              selected={l.driveId === selectedDriveId}
              {...ROW_KINDS[l.kind]}
            />
          ))}
        </div>
      )}
      {failed && (
        <LoadErrorState
          variant="inline"
          title={libraries.length > 0 ? '일부 목록을 불러오지 못했습니다' : '불러오지 못했습니다'}
          // 좁은 사이드바에서 「못했습/니다」처럼 낱말 가운데서 끊기지 않게 한다.
          className="break-keep"
          queries={[query]}
          focusAfterRetry={focusAfterRetry}
          testId={`drive-m365-account-error-${account.accountId}`}
        />
      )}
    </>
  )
}

/**
 * 아직 데이터가 없는 본문(WP-3421) — 실패했거나 연결이 끊겨 멈췄으면(각각의 문구로) 안내·다시 시도, 아니면 로딩 표시.
 * 감싸는 요소를 두지 않는다 — LoadErrorState 는 부모(묶음 본문 div)에 남은 목록으로 초점을 옮긴다.
 */
function PendingBody({
  query,
  focusAfterRetry,
}: {
  query: ReturnType<typeof useM365Libraries>
  focusAfterRetry: () => HTMLElement | null
}) {
  // 끊김 안내는 다시 연결돼 받는 동안에도 남는다 — 로딩 표시로 바꾸면 「다시 시도」에 있던 초점이 사라진다(WP-3604).
  const { errorProps } = useListUnavailable(query, 'm365', 'Microsoft 365 목록을 불러오지 못했습니다')
  if (errorProps) {
    return <LoadErrorState variant="inline" {...errorProps} focusAfterRetry={focusAfterRetry} testId="drive-m365-group-error" />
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
export function DriveM365Group({
  focusWhenHidden,
}: {
  /** 「다시 시도」가 앱 미설정으로 끝나 묶음이 통째로 사라질 때 초점을 받을, 묶음 밖에 늘 남는 요소를 돌려준다(WP-3421). */
  focusWhenHidden: () => HTMLElement | null
}) {
  // 묶음이 아직 그려져 있는지 가르는 데 쓴다 — 사라지면 null 이 된다.
  const groupRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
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
  // 묶음이 남아 있으면 null — LoadErrorState 의 기본 순서대로 불러온 목록의 줄로 간다.
  const focusAfterRetry = () => (groupRef.current ? null : focusWhenHidden())
  // 계정 안내는 계정 자리 안에서만 줄을 찾는다 — 다시 받은 계정에 누를 것이 없거나(빈 목록) 계정이 사라졌으면 묶음 제목 단추로 보낸다.
  const focusAfterAccountRetry = (accountId: number) => () => {
    if (!groupRef.current) return focusWhenHidden()
    return (
      groupRef.current.querySelector<HTMLElement>(`[data-m365-account="${accountId}"] :is(a, button)`) ?? toggleRef.current
    )
  }

  return (
    <div ref={groupRef} data-testid="drive-m365">
      {/* 구분선은 묶음이 보일 때만 — 숨겨질 때 홀로 남지 않게 여기서 그린다. */}
      <div className="my-3 border-t" data-testid="drive-m365-divider" />
      <div className="flex items-center justify-between px-3" data-testid="drive-m365-header">
        {/* 머리 줄 전체가 단추. 모바일 목록 래퍼는 `.justify-between > .uppercase` 로 섹션 머리말을 알아보므로 바깥에 uppercase 를 두고,
            「Microsoft 365」는 고유명사라 글자만 normal-case 로 되돌린다.
            min-h-6(WCAG 2.5.8 최소 24px)은 -my-1 로 상쇄해 머리 줄 높이를 「공간」과 같게 둔다. 터치 영역은 「공간」의 ＋ 와 같다.
            글자색을 단추에서 물려받지 않는 까닭: 모바일 래퍼가 머리말 단추를 본문색으로 바꿔 「공간」 라벨보다 진해진다. */}
        <button
          ref={toggleRef}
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
            <PendingBody query={query} focusAfterRetry={focusAfterRetry} />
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
                <div key={account.accountId} className="space-y-1" data-m365-account={account.accountId}>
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
                    query={query}
                    focusAfterRetry={focusAfterAccountRetry(account.accountId)}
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
