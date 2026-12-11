// 모바일 개인 작업 전체 화면 상세(WP-221) — 데스크톱의 400px 사이드 패널·중앙 모달은 좁은 화면에서 목록을 가리거나
// 768~1023px 에서 콘텐츠를 짓눌렀다. 팀 이슈 상세(WP-196)와 같은 구조: 상단 바(‹ · 프로젝트 이름) → 제목 → 속성 칩 → 메모 → 채팅,
// 맨 아래 in-flow 줄(채팅 입력 / 제목 편집 중엔 [취소·저장]). 높이 --vvh·위치 --vv-top 이라 키보드가 뜨면 입력줄이 바로 위에 붙는다.
// DialogContent 대신 원시 Content — index.css 의 [data-slot=dialog-content] 키보드 규칙(가운데 정렬·max-height)을 피한다(생성 시트와 동일).
// z-[46] — Sonner 토스트(z-47)·되돌리기 토스트가 레이어 아래로 숨지 않게 AI 풀스크린과 같은 층(PageHeader 45 위, 토스트 47 아래). 안에서 여는 시트·팝오버(z-50 포털)는 여전히 위.
// 메모는 읽기 전용(모바일 편집 경로는 없다 — R4. 데스크톱 넓은 모달은 WP-1374 부터 편집한다), 상단 바엔 닫기(‹)만 둔다.
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useState } from 'react';

import { AgentWorkCard } from '@/components/issue/agentWork/AgentWorkCard';
import { mobileBackButtonClass, mobileDetailBarClass, mobileDetailTitleClass } from '@/components/mobile/headerClass';
import { type EditBarControls, MobileEditBar } from '@/components/mobile/MobileEditBar';
import { RawSheetContent, RawSheetRoot } from '@/components/mobile/RawSheetContent';
import { ShareSheetButton } from '@/components/share/ShareSheetButton';
import { useProject } from '@/hooks/queries/useProjects';
import { useAuth } from '@/hooks/useAuth';

import { IssueChatButton } from '../components/chat/IssueChatButton';
import { IssueChatSection } from '../components/chat/IssueChatSection';
import { InlineEditableTitle } from '../components/InlineEditableTitle';
import { IssueMobilePropertyChips, type MobilePropField } from '../components/mobile/IssueMobilePropertyChips';
import { fetchLatestIssueValues } from '../hooks/fetchLatestIssueValues';
import { useVersionedPatch } from '../hooks/useVersionedPatch';
import { PersonalTaskDeleteAction } from './PersonalTaskDeleteAction';
import { usePersonalTask } from './usePersonalTask';
import { usePersonalTaskChatJump } from './usePersonalTaskChatJump';

// 개인 작업 칩 — 마감이 담당자보다 앞(개인은 담당이 대개 본인), 에픽 대신 라벨, 「＋ 속성」 없음(스펙 §4.2).
// 반복(WP-989)은 담당자 뒤 — 데스크톱 패널과 같은 순서(담당에 AI 비서를 넣고 반복을 켠다).
const PERSONAL_FIELDS: MobilePropField[] = ['status', 'priority', 'due', 'assignee', 'recurrence', 'label'];

