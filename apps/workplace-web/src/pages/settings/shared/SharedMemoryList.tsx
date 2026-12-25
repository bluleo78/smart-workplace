// WP-386 고른 공간의 공용 메모리 — 제목(데스크톱) · n / 50 · (기록 보기, Task 17 headerAction) · 안내 문구, 검색칸(서버 q, 300ms) · 「＋ 직접 추가」(canAdd),
// 목록은 인피니트 스크롤(30개씩 — 끝은 공용 SettingsLoadMoreFooter: 자동 로드·불러오는 중·실패 안내와 다시 시도, WP-3408). 「N개 더 보기」 버튼은 쓰지 않는다(디자인 시스템 §A-3).
import { type ReactNode, useMemo, useState } from 'react';

import { SettingsLoadMoreFooter } from '@/components/layout/SettingsLoadMoreFooter';
import { LoadErrorState } from '@/components/LoadErrorState';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Skeleton } from '@/components/ui/skeleton';
import { useCreateSharedAiMemory, useSharedAiMemories } from '@/hooks/queries/useSharedAiMemories';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { showsUnavailable } from '@/lib/queryFailure';
import { refOf, spaceHint, spaceLabel } from '@/lib/sharedAiMemory';
import { andParticle } from '@/lib/utils';
import { AiMemoryContentEditor } from '@/pages/settings/AiMemoryContentEditor';
import { SharedMemoryRow } from '@/pages/settings/shared/SharedMemoryRow';
import type { SharedMemorySpace } from '@/types/sharedAiMemory';

