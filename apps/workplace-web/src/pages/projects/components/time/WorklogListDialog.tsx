// 작업 기록 전체 보기 창(WP-2306) — 이슈의 모든 기록을 최신순으로 보이고, 행마다 서버가 허락한 「고치기」「지우기」만 둔다.
// 권한은 기록의 canEdit(남긴 사람)·canDelete(남긴 사람·프로젝트 관리자) 서버 판정을 그대로 쓴다(클라이언트에서 다시 따지지 않는다).
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useDeleteWorklog } from '@/hooks/queries/useIssueWorklogs';
import { useLastPresent, useValueWhileOpen } from '@/hooks/useLastPresent';
import { formatDateOnlyMonthDay } from '@/lib/formatters';
import { formatMinutes } from '@/lib/timeTracking';
import type { IssueWorklog } from '@/types/issueWorklog';

interface WorklogListDialogProps {
  projectKey: string;
  number: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  worklogs: IssueWorklog[];
  /** 「고치기」 — 고치기 창은 「시간」 절이 연다(추가 창과 같은 컴포넌트). */
  onEdit: (worklog: IssueWorklog) => void;
}

export function WorklogListDialog({ projectKey, number, open, onOpenChange, worklogs, onEdit }: WorklogListDialogProps) {
  const remove = useDeleteWorklog(projectKey, number);
  // 지우기 확인 중인 기록 — null 이면 확인창이 닫혀 있다.
  const [deleting, setDeleting] = useState<IssueWorklog | null>(null);
  // 아래 둘은 확인창 그리기에만 쓴다 — 닫히는 동안 설명이 바뀌거나 「지우는 중」 단추가 다시 켜지지 않게(WP-3487).
  const shownDeleting = useLastPresent(deleting);
  const shownPending = useValueWhileOpen(remove.isPending, deleting !== null);

  function confirmDelete() {
    if (!deleting) return;
    // 결과 안내는 훅이 맡는다 — 여기서는 성공·실패와 무관하게 확인창만 닫는다.
    remove.mutate(deleting.id, { onSettled: () => setDeleting(null) });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent data-testid="worklog-list-dialog" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>작업 기록 전체</DialogTitle>
            <DialogDescription className="sr-only">이 이슈에 남긴 작업 기록을 최신순으로 봅니다</DialogDescription>
          </DialogHeader>
          {worklogs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">남긴 기록이 없습니다</p>
          ) : (
            <ul className="max-h-[60vh] divide-y overflow-y-auto">
              {worklogs.map((w) => (
                <li key={w.id} className="flex items-start gap-3 py-2" data-testid={`worklog-row-${w.id}`}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm">
                      <span className="font-medium">{w.author.name}</span>
                      <span className="text-muted-foreground"> · {formatDateOnlyMonthDay(w.workDate)} · </span>
                      <span className="tabular-nums">{formatMinutes(w.minutes)}</span>
                    </p>
                    {w.note && <p className="text-sm break-words whitespace-pre-wrap text-muted-foreground">{w.note}</p>}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {w.canEdit && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`${formatMinutes(w.minutes)} 기록 고치기`}
                        onClick={() => onEdit(w)}
                      >
                        고치기
                      </Button>
                    )}
                    {w.canDelete && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        aria-label={`${formatMinutes(w.minutes)} 기록 지우기`}
                        onClick={() => setDeleting(w)}
                      >
                        지우기
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
      <DeleteConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => {
          // 지우는 중에는 닫지 않는다 — 결과가 오면 스스로 닫는다.
          if (!o && !remove.isPending) setDeleting(null);
        }}
        entityName="작업 기록"
        itemName={shownDeleting ? formatMinutes(shownDeleting.minutes) : ''}
        title="작업 기록을 지울까요?"
        description={
          shownDeleting
            ? `${shownDeleting.author.name} 님의 ${formatDateOnlyMonthDay(shownDeleting.workDate)} ${formatMinutes(shownDeleting.minutes)} 기록을 지웁니다. 쓴 시간에서 빠지고 되돌릴 수 없습니다.`
            : undefined
        }
        actionLabel="지우기"
        pending={shownPending}
        onConfirm={confirmDelete}
        confirmTestId="worklog-delete-confirm"
      />
    </>
  );
}