/** ?task=N 이 있으면 열린다(열림의 단일 원천은 PersonalTaskPanel 의 useHistoryParam). 닫기 = onClose(시스템 뒤로가기와 같은 경로). */
export function PersonalTaskMobile({
  projectKey,
  number,
  onClose,
}: {
  projectKey: string;
  number: number | null;
  onClose: () => void;
}) {
  return (
    // modal={false} — modal 이면 body 가 pointer-events:none 이 되어 body 아래 Sonner 토스트(되돌리기 등)를 누를 수 없다. 전체 화면이라 스크롤 락·딤은 불필요.
    <RawSheetRoot modal={false} open={number != null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogPrimitive.Portal>
        {/* 작업이 바뀌면(같은 라우트에서 다른 task) 편집 상태·포털 대상을 새로 시작하도록 key 로 리마운트. */}
        {number != null && <PersonalTaskMobileContent key={number} projectKey={projectKey} number={number} onClose={onClose} />}
      </DialogPrimitive.Portal>
    </RawSheetRoot>
  );
}

function PersonalTaskMobileContent({ projectKey, number, onClose }: { projectKey: string; number: number; onClose: () => void }) {
  const task = usePersonalTask(projectKey, number);
  const { q, update, data, shareTarget } = task;
  // 끊긴 AI 작업 정리(WP-2690) — 작업자 본인 행 판정에 쓰는 조회자.
  const { user: me } = useAuth();
  const project = useProject(projectKey);
  // 제목 편집 중이면 하단 줄이 [취소·저장] 바로 바뀐다(모바일 제목은 blur 저장이 없다 — WP-196 R5).
  const [titleControls, setTitleControls] = useState<EditBarControls | null>(null);
  // WP-2113: 제목 저장에 편집을 시작한 순간의 version 을 싣는다(데스크톱 상세·패널과 같은 공용 훅) — 저장 시점 캐시로 싣거나
  // version 없이 싣면 남이 먼저 바꾼 제목을 모른 채 덮어쓰고, version 없는 글 변경을 막는 서버 규칙(409)에 걸린다.
  const queryClient = useQueryClient();
  const { patch, beginEdit, baseVersion } = useVersionedPatch<'title'>(update, data?.summary.version, () =>
    // 409 뒤 최신 상세를 다시 받아 제목 값과 version 을 돌려준다(WP-2095, 데스크톱 패널과 같은 조회).
    fetchLatestIssueValues(queryClient, projectKey, number),
  );
  // 채팅 입력줄 포털 대상(R11) — ref 콜백으로 받아 상태로 둔다(마운트 뒤 IssueChatSection 이 이 요소로 포털).
  const [chatFooterEl, setChatFooterEl] = useState<HTMLDivElement | null>(null);
  const title = data?.summary.title ?? '작업';
  // 채팅으로 이동(WP-1372) — 채팅 버튼·AI 진행 카드·`?chat=1` 딥링크가 채팅 칸으로 스크롤하고 입력칸에 포커스한다.
  // 입력줄은 하단 줄로 포털되지만(R11) 포커스 요청은 IssueChatSection 이 입력칸이 붙을 때 처리한다.
  const chat = usePersonalTaskChatJump({ projectKey, number, task });

  return (
    <RawSheetContent
      // Root(RawSheetRoot)가 modal={false} 라 aria-modal 도 달지 않는다(WP-1771) — modal 은 Root 가 context 로 내린다.
      data-testid="personal-task-mobile"
      aria-describedby={undefined}
      onOpenAutoFocus={(e) => e.preventDefault()}
      // non-modal 이라 레이어 밖(토스트 등) 탭이 outside-interaction 으로 레이어를 닫지 않게.
      onInteractOutside={(e) => e.preventDefault()}
      // 제목 편집 중 Esc 는 편집 취소만(InlineEditableTitle 이 처리) — Radix 가 document 캡처 단계에서 Esc 를 먼저 받아 레이어까지 닫지 않게(R10).
      onEscapeKeyDown={(e) => {
        if (titleControls) e.preventDefault();
      }}
      className="fixed inset-x-0 top-[var(--vv-top,0px)] z-[46] flex h-[var(--vvh,100dvh)] flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] outline-none [:root[data-keyboard-open]_&]:pb-0"
    >
      <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
      <header className={mobileDetailBarClass}>
        <button
          type="button"
          aria-label="뒤로"
          data-testid="personal-task-panel-close"
          onClick={onClose}
          className={mobileBackButtonClass}
        >
          <ChevronLeft className="h-6 w-6" aria-hidden />
        </button>
        <span className={mobileDetailTitleClass}>{project.data?.name ?? ''}</span>
        {/* WP-2637 ⬆︎ 공유 — 채팅 앞. 링크 복사·키 복사·보내기는 이 시트에 모은다. 시트는 기본 z-50 이라 이 화면(z-[46]) 위에 뜬다(aboveAiSheet 불필요). */}
        {shareTarget && <ShareSheetButton target={shareTarget} />}
        {/* 채팅 버튼(WP-1372) — 팀 이슈 모바일 헤더와 같은 44px 아이콘(읽지 않으면 빨간 점). 아래 채팅 칸으로 이동한다. */}
        {data && (
          <IssueChatButton {...chat.buttonProps} variant="icon" />
        )}
        {/* 삭제(WP-2036) — 채팅 버튼 뒤 44px 휴지통 아이콘. viewerCanDelete 가 참일 때만 보이고, 성공하면 onClose 로 상세를 닫는다. */}
        {data && (
          <PersonalTaskDeleteAction
            projectKey={projectKey}
            number={number}
            title={data.summary.title}
            childCount={data.summary.childCount}
            canDelete={data.viewerCanDelete}
            variant="mobile"
            onDeleted={onClose}
          />
        )}
      </header>

      <div {...chat.scrollProps} className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-4 p-4">
          {/* 제목 — 모바일은 blur 저장 없이 하단 바·Enter 로 저장(commitOnBlur=false). aria-label 로 편집 버튼 이름이 제목에 섞이지 않게(#791). */}
          <h1 className="text-2xl leading-8 font-semibold tracking-tight" aria-label={title} data-testid="personal-task-panel-title">
            <InlineEditableTitle
              title={title}
              disabled={!data || update.isPending}
              onSave={(t) => patch({ title: t, version: baseVersion('title') })}
              // 편집 진입(onEditStart)에 기준 version 고정 — onEditingChange 에 넣으면 인라인 콜백이 편집 바 훅의 effect dep 가 되어
              // setState→재렌더가 무한히 돌고, 데스크톱 상세(IssueDetailPage)도 같은 onEditStart 경로를 쓴다.
              onEditStart={() => beginEdit('title', data?.summary.title ?? '')}
              commitOnBlur={false}
              onEditingChange={setTitleControls}
            />
          </h1>

          {q.isLoading && <p className="text-sm text-muted-foreground">로딩 중…</p>}
          {q.error && (
            <div data-testid="personal-task-panel-notfound" className="text-sm text-destructive">
              작업을 찾을 수 없습니다.
              <button type="button" onClick={onClose} className="ml-2 min-h-11 min-w-11 underline">
                닫기
              </button>
            </div>
          )}

          {data && (
            <>
              <IssueMobilePropertyChips
                projectKey={projectKey}
                issue={data.summary}
                // 개인 작업은 소유자만 보므로 편집 가능(데스크톱 패널도 update.isPending 만으로 막는다).
                canEditWorkflow
                updatePending={update.isPending}
                // WP-2113: 칩(상태·마감 등)도 patch 경로로 — update.mutate 는 편집 기준 version 을 올리지 않아
                // 이어서 제목을 저장하면 자기 충돌 409("다른 사용자가 먼저…")가 났다.
                onPatch={(c) => void patch(c)}
                fields={PERSONAL_FIELDS}
              />
              {/* AI 진행(WP-1372) — 팀 이슈와 같은 카드(모바일 세로 배치). 「답변 필요」 배지는 채팅 칸으로 이동한다. */}
              <AgentWorkCard
                list={data.summary.agentWork}
                onOpenChat={chat.onOpenChat}
                stacked
                projectKey={projectKey}
                issueNumber={number}
                canCancel={data.viewerCanCancelAgentWork}
                meId={me?.id}
              />
              <section aria-label="메모" className="space-y-1">
                <h2 className="text-xs font-medium text-muted-foreground">메모</h2>
                <p className="whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{data.body || '본문 없음'}</p>
              </section>
              {/* AI 위임 대화 = 기존 이슈 chat 재사용. 입력줄은 아래 하단 줄로 포털된다. */}
              <div {...chat.sectionProps}>
                <IssueChatSection {...chat.chatProps} footerContainer={chatFooterEl} plain />
              </div>
            </>
          )}
        </div>
      </div>

      {/* 하단 in-flow 줄 — 레이어가 --vvh 로 줄어 키보드 바로 위에 붙는다(키보드 원칙 ②). */}
      <div className="shrink-0 bg-background" data-testid="personal-task-bottom-bar">
        {titleControls && (
          <div className="border-t px-4 py-2">
            <MobileEditBar controls={titleControls} />
          </div>
        )}
        {/* 편집 바가 뜬 동안에도 채팅 입력줄은 언마운트하지 않고 숨긴다 — 쓰던 메시지 초안 보존(팀 상세와 동일). ChatComposer 가 border-t 를 가진다. */}
        <div ref={setChatFooterEl} hidden={titleControls != null} />
      </div>
    </RawSheetContent>
  );
}