export function SharedMemoryList({ space, headerAction }: { space: SharedMemorySpace; headerAction?: ReactNode }) {
  const ref = useMemo(() => refOf(space), [space]);
  const [query, setQuery] = useState('');
  const q = useDebounceValue(query.trim(), 300);
  const list = useSharedAiMemories(ref, q);
  // isError 는 다음 묶음·재조회 실패에도 참이라 받은 목록을 덮는다 — 데이터 없이 실패했거나 볼 수 없게 됐을 때(403·404)만 목록 대신 오류 글(WP-3408).
  const unavailable = showsUnavailable(list);
  // 다음 묶음의 마지막 실패 — 그 뒤 다시 읽는 동안에도 같은 오류가 남아 isRefetchError 가 참이 되므로, 기억해 두고 위쪽 안내에서 뺀다(WP-3408).
  // 도는 중을 빼면(!isFetching) 안내의 다시 시도 단추가 누르는 동안 사라진다. 다시 읽기가 연결 끊김으로 멈추면 목록 끝 안내도 없으니 위에서 알린다.
  const [nextPageError, setNextPageError] = useState<Error | null>(null);
  if (list.isFetchNextPageError && !list.isFetching && nextPageError !== list.error) setNextPageError(list.error);
  const stale = !unavailable && list.isRefetchError && (list.error !== nextPageError || list.isPaused);
  const create = useCreateSharedAiMemory(ref);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const items = useMemo(() => (list.data?.pages ?? []).flatMap((p) => p.items), [list.data]);
  const count = list.data?.pages[0]?.count ?? space.count;
  const limit = list.data?.pages[0]?.limit ?? space.limit;
  // 가득 차면 추가 버튼만 막히면 이유를 알 수 없다 — 이유 한 줄을 보이고 버튼에 연결한다(개인 메모리의 「가득 찼어요」 경고와 같은 warning-text).
  const full = count >= limit;
  const add = () =>
    create.mutate(draft.trim(), {
      onSuccess: () => {
        setDraft('');
        setAdding(false);
      },
    });

  return (
    <div className="min-w-0 space-y-3" data-testid="shared-space-body">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          {/* 좁은 탭(@container 640px 미만)은 위 선택 상자가 이름을 보여 주므로 개수·기록만 */}
          <h3 data-testid="shared-space-title" className="hidden min-w-0 truncate text-sm font-semibold @min-[640px]:block">
            {spaceLabel(space)}
          </h3>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <span data-testid="shared-space-count" className="text-xs tabular-nums text-muted-foreground">
              {count} / {limit}
            </span>
            {headerAction}
          </div>
        </div>
        <p data-testid="shared-space-hint" className="break-keep text-xs text-muted-foreground">
          {spaceHint(space)}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="공용 메모리 검색"
          className="min-w-40 max-w-none flex-1 pointer-coarse:[&_input]:h-11"
          inputTestId="shared-memory-search"
        />
        {space.canAdd && (
          <Button
            variant="outline"
            size="sm"
            data-testid="shared-memory-add"
            className="pointer-coarse:min-h-11"
            disabled={adding || full}
            aria-describedby={full ? 'shared-memory-full-hint' : undefined}
            onClick={() => setAdding(true)}
          >
            ＋ 직접 추가
          </Button>
        )}
      </div>

      {space.canAdd && full && (
        <p id="shared-memory-full-hint" data-testid="shared-memory-full-hint" className="break-keep text-xs text-warning-text">
          가득 찼습니다 — 지우거나 합친 뒤 추가할 수 있습니다. (AI도 새로 저장하지 못합니다)
        </p>
      )}

      {adding && (
        <div data-testid="shared-memory-add-form" className="space-y-2 rounded-md border p-3">
          <AiMemoryContentEditor
            value={draft}
            onChange={setDraft}
            onCancel={() => {
              setDraft('');
              setAdding(false);
            }}
            onSubmit={add}
            submitLabel="추가"
            pending={create.isPending}
            rows={2}
            placeholder="예: 이슈 본문은 배경·할 일·완료 조건 순서로 쓴다"
            ariaLabel="추가할 공용 메모리"
            testIdPrefix="shared-memory-add"
          />
        </div>
      )}

      {q && list.data && !unavailable && (
        <p data-testid="shared-memory-matched" className="text-xs text-muted-foreground">
          {items.length > 0 ? `${items.length}개 일치` : `'${q}'${andParticle(q.trim())} 일치하는 공용 메모리가 없습니다.`}
        </p>
      )}

      {/* 다시 읽기만 실패하면 목록은 두고 알린다 — 방금 추가한 것이 안 보여 또 추가하지 않게. 다음 묶음 실패는 목록 끝 푸터가 알린다. */}
      {stale && (
        <LoadErrorState
          variant="banner"
          title="최신 목록을 불러오지 못했습니다"
          queries={[list]}
          className="rounded-md border"
          retryClassName="pointer-coarse:h-11"
          testId="shared-memory-stale"
        />
      )}

      {unavailable ? (
        <p className="text-sm text-destructive">공용 메모리를 불러오지 못했습니다.</p>
      ) : list.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : items.length === 0 ? (
        !q &&
        !adding && (
          // WP-3516: 추가 버튼과 같은 canAdd 로만 권한다. 조직 지침은 관리자라도 AI 비서로 저장할 수 없어(서버가 거절) 직접 추가만 권한다.
          <p data-testid="shared-memory-empty" className="break-keep text-sm text-muted-foreground">
            아직 이 공간에 공용 메모리가 없습니다.
            {space.canAdd && (space.type === 'ORG' ? ' 직접 추가해 보세요.' : ' AI 비서에게 「이건 팀 규칙으로 기억해」라고 말하거나 직접 추가해 보세요.')}
          </p>
        )
      ) : (
        <ul data-testid="shared-memory-list" className="divide-y rounded-md border">
          {items.map((m) => (
            <SharedMemoryRow key={m.id} item={m} space={ref} />
          ))}
        </ul>
      )}
      {/* 터치 기기에서는 푸터의 다시 시도 단추를 44px 이상으로. 다시 읽기가 실패해 있으면 자동 로드를 멈춘다 — 다음 묶음이 성공하면 첫 묶음은 낡은 채 안내만 사라진다. */}
      {/* 검색어마다 새 푸터 — 앞 목록에서 다음 묶음을 요청한 기억으로 이 목록의 멈춘 재조회를 알리지 않게(WP-3401). 공간은 부모의 key 가 가른다. */}
      {!unavailable && (
        <SettingsLoadMoreFooter
          key={q}
          query={list}
          enabled={!list.isRefetchError}
          className="pointer-coarse:[&_button]:min-h-11"
          data-testid="shared-memory-sentinel"
        />
      )}
    </div>
  );
}
