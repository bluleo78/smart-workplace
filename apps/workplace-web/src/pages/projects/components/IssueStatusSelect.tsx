// 이슈 상태 인라인 변경 select. shadcn/Radix Select 사용.
// 선택지는 프로젝트 상태 목록(이름, WP-808)이고 값은 statusId 다 — 아이콘·종료 판정은 상태의 범주로 한다.
// 미완료 선행(blockedBy) 이슈가 있는 상태에서 완료 범주로 전환하면 AlertDialog 로 한 번 확인한다(#827).
// 의존성은 일정(scheduling) 관계라 서버는 전환을 막지 않는다 — soft 경고 정책(#669 와 동일 원칙).

import { type KeyboardEvent, type RefObject, useRef, useState } from 'react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select';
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
import { useRestoreFocusAfterPick } from '@/hooks/useRestoreFocusOnExit';

import { IssueStatusIcon } from '../../../components/issues/IssueStatusIcon';
import { HIDDEN_ISSUE_LABEL } from '../../../lib/issueRelations';
import { findStatus, needsDoneConfirm } from '../../../lib/projectStatuses';
import type { IssueLinkSummary } from '../../../types/issue';
import type { ProjectStatus } from '../../../types/projectStatus';
import { incompleteBlockers } from './incompleteBlockers';

/**
 * 누르고 있는 단추 키(Enter·Space)의 자동 반복 입력은 버린다(WP-3610) — 초점이 새 단추로 옮겨 간 뒤의 반복이 그 단추를 누른다
 * (Enter 는 바로, Space 는 뗄 때).
 */
function ignoreRepeatedPress(e: KeyboardEvent) {
  if ((e.key === 'Enter' || e.key === ' ') && e.repeat) e.preventDefault();
}

