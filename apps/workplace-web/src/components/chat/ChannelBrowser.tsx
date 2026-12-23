// 공개 채널 탐색 모달 — q 검색 + 결과 목록. 비멤버엔 "참여". 비공개는 서버 미반환.
// 참여 중 행은 줄 전체가 그 채널로 가는 링크다(WP-3104). 미참여 공개 채널은 메시지 조회가 403 이라 링크 없이 「참여」 단추만 둔다.
import { Hash, SearchX } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { ListEmptyState } from '@/components/issue/ListEmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { ResultStatus } from '@/components/ResultStatus'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useDiscoverChannels } from '@/hooks/queries/useDiscoverChannels'
import { useJoinChannel } from '@/hooks/queries/useJoinChannel'
import { useDebounceValue } from '@/hooks/useDebounceValue'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { chatConversationPath } from '@/lib/appUrl'
import { channelBareName } from '@/lib/channelHashName'
import { failedWithoutData } from '@/lib/queryFailure'

/** 탐색 결과 행 표식 — 「참여」가 성공해 단추가 링크로 바뀌면 포커스를 같은 행의 링크로 잇는 데 쓴다. */
const ROW_SELECTOR = '[data-channel-row]'
const rowLink = (row: HTMLElement) => row.querySelector<HTMLElement>('a[href]')

