// 공개 채널 탐색 모달 — q 검색 + 결과 목록. 비멤버엔 "참여". 비공개는 서버 미반환.
import { Hash, SearchX } from 'lucide-react'
import { useRef, useState } from 'react'

import { ListEmptyState } from '@/components/issue/ListEmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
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
import { channelBareName } from '@/lib/channelHashName'
import { failedWithoutData } from '@/lib/queryFailure'

export function ChannelBrowser({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  const [query, setQuery] = useState('')
  const debounced = useDebounceValue(query, 300)
  // 모달 열린 동안에만 검색 호출.
  const discover = useDiscoverChannels(debounced, open)
  const channels = discover.data
  // 조회 실패(WP-2568) — 데이터 없이 실패하면 안내만 보인다. 실패를 「공개 채널이 없습니다.」·무한 「불러오는 중…」으로 그리면 채널이 없다고 오해한다.
  // 다시 부르는 동안(pending)에도 안내를 유지하려 isError 대신 failedWithoutData 로 판정하고, 이미 받은 목록이 있으면(재조회 실패) 목록을 그대로 둔다.
  const failed = failedWithoutData(discover)
  const join = useJoinChannel()
  // 「검색어 지우기」 단추는 목록이 돌아오면 사라지므로, 누른 뒤 포커스를 검색 칸으로 옮겨 키보드 사용자가 바로 이어 입력하게 한다.
  const searchRef = useRef<HTMLInputElement>(null)
  // 결과 영역 — 다시 시도가 성공한 뒤 초점을 받을 조작 요소(「참여」·「검색어 지우기」)가 있는지 본다.
  const resultsRef = useRef<HTMLDivElement>(null)
  // 다시 시도 성공 뒤 초점 자리(WP-2568 리뷰 후속) — 결과에 조작 요소가 있으면 null 로 LoadErrorState 기본 순서(첫 조작 요소)를 따르고,
  // 0건 안내뿐이거나 모두 「참여 중」이라 없으면 검색 칸으로 보낸다 — 그대로 두면 초점이 body 로 떨어진다.
  const focusAfterRetry = () =>
    resultsRef.current?.querySelector('button:not([disabled])') ? null : searchRef.current
  // 조회에 실제로 쓰인 검색어(공백 제거) — 0건 문구를 가르는 기준. 입력 중인 query 가 아니라 debounced 라서 결과와 문구가 어긋나지 않는다.
  const term = debounced.trim()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="channel-browser">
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
          {channels?.map((c) => (
            <div
              key={c.id}
              data-testid={`channel-browser-row-${c.id}`}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/50"
            >
              <Hash className="h-4 w-4 shrink-0 text-muted-foreground" />
              {/* WP-2743: 말줄임으로 잘린 채널 이름을 호버 title 로 전체 읽게 한다(사이드바 채널 행과 같은 방식). */}
              <span className="flex-1 truncate" title={channelBareName(c.name)}>{channelBareName(c.name)}</span>
              <span className="text-xs text-muted-foreground">{c.memberCount}명</span>
              {c.member ? (
                <span className="text-xs text-muted-foreground">참여 중</span>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`channel-browser-join-${c.id}`}
                  disabled={join.isPending}
                  onClick={() => join.mutate(c.id)}
                >
                  참여
                </Button>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