// 완료 전환 확인 다이얼로그(#827) — 데스크톱 Select 와 모바일 상태 칩(WP-196)이 같은 확인을 쓴다.
// 취소하면 상태 유지, 확인하면 호출부가 그대로 PATCH 한다.
export function StatusDoneBlockedDialog({
  open,
  blockers,
  projectKey,
  onCancel,
  onConfirm,
  returnFocusRef,
}: {
  open: boolean;
  blockers: IssueLinkSummary[];
  // 선행 이슈 키(KEY-번호) 표시용 프로젝트 키 — 없으면 #번호 로 표시.
  projectKey?: string;
  onCancel: () => void;
  onConfirm: () => void;
  // 창이 닫히면 초점을 돌려줄 요소. Select 옵션에서 연 창은 연 요소가 이미 사라져 공용 복원이 body 에 남긴다(WP-3610).
  // 주지 않으면 공용 복원(useDialogFocusRestore)을 그대로 쓴다.
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  // 보이는 선행은 자기 프로젝트 키로(다른 프로젝트 이슈일 수 있다), 키를 모르면 #번호. hidden 은 건수로만 묶어 한 줄에 보인다(WP-2509).
  const issueKey = (l: IssueLinkSummary) => {
    const key = l.projectKey ?? projectKey;
    return key ? `${key}-${l.number}` : `#${l.number}`;
  };
  const visible = blockers.filter((l) => !l.hidden);
  const hiddenCount = blockers.length - visible.length;
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <AlertDialogContent
        data-testid="status-done-blocked-dialog"
        // 창을 연 키를 누르고 있어도 초점을 받은 「취소」가 눌리지 않게 한다.
        onKeyDown={ignoreRepeatedPress}
        // preventDefault 하면 공용 복원은 건너뛴다. 확인한 경우 저장 중이라 대상이 잠겨 있으면 잠금이 풀릴 때
        // useRestoreFocusAfterPick 이 돌린다(취소는 저장이 없어 여기서 바로 돌아간다).
        onCloseAutoFocus={
          returnFocusRef
            ? (e) => {
                e.preventDefault();
                returnFocusRef.current?.focus();
              }
            : undefined
        }
      >
        <AlertDialogHeader>
          <AlertDialogTitle>선행 이슈가 아직 완료되지 않았습니다</AlertDialogTitle>
          <AlertDialogDescription>
            선행 이슈 {blockers.length}건이 아직 완료되지 않았습니다. 그래도 완료로 변경할까요?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul
          className="max-h-40 space-y-1 overflow-y-auto text-sm"
          data-testid="status-done-blocked-list"
        >
          {visible.map((l) => (
            <li key={`${l.projectKey ?? projectKey}-${l.number}`} className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{issueKey(l)}</span>
              <span className="truncate">{l.title}</span>
            </li>
          ))}
          {hiddenCount > 0 && (
            <li className="text-muted-foreground" data-testid="status-done-blocked-hidden">
              {HIDDEN_ISSUE_LABEL} {hiddenCount}건
            </li>
          )}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="status-done-blocked-cancel">취소</AlertDialogCancel>
          <AlertDialogAction data-testid="status-done-blocked-confirm" onClick={onConfirm}>
            완료로 변경
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// 상태 변경 시 onChange 콜백으로 상위에 위임 — 인라인 patch 호출에 사용(호출부가 statusId·이름·범주를 함께 쓴다).
// blockedBy 를 넘기면 완료 범주 전환 직전 미완료 선행 이슈 확인 다이얼로그를 끼워 넣는다(취소 시 전환 중단).
export function IssueStatusSelect({
  value,
  statuses,
  currentName,
  onChange,
  disabled,
  blockedBy = [],
  projectKey,
}: {
  /** 현재 statusId. */
  value: number;
  /** 프로젝트 상태 목록(서버 표시 순서) — 그대로 옵션으로 쓴다. */
  statuses: readonly ProjectStatus[];
  /** 현재 상태 이름(응답 statusName) — 상태 목록 로딩 중이거나 목록에 없는 statusId 면 트리거에 대신 보인다. */
  currentName?: string;
  onChange: (s: ProjectStatus) => void;
  disabled?: boolean;
  blockedBy?: IssueLinkSummary[];
  // 다이얼로그에 선행 이슈 키(KEY-번호)를 표시하기 위한 프로젝트 키 — 없으면 #번호 로 표시.
  projectKey?: string;
}) {
  // 확인 대기 중인 목표 상태 — null 이면 다이얼로그 닫힘.
  const [pending, setPending] = useState<ProjectStatus | null>(null);
  const blockers = incompleteBlockers(blockedBy);
  const current = findStatus(statuses, value);
  // 트리거 툴팁 — 긴 이름은 말줄임되므로 전체 이름을 title 로 남긴다.
  const triggerName = current?.name ?? currentName;
  // 값을 고르면 저장 중 잠금(disabled)으로 트리거가 포커스를 잃어 body 로 빠졌다 — 풀리면 트리거로 돌린다(WP-813).
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const markPicked = useRestoreFocusAfterPick(disabled ?? false, triggerRef);

  /** 고른 상태를 저장으로 넘긴다 — 확인 창을 취소하면 「골랐음」 표시가 남지 않게, 실제로 넘길 때만 표시한다(WP-3551). */
  const commit = (next: ProjectStatus) => {
    markPicked();
    onChange(next);
  };

  const handleChange = (id: string) => {
    const next = findStatus(statuses, id);
    if (!next || next.id === value) return;
    // 완료 범주로 처음 들어가고 미완료 선행이 있으면 → 즉시 PATCH 하지 않고 확인 다이얼로그(needsDoneConfirm).
    if (needsDoneConfirm(next, current?.category, blockers.length)) {
      setPending(next);
      return;
    }
    commit(next);
  };

  return (
    <>
      <Select value={String(value)} onValueChange={handleChange} disabled={disabled}>
        <SelectTrigger
          ref={triggerRef}
          className="w-full"
          aria-label="상태"
          title={triggerName}
          data-testid="issue-status-select"
          // 「취소」를 누르거나 상태를 고른 키를 떼지 않아도, 초점을 돌려받은 이 칸이 목록을 다시 열지 않게 한다.
          onKeyDown={ignoreRepeatedPress}
        >
          {/* 목록에서 현재 상태를 찾으면 Radix 가 그 항목을 그리고, 못 찾으면(로딩 중 등) 응답의 이름을 그대로 보인다.
              이름은 min-w-0 truncate span 으로 감싼다 — 공용 Select 값 칸은 직접 자식에 .truncate 가 있으면 flex(정렬·간격은 gap-2)로 두어
              이 span 이 아이콘을 뺀 남은 폭에서 자기 …로 잘린다(WP-2579). 이름만 있을 때는 flex 라도 span 하나라 뒤에 여백이 생기지 않는다. */}
          <SelectValue>{current ? undefined : currentName && <span className="min-w-0 truncate">{currentName}</span>}</SelectValue>
        </SelectTrigger>
        {/* popper + collisionPadding — 내용 폭만큼 커지는 item-aligned 는 화면 경계를 무시해 30자 이름이면 오른쪽으로 넘쳤다.
            popper 는 Radix 가 화면 안(여백 8px)으로 밀어 넣는다. 트리거 오른쪽 끝에 맞춰 연다. */}
        <SelectContent
          position="popper"
          align="end"
          collisionPadding={8}
          // 「완료」를 Enter 로 고르면 같은 keydown 안에서 확인창이 열려 「취소」가 초점을 받고, 그 키의 기본 동작이 곧바로
          // 「취소」를 눌러 창이 닫혔다 — 기본 동작만 막는다. 항목 선택은 항목 쪽 핸들러가 먼저 처리한 뒤라 그대로다(WP-3610).
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        >
          {statuses.map((s) => (
            <SelectItem key={s.id} value={String(s.id)} data-testid={`issue-status-option-${s.id}`}>
              <IssueStatusIcon status={s.category} color={s.color} decorative className="size-4" />
              <span className="min-w-0 truncate">{s.name}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* 미완료 선행 이슈 확인 — 취소하면 상태 유지, 확인하면 그대로 PATCH (#827) */}
      <StatusDoneBlockedDialog
        open={pending !== null}
        blockers={blockers}
        projectKey={projectKey}
        returnFocusRef={triggerRef}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) commit(pending);
          setPending(null);
        }}
      />
    </>
  );
}