export function ChannelBrowser({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="channel-browser"
        // 링크로 이동해 닫힐 때 새 채널 화면의 입력창이 이미 초점을 받았으면 여는 단추(사이드바 「탐색」)로 빼앗아 오지 않는다.
        // 받은 곳이 없으면(이미 연 채널·입력창 없는 채널·Esc) 기본 복원대로 여는 단추로 돌린다.
        onCloseAutoFocus={(e) => {
          if (!focusLostOrDetached()) e.preventDefault()
        }}
      >
        <ChannelBrowserBody onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * 대화상자 내용 — 닫히면 Radix 가 내용을 내리므로 검색어 같은 상태가 저절로 비워진다(다시 열면 전체 목록부터, WP-3104 리뷰).
 */
function ChannelBrowserBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const debounced = useDebounceValue(query, 300)
  // 내용은 열린 동안에만 그려지므로 늘 조회한다.
  const discover = useDiscoverChannels(debounced, true)
  const channels = discover.data
  // 조회 실패(WP-2568) — 데이터 없이 실패하면 안내만 보인다. 실패를 「공개 채널이 없습니다.」·무한 「불러오는 중…」으로 그리면 채널이 없다고 오해한다.
  // 다시 부르는 동안(pending)에도 안내를 유지하려 isError 대신 failedWithoutData 로 판정하고, 이미 받은 목록이 있으면(재조회 실패) 목록을 그대로 둔다.
  const failed = failedWithoutData(discover)
  const join = useJoinChannel()
  // 「검색어 지우기」 단추는 목록이 돌아오면 사라지므로, 누른 뒤 포커스를 검색 칸으로 옮겨 키보드 사용자가 바로 이어 입력하게 한다.
  const searchRef = useRef<HTMLInputElement>(null)
  // 결과 영역 — 다시 시도가 성공한 뒤 초점을 받을 조작 요소(참여 중 채널 링크·「참여」·「검색어 지우기」)가 있는지 본다.
  const resultsRef = useRef<HTMLDivElement>(null)
  // 「참여」가 성공해 단추가 사라지면 초점이 body 로 떨어진다 — 같은 행의 링크로 잇는다(행이 없으면 검색 칸).
  // 채널 행만 감싼 목록에 단다 — 실패 안내의 「다시 시도」가 사라질 때는 LoadErrorState 가 초점을 정한다.
  const searchFallback = useCallback(() => searchRef.current, [])
  const setRescueList = useListFocusRescue(channels, searchFallback, ROW_SELECTOR, rowLink)
  // 다시 시도 성공 뒤 초점 자리(WP-2568 리뷰 후속) — 결과에 조작 요소(채널 링크·「참여」 단추)가 있으면 null 로 LoadErrorState 기본 순서(첫 조작 요소)를 따르고,
  // 0건 안내뿐이면 검색 칸으로 보낸다 — 그대로 두면 초점이 body 로 떨어진다.
  const focusAfterRetry = () =>
    resultsRef.current?.querySelector('a[href], button:not([disabled])') ? null : searchRef.current
  // 조회에 실제로 쓰인 검색어(공백 제거) — 0건 문구를 가르는 기준. 입력 중인 query 가 아니라 debounced 라서 결과와 문구가 어긋나지 않는다.
  const term = debounced.trim()

  return (
    <>
      <DialogHeader>
        <DialogTitle>채널 탐색</DialogTitle>
        <DialogDescription className="sr-only">채널 탐색</DialogDescription>
      </DialogHeader>
      <Input
        ref={searchRef}
        data-testid="channel-browser-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="채널 이름으로 검색"
        aria-label="채널 검색"
      />
      {/* WP-3260: 목록이 바뀌어도 화면 낭독기는 스스로 읽지 않아 개수·0건을 알린다. 결과 상자에 role=status 를 달면 행 전체가 읽혀 따로 둔다.
          늘 마운트해야 바뀐 문구가 읽힌다. 다시 받는 중(캐시의 옛 목록)·조회 실패(데이터 없음)에는 읽지 않는다. */}
      <ResultStatus
        conditionKey={term}
        ready={channels !== undefined && !discover.isFetching}
        text={channels?.length ? `채널 ${channels.length}개` : term ? '검색 결과가 없습니다' : '공개 채널이 없습니다'}
        testId="channel-browser-result-status"
      />
      <div ref={resultsRef} className="max-h-80 space-y-1 overflow-y-auto">
        {failed && (
          <LoadErrorState
            title="채널 목록을 불러오지 못했습니다"
            queries={[discover]}
            testId="channel-browser-error"
            className="py-8"
            focusAfterRetry={focusAfterRetry}
          />
        )}
        {/* 실패 중엔 channels 가 없어 0건·목록은 저절로 안 그려진다 — 다시 부르는 동안 isLoading 이 참이 되는 로딩 문구만 막는다. */}
        {!failed && discover.isLoading && <div className="px-1 text-sm text-muted-foreground">불러오는 중…</div>}
        {/* 0건 — 검색어가 있으면 「검색 결과 없음」(공용 ListEmptyState + 검색어 지우기, 연락처 화면과 같은 모양), 없으면 「공개 채널 없음」으로 가른다(WP-2462, 디자인 시스템 06 §B).
            공백만 입력한 경우는 검색어 없음으로 본다 — trim 한 값(term)으로 유무를 판단한다. */}
        {channels?.length === 0 &&
          (term ? (
            <ListEmptyState
              icon={SearchX}
              title="검색 결과가 없습니다"
              description={`「${term}」에 맞는 채널이 없습니다`}
              action={{
                label: '검색어 지우기',
                testId: 'channel-browser-clear-search',
                onClick: () => {
                  setQuery('')
                  searchRef.current?.focus()
                },
              }}
              testId="channel-browser-empty"
              className="py-8"
            />
          ) : (
            <div data-testid="channel-browser-empty" className="px-1 py-4 text-sm text-muted-foreground">
              공개 채널이 없습니다.
            </div>
          ))}
        <div ref={setRescueList} className="space-y-1">
          {channels?.map((c) => {
            const name = channelBareName(c.name)
            // 이름·아이콘·인원 — 참여 중이면 링크 안에, 미참여면 링크 없이 같은 모양으로 그린다.
            const label = (
              <>
                <Hash className="h-4 w-4 shrink-0 text-muted-foreground" />
                {/* WP-2743: 말줄임으로 잘린 채널 이름을 호버 title 로 전체 읽게 한다(사이드바 채널 행과 같은 방식). */}
                <span className="flex-1 truncate" title={name}>{name}</span>
                <span id={`channel-browser-count-${c.id}`} className="text-xs text-muted-foreground">{c.memberCount}명</span>
              </>
            )
            const rowClass = 'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm'
            return c.member ? (
              <div key={c.id} data-channel-row data-testid={`channel-browser-row-${c.id}`}>
                {/* 대화상자는 사이드바에 남아 이동해도 저절로 닫히지 않아 직접 닫는다 — 수식 키(새 탭·창)는 닫지 않는다.
                    접근 이름은 채널 이름만, 인원 수·「참여 중」은 설명으로 읽힌다. */}
                <Link
                  to={chatConversationPath(c.id, false)}
                  data-testid={`channel-browser-open-${c.id}`}
                  aria-label={name}
                  aria-describedby={`channel-browser-count-${c.id} channel-browser-joined-${c.id}`}
                  onClick={(e) => {
                    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return
                    onClose()
                  }}
                  className={`${rowClass} hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                >
                  {label}
                  <span id={`channel-browser-joined-${c.id}`} className="text-xs text-muted-foreground">참여 중</span>
                </Link>
              </div>
            ) : (
              <div key={c.id} data-channel-row data-testid={`channel-browser-row-${c.id}`} className={rowClass}>
                <div className="flex min-w-0 flex-1 items-center gap-2">{label}</div>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`channel-browser-join-${c.id}`}
                  disabled={join.isPending}
                  onClick={() => join.mutate(c.id)}
                >
                  참여
                </Button>
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
