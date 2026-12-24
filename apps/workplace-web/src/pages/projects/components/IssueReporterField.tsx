// 이슈 보고자(만든 사람) 필드 — 「보고자」 레이블 + 아바타·이름 · 「N월 N일 생성」 (WP-272).
// 데스크톱 속성 레일(상태·담당 그룹 담당자 아래, 세로 배치)과 모바일 ＋ 속성 시트(유형 아래, 가로 배치)가 공유한다.
// 바꿀 수 있는 사람(프로젝트 OWNER·ADMIN·지금 보고자, WP-944)에게는 담당자 필드처럼 값이 편집 트리거가 되고, 고르면 바로 바꾼다.
// 그 밖에는 읽기 전용 텍스트다.
import { Workflow } from 'lucide-react';
import { useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { useLastPresent } from '@/hooks/useLastPresent';
import { labelWithValue } from '@/lib/labelWithValue';
import { cn, usernameHandle } from '@/lib/utils';

import { INLINE_FIELD_CLASS, INLINE_FIELD_RAIL_CLASS } from '../../../components/issue/inlineField';
import { PersonCardTrigger } from '../../../components/users/personCard/PersonCardTrigger';
import { UserAvatar } from '../../../components/users/UserAvatar';
import { useChangeIssueReporter } from '../../../hooks/queries/useChangeIssueReporter';
import { useReporterCandidates } from '../../../hooks/queries/useReporterCandidates';
import { formatDateMonthDay, formatDateTimeMinute } from '../../../lib/formatters';
import type { ReporterOption } from '../../../lib/reporterCandidates';
import { type IssueReporter, type IssueScheduleSource, isSystemReporter } from '../../../types/issue';

const LABEL_CLASS = 'text-xs font-medium text-muted-foreground';

/** 보고자를 바꿀 수 있을 때 넘기는 값 — 없으면 읽기 전용. */
export interface ReporterEdit {
  projectKey: string;
  issueNumber: number;
  /** 로그인한 사람 — 지금 보고자가 스스로 넘길 때만 확인창을 띄운다. */
  currentUserId: number | undefined;
  /** 오픈(공개) 프로젝트면 프로젝트 구성원이 아니어도 워크스페이스 전체에서 후보를 찾는다(WP-967). */
  isOpenProject: boolean;
}

/** 시스템 보고자의 화면 이름 — 일정 출처가 있으면 「시스템 · <워크플로우 이름>」(WP-2185). */
function systemReporterText(name: string, source: IssueScheduleSource | null | undefined): string {
  return source?.workflowName ? `${name} · ${source.workflowName}` : name;
}

export function IssueReporterField({
  reporter,
  scheduleSource,
  createdAt,
  layout,
  edit,
}: {
  /**
   * 상세 응답 reporter — null 이면 사용자 행을 찾지 못한 것(「알 수 없음」).
   * undefined 는 필드가 없는 구버전 서버 응답(롤링 배포 중)이라 「알 수 없음」으로 오해하지 않게 필드째 숨긴다.
   */
  reporter: IssueReporter | null | undefined;
  /** 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 시스템 보고자 옆에 워크플로우 이름을 붙인다. */
  scheduleSource?: IssueScheduleSource | null;
  /** summary.createdAt — 이슈 생성 시각(UTC ISO). */
  createdAt: string;
  /** rail = 레이블 위·값 아래(담당자 필드와 같은 px-3 들여쓰기), sheet = 레이블 왼쪽·값 오른쪽 한 줄. */
  layout: 'rail' | 'sheet';
  /** 보고자를 바꿀 수 있으면(viewerCanChangeReporter) 넘긴다(WP-944). */
  edit?: ReporterEdit;
}) {
  if (reporter === undefined) return null;
  const createdDay = formatDateMonthDay(createdAt);
  const value = (
    // max-w-full — 레일(블록 부모)에서 긴 이름이 폭을 넘지 않고 말줄임되게 한다(WP-805). min-w-0 은 시트의 flex 행용.
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 text-sm" data-testid="issue-reporter">
      {isSystemReporter(reporter) ? (
        // 시스템(워크플로우 일정)이 만든 이슈 — 사람이 아니므로 아바타·사람 카드 없이 「시스템 · 워크플로우 이름」만 보인다(WP-2185).
        <span className="inline-flex min-w-0 items-center gap-1" data-testid="issue-reporter-system">
          <Workflow className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{systemReporterText(reporter.name, scheduleSource)}</span>
        </span>
      ) : reporter ? (
        <>
          {/* AGENT 는 담당자 칩과 같은 아바타 표식(ring + Bot 마커)으로 사람과 구분한다.
              아바타·이름을 누르면 사람 카드(WP-1767) — 고르기(편집) 단추와 따로 둔다(단추 안에 단추를 둘 수 없다). */}
          <PersonCardTrigger
            person={reporter}
            // 아바타는 장식 — 단추 이름이 이름을 한 번만 읽고, AI 면 「(에이전트)」를 붙인다.
            label={reporter.kind === 'AGENT' ? `${reporter.name} (에이전트)` : undefined}
            className="pointer-events-auto inline-flex min-w-0 items-center gap-1"
          >
            <UserAvatar user={reporter} size="xs" agent={reporter.kind === 'AGENT'} decorative />
            <span className="truncate hover:underline">{reporter.name}</span>
          </PersonCardTrigger>
        </>
      ) : (
        <span className="text-muted-foreground">알 수 없음</span>
      )}
      {createdDay && (
        // 월·일만 보여주고, 정확한 생성 시각은 hover 툴팁으로 제공한다.
        <span
          className="shrink-0 text-xs text-muted-foreground"
          title={formatDateTimeMinute(createdAt)}
          data-testid="issue-reporter-created"
        >
          · {createdDay} 생성
        </span>
      )}
    </span>
  );
  const shownName = isSystemReporter(reporter) ? systemReporterText(reporter.name, scheduleSource) : reporter?.name;
  const field = edit ? (
    <ReporterPicker reporter={reporter} shownName={shownName} edit={edit} layout={layout}>
      {value}
    </ReporterPicker>
  ) : (
    value
  );
  if (layout === 'sheet') {
    return (
      <div className="flex items-center justify-between gap-2" data-testid="issue-more-props-reporter">
        <span className={LABEL_CLASS}>보고자</span>
        {field}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <span className={LABEL_CLASS}>보고자</span>
      {edit ? field : <div className="px-3 py-2">{value}</div>}
    </div>
  );
}

/**
 * 보고자 고르기 팝오버 — 담당자 픽커(AssigneePickerPopover)와 같은 트리거 모양(평소 테두리 없음, 호버 시 테두리)·검색·목록이되 한 명만 고른다.
 * 고르면 닫고 바로 바꾼다. 지금 보고자가 스스로 넘기면 권한이 함께 넘어가므로 확인창을 먼저 띄운다.
 * 고르기 단추는 필드 전체를 덮는 겹 단추다(WP-1767) — 값(아바타·이름)은 그 위에 얹되 포인터를 통과시키고, 이름(사람 카드 단추)만 포인터를 받는다.
 * 그래서 이름을 누르면 카드, 빈 자리·생성일을 누르면 지금처럼 고르기가 열린다.
 */
function ReporterPicker({
  reporter,
  shownName,
  edit,
  layout,
  children,
}: {
  reporter: IssueReporter | null;
  /** 고르기 단추 이름에 넣을 지금 보고자 표시 — 시스템이면 「시스템 · 워크플로우 이름」(WP-2185) */
  shownName: string | undefined;
  edit: ReporterEdit;
  layout: 'rail' | 'sheet';
  children: React.ReactNode;
}) {
  const change = useChangeIssueReporter(edit.projectKey, edit.issueNumber);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [handOver, setHandOver] = useState<ReporterOption | null>(null);
  // 확인 창 글에만 쓴다 — 닫히는 애니메이션 동안 받는 사람 이름이 비지 않게(WP-3487).
  const shownHandOver = useLastPresent(handOver);

  // 오픈 프로젝트: 구성원이 아니어도 볼 수 있는 사람 전부가 후보라 워크스페이스 디렉터리를 검색한다(WP-967).
  // 그 밖(비공개·개인): 지금처럼 프로젝트 구성원만 — 두 소스·필터링 방식은 훅 하나가 가린다.
  const { data: filtered, status } = useReporterCandidates(
    edit.projectKey,
    edit.isOpenProject,
    search,
    reporter?.id ?? undefined,
    open,
  );

  function pick(m: ReporterOption) {
    setOpen(false);
    // 본인이 넘기면 확인 — 넘긴 뒤에는 보고자 권한(내용 수정·삭제·보고자 바꾸기)이 새 보고자에게 간다.
    if (reporter && reporter.id !== null && reporter.id === edit.currentUserId) {
      setHandOver(m);
      return;
    }
    change.mutate(m.userId);
  }

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setSearch('');
          setOpen(next);
        }}
      >
        <div
          className={cn(
            // 레일은 담당자 필드와 같은 풀폭 px-3 필드, 시트는 오른쪽 값 자리만 차지한다.
            'relative items-center border border-transparent text-left text-sm',
            layout === 'rail' ? INLINE_FIELD_RAIL_CLASS : 'inline-flex min-w-0 max-w-[70%] px-2 py-1',
          )}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={labelWithValue('보고자 편집', shownName ?? '알 수 없음')}
              data-testid="reporter-picker-trigger"
              disabled={change.isPending}
              className={cn('absolute inset-0', INLINE_FIELD_CLASS)}
            />
          </PopoverTrigger>
          {/* 값은 겹 단추 위 — 포인터는 통과시키고 사람 카드 단추만 받는다(pointer-events-auto).
              바꾸는 중(고르기 단추가 막힘)에는 값을 예전처럼 흐린다 — 겹 단추의 disabled:opacity-50 이 위에 얹은 값까지는 닿지 않는다. */}
          <div
            className={cn('pointer-events-none relative flex min-w-0 max-w-full', change.isPending && 'opacity-50')}
            data-testid="reporter-picker-value"
          >
            {children}
          </div>
        </div>
        {/* WP-2058: role=dialog 이름 — 스크린리더가 어느 칸의 팝오버인지 읽게 한다 */}
        <PopoverContent className="w-72 p-2" data-testid="reporter-picker" aria-label="보고자 선택">
          <Input
            placeholder="멤버 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="mb-2"
            aria-label="멤버 검색"
          />
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {/* 로딩·실패 동안은 목록을 숨긴다 — 「결과 없음」으로 오해하거나 옛 검색어 결과를 고르지 않게(WP-967). */}
            {status === 'loading' ? (
              <p className="py-2 text-center text-xs text-muted-foreground">검색 중…</p>
            ) : status === 'error' ? (
              <p className="py-2 text-center text-xs text-muted-foreground">검색에 실패했습니다</p>
            ) : filtered.length === 0 ? (
              <p className="py-2 text-center text-xs text-muted-foreground">결과 없음</p>
            ) : (
              filtered.map((m) => (
                <button
                  key={m.userId}
                  type="button"
                  // 이름·아이디 한 줄 말줄임 — 담당자 픽커와 같은 규칙(WP-461).
                  className="flex w-full min-w-0 items-center gap-2 rounded p-1 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  data-testid={`reporter-option-${m.userId}`}
                  title={`${m.name} ${usernameHandle(m.username)}`}
                  onClick={() => pick(m)}
                >
                  <UserAvatar user={{ id: m.userId, username: m.username, name: m.name }} size="xs" />
                  <span className="min-w-0 truncate text-sm">{m.name}</span>
                  <span className="min-w-0 flex-1 basis-0 truncate text-xs text-muted-foreground">{usernameHandle(m.username)}</span>
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
      <AlertDialog open={handOver !== null} onOpenChange={(o) => !o && setHandOver(null)}>
        <AlertDialogContent data-testid="reporter-handover-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>보고자를 {shownHandOver?.name}님에게 넘길까요?</AlertDialogTitle>
            <AlertDialogDescription>
              넘기면 보고자로서 가진 권한(이 이슈의 내용 수정·삭제·보고자 바꾸기)도 {shownHandOver?.name}님에게 갑니다. 프로젝트
              소유자·관리자가 아니면 다시 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              data-testid="reporter-handover-confirm-ok"
              onClick={() => {
                if (handOver) change.mutate(handOver.userId);
                setHandOver(null);
              }}
            >
              넘기기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
