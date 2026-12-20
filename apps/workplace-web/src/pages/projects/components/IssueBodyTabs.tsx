// 활동 섹션 — 코멘트(기록)와 이력(변경 이력)을 탭으로 묶는다.
// 무엇을: "활동" 섹션 레이블 + shadcn Tabs [코멘트|이력|개발] 전환, 기본 코멘트. 장식 이모지 미사용(디자인 시스템 §7.3).
// 왜: 활동 로그를 사이드바에서 본문 탭으로 이동(업계 표준), 속성 접근 방해 제거(#343).
// WP-2341: 「개발」 탭 — 프로젝트가 GitLab 과 연결돼 있을 때만 보이고, 이슈 키가 든 MR·브랜치·커밋을 건수와 함께 보인다.
// WP-1016: 탭 오른쪽 「오래된 순 / 최신순」 — 두 탭에 같이 적용되고 앱 전체 설정으로 기억한다. 지금 순서가 늘 글자로 보이게 두 버튼을 다 드러낸다.

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ActivityOrder } from '@/lib/activityOrder';
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles';

import { useIssueDevelopment } from '../../../hooks/queries/useIssueDevelopment';
import { useDeferredMount } from '../../../hooks/useDeferredMount';
import type { IssueCommentResponse, IssueHistoryEntry, IssueScheduleSource } from '../../../types/issue';
import { useActivityOrder } from '../hooks/useActivityOrder';
import { IssueActivityTimeline } from './IssueActivityTimeline';
import { IssueCommentList } from './IssueCommentList';
import { developmentCount } from './issueDevelopmentLabels';
import { IssueDevelopmentTab } from './IssueDevelopmentTab';

const ORDER_OPTIONS: { value: ActivityOrder; label: string }[] = [
  { value: 'oldest', label: '오래된 순' },
  { value: 'newest', label: '최신순' },
];

/** 코멘트 목록이 올라오기 전 자리 — 코멘트 수만큼(최대 5줄) 높이를 잡아 목록이 올라올 때 화면이 덜 튄다. */
function IssueCommentListSkeleton({ count }: { count: number }) {
  return (
    <div role="status" aria-busy="true" aria-label="코멘트 불러오는 중" className="space-y-3">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-16 w-full motion-reduce:animate-none" />
      ))}
    </div>
  );
}

export function IssueBodyTabs({
  projectKey,
  issueNumber,
  issueId,
  comments,
  history,
  canReact,
  hideComposer = false,
  commentLocked,
  commentLockedMessage,
  scrollToCommentId,
  onScrolledToComment,
  linkedCommentId = null,
  onLinkedCommentHandled,
  onBodyPosted,
  scheduleSource,
  createdAt,
}: {
  projectKey: string;
  issueNumber: number;
  issueId: number;
  comments: IssueCommentResponse[];
  history: IssueHistoryEntry[];
  /** 코멘트 이모지 반응 추가·취소 가능 여부(viewerCanEditContent, WP-504). */
  canReact: boolean;
  /** 모바일(WP-196) — 코멘트 작성창은 화면 하단 줄에 있으므로 탭 안 작성창을 뺀다. */
  hideComposer?: boolean;
  /** 댓글 권한이 없을 때 작성창 대신 안내를 그린다(WP-1495). */
  commentLocked?: boolean;
  /** 댓글 잠김 안내 문구(WP-3066 보기 전용). */
  commentLockedMessage?: string;
  /** 모바일 하단 작성창으로 방금 쓴 코멘트 — 코멘트 목록이 그리로 스크롤한다(WP-1016). */
  scrollToCommentId?: number | null;
  onScrolledToComment?: () => void;
  /** 코멘트 링크(#comment-<id>)로 열어 온 코멘트 — 코멘트 탭을 보이고 목록이 그리로 스크롤한다(WP-1175). */
  linkedCommentId?: number | null;
  onLinkedCommentHandled?: () => void;
  /** 새 코멘트 본문 — 워크플로우 배너의 「답으로 보내기」용(WP-1989). */
  onBodyPosted?: (body: string) => void;
  /** 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 이력 탭에 만든 기록 한 줄을 더한다. */
  scheduleSource?: IssueScheduleSource | null;
  /** 이슈 생성 시각 — 위 만든 기록 줄의 시각. */
  createdAt?: string;
}) {
  const [order, setOrder] = useActivityOrder();
  // 코멘트 목록·작성칸(마크다운 렌더·에디터)은 첫 페인트 뒤 transition 으로 올린다 — 첫 진입 한 덩어리 render 를 쪼개 정지를 줄인다(WP-2803).
  // 코멘트가 없으면 그릴 게 작아 지연할 이유가 없으니 훅이 곧바로 true 를 돌려준다(재렌더 없음). 한 번 올라온 뒤에는 forceMount 로 그대로 유지한다.
  const showCommentList = useDeferredMount(comments.length > 0);
  // 이력 탭을 보던 중에 같은 이슈의 코멘트 링크를 열면 코멘트 탭으로 돌린다 — 숨은 탭에는 목록이 없어 스크롤할 곳이 없다.
  // linkedCommentId 는 목록이 처리하면 부모가 비우므로, 남아 있는 동안만 렌더 중에 탭을 맞춘다.
  const [tab, setTab] = useState('comments');
  if (linkedCommentId != null && tab !== 'comments') setTab('comments');
  // 개발 정보 — 조회 중·오류·미연결이면 data 가 없거나 connected 가 false 라 탭을 그리지 않는다(다른 탭엔 영향 없음).
  const { data: development } = useIssueDevelopment(projectKey, issueNumber);
  const devData = development?.connected ? development : null;
  const devCount = devData ? developmentCount(devData) : 0;
  // 개발 탭을 보던 중 연결이 끊기거나 응답이 사라지면 코멘트 탭으로 보인다 — 숨은 탭의 내용을 가리키지 않게 보이는 탭 값만 파생한다(상태는 그대로 두고, 다시 연결되면 개발 탭으로 돌아온다).
  const activeTab = tab === 'development' && !devData ? 'comments' : tab;
  return (
    // 활동 섹션 — 코멘트/이력 탭을 감싸는 레이블(본문·하위 태스크와 동일 heading-group 토큰).
    <section aria-label="활동" className="space-y-2">
      <h2 className="text-base leading-6 font-medium">활동</h2>
      <Tabs value={activeTab} onValueChange={setTab} className="w-full">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="comments">코멘트</TabsTrigger>
            <TabsTrigger value="activity">이력</TabsTrigger>
            {devData && <TabsTrigger value="development">개발{devCount > 0 ? ` ${devCount}` : ''}</TabsTrigger>}
          </TabsList>
          {/* 정렬 선택 — 타임라인 줌(일·주·월)과 같은 눌림 버튼 묶음. */}
          <div className="flex items-center gap-1" role="group" aria-label="활동 정렬" data-testid="activity-order">
            {ORDER_OPTIONS.map((o) => (
              <Button
                key={o.value}
                variant="outline"
                size="sm"
                aria-pressed={order === o.value}
                className={order === o.value ? TOGGLE_ON_CLASS : undefined}
                onClick={() => setOrder(o.value)}
                data-testid={`activity-order-${o.value}`}
              >
                {o.label}
              </Button>
            ))}
          </div>
        </div>
        {/* forceMount: Radix 가 비활성 탭을 unmount 하면 작성 중인 코멘트 초안이 날아감.
            data-[state=inactive]:hidden 으로 비활성 시 시각적으로만 숨기고 DOM 유지. */}
        <TabsContent value="comments" className="pt-4 data-[state=inactive]:hidden" forceMount>
          {showCommentList ? (
            <IssueCommentList
              projectKey={projectKey}
              issueNumber={issueNumber}
              issueId={issueId}
              comments={comments}
              canReact={canReact}
              hideComposer={hideComposer}
              commentLocked={commentLocked}
              commentLockedMessage={commentLockedMessage}
              order={order}
              scrollToCommentId={scrollToCommentId}
              onScrolledToComment={onScrolledToComment}
              linkedCommentId={linkedCommentId}
              onLinkedCommentHandled={onLinkedCommentHandled}
              onBodyPosted={onBodyPosted}
            />
          ) : (
            <IssueCommentListSkeleton count={Math.min(comments.length, 5)} />
          )}
        </TabsContent>
        <TabsContent value="activity" className="pt-4">
          <IssueActivityTimeline
            entries={history}
            projectKey={projectKey}
            order={order}
            issueId={issueId}
            scheduleSource={scheduleSource}
            createdAt={createdAt}
          />
        </TabsContent>
        {devData && (
          <TabsContent value="development" className="pt-4">
            <IssueDevelopmentTab data={devData} order={order} />
          </TabsContent>
        )}
      </Tabs>
    </section>
  );
}
