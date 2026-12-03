// 작업 기록 창(WP-2306) — 「+ 기록」(추가)과 전체 보기의 「고치기」가 같은 창을 쓴다.
// 날짜(오늘 기본)·쓴 시간·메모·남은 시간. 시간은 parseDuration 규칙으로 읽고, 읽을 수 없으면 칸 아래 오류와 함께 저장을 막는다.
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCreateWorklog, useUpdateWorklog } from '@/hooks/queries/useIssueWorklogs';
import { handleApiError } from '@/lib/api-error';
import { kstDateKey } from '@/lib/formatters';
import {
  formatMinutesShort,
  MAX_ESTIMATE_MINUTES,
  MAX_WORKLOG_MINUTES,
  MAX_WORKLOG_NOTE_LENGTH,
  parseDuration,
  parseRemainingDuration,
} from '@/lib/timeTracking';
import type { CreateWorklogRequest, IssueWorklog, UpdateWorklogRequest } from '@/types/issueWorklog';

/** 시간 칸 오류 문구 — 받는 꼴을 그대로 보여 준다. 예상 칸(IssueTimeSection)도 같은 문구를 쓴다. */
export const DURATION_FORMAT_ERROR = '시간을 1h 30m · 1.5h · 90m · 1:30 꼴로 넣어 주세요';
/** 예상·남은 칸 상한(9999시간)을 넘었을 때 — IssueTimeSection 의 예상 칸도 같은 문구를 쓴다. */
export const ESTIMATE_MAX_ERROR = '9999시간 이하로 넣어 주세요';
/** 한 기록 상한(7일)을 넘었을 때 — 서버도 400 으로 막는다. */
const DURATION_MAX_ERROR = '한 기록은 7일(168h)까지 넣을 수 있어요';
/** 메모 상한(2000자)을 넘었을 때 — 서버도 400 으로 막는다(리뷰 후속: 저장 때 토스트만 뜨던 것을 칸 아래로). */
const NOTE_MAX_ERROR = `메모는 ${MAX_WORKLOG_NOTE_LENGTH}자까지 쓸 수 있어요`;

interface WorklogDialogProps {
  projectKey: string;
  number: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 있으면 그 기록 고치기, 없으면 새 기록. */
  worklog?: IssueWorklog;
  /** 지금 보이는 남은 시간(분) — 새 기록의 남은 칸 기본값 계산에 쓴다. 예상·남은이 모두 없으면 null. */
  displayRemaining: number | null;
}

export function WorklogDialog({ open, onOpenChange, worklog, ...rest }: WorklogDialogProps) {
  const title = worklog ? '작업 기록 고치기' : '작업 기록';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="worklog-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        {/* 폼 상태는 창이 열릴 때마다 새로 시작한다 — 닫히면 DialogContent 와 함께 내려간다. */}
        <WorklogForm worklog={worklog} onDone={() => onOpenChange(false)} {...rest} />
      </DialogContent>
    </Dialog>
  );
}

/** 창 안 폼 — 열 때마다 마운트돼 기본값(오늘·기록 값)으로 시작한다. */
function WorklogForm({
  projectKey,
  number,
  worklog,
  displayRemaining,
  onDone,
}: Omit<WorklogDialogProps, 'open' | 'onOpenChange'> & { onDone: () => void }) {
  const create = useCreateWorklog(projectKey, number);
  const update = useUpdateWorklog(projectKey, number);
  const [workDate, setWorkDate] = useState(() => worklog?.workDate ?? kstDateKey(new Date()));
  const [duration, setDuration] = useState(() => (worklog ? formatMinutesShort(worklog.minutes) : ''));
  const [note, setNote] = useState(() => worklog?.note ?? '');
  // 남은 칸 — 새 기록은 사람이 고치기 전까지 「보이는 남은 − 입력 시간」을 따라간다(null = 아직 안 고침).
  // 고치기 창은 처음부터 사람 값(빈 칸 = 보내지 않음)으로 시작한다 — 고친 기록이 남은 시간을 몰래 바꾸지 않게.
  const [remainingInput, setRemainingInput] = useState<string | null>(worklog ? '' : null);
  // 빠른 두 번 누름 가드 — isPending 이 다시 그려지기 전에 들어오는 두 번째 제출을 막는다(CycleFormDialog 와 같은 방식).
  const submittingRef = useRef(false);

  const minutes = parseDuration(duration);
  const durationError =
    duration.trim() === ''
      ? null
      : minutes === null
        ? DURATION_FORMAT_ERROR
        : minutes > MAX_WORKLOG_MINUTES
          ? DURATION_MAX_ERROR
          : null;
  // 따라가는 기본값 — 예상·남은이 모두 없으면 빈 칸(서버가 그대로 둔다).
  const autoRemaining =
    displayRemaining == null ? '' : formatMinutesShort(Math.max(displayRemaining - (minutes ?? 0), 0));
  const remainingText = remainingInput ?? autoRemaining;
  const remaining = remainingText.trim() === '' ? undefined : parseRemainingDuration(remainingText);
  const remainingError =
    remaining === null
      ? DURATION_FORMAT_ERROR
      : remaining !== undefined && remaining > MAX_ESTIMATE_MINUTES
        ? ESTIMATE_MAX_ERROR
        : null;
  // 서버는 앞뒤 공백을 뗀 메모를 저장하지만 @Size 는 받은 글 그대로 본다 — 보내는 값(trim)으로 잰다.
  const noteError = note.trim().length > MAX_WORKLOG_NOTE_LENGTH ? NOTE_MAX_ERROR : null;
  const saving = create.isPending || update.isPending;
  const canSubmit =
    minutes !== null &&
    durationError === null &&
    remainingError === null &&
    noteError === null &&
    workDate !== '' &&
    !saving;

  async function submit() {
    if (submittingRef.current || !canSubmit || minutes === null) return;
    submittingRef.current = true;
    try {
      if (worklog) {
        const body = changedFields(worklog, { workDate, minutes, note: note.trim(), remaining });
        if (Object.keys(body).length > 0) {
          await update.mutateAsync({ id: worklog.id, data: body });
          toast.success('작업 기록을 고쳤습니다');
        }
      } else {
        const body: CreateWorklogRequest = { workDate, minutes };
        if (note.trim()) body.note = note.trim();
        // 기본값(따라가는 계산값)은 보이기만 한다 — 사람이 남은 칸을 고쳤을 때만 보낸다. 안 그러면 기록을 지우거나 고쳐도 남은이 저장값으로 굳는다.
        if (remainingInput !== null && remaining != null) body.remainingMinutes = remaining;
        await create.mutateAsync(body);
        toast.success('작업 기록을 남겼습니다');
      }
      onDone();
    } catch (e) {
      // 창과 입력은 남겨 다시 저장할 수 있게 한다.
      handleApiError(e, '작업 기록을 저장하지 못했습니다');
    } finally {
      submittingRef.current = false;
    }
  }

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="worklog-date">날짜</Label>
          <Input
            id="worklog-date"
            type="date"
            value={workDate}
            onChange={(e) => setWorkDate(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="worklog-duration">쓴 시간</Label>
          <Input
            id="worklog-duration"
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            placeholder="예: 1h 30m"
            autoComplete="off"
            aria-invalid={durationError !== null || undefined}
            aria-describedby={durationError ? 'worklog-duration-error' : undefined}
          />
          <FormError id="worklog-duration-error">{durationError}</FormError>
        </div>
        <div className="space-y-1">
          <Label htmlFor="worklog-note">메모</Label>
          <Textarea
            id="worklog-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="무엇을 했는지 (선택)"
            rows={2}
            aria-invalid={noteError !== null || undefined}
            aria-describedby={noteError ? 'worklog-note-error' : undefined}
          />
          <FormError id="worklog-note-error">{noteError}</FormError>
        </div>
        <div className="space-y-1">
          <Label htmlFor="worklog-remaining">남은 시간</Label>
          <Input
            id="worklog-remaining"
            value={remainingText}
            onChange={(e) => setRemainingInput(e.target.value)}
            placeholder={worklog ? '비우면 바뀐 시간만큼 맞춥니다' : '예: 4h'}
            autoComplete="off"
            aria-invalid={remainingError !== null || undefined}
            aria-describedby={remainingError ? 'worklog-remaining-error' : undefined}
          />
          <FormError id="worklog-remaining-error">{remainingError}</FormError>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={saving}>
          취소
        </Button>
        <Button type="submit" disabled={!canSubmit} data-testid="worklog-submit">
          저장
        </Button>
      </DialogFooter>
    </form>
  );
}

/** 고치기 본문 — 바뀐 칸만 싣는다(바뀌지 않은 날짜·시간을 보내 이력에 헛 변경이 남지 않게). 메모를 비우면 clearNote. */
function changedFields(
  worklog: IssueWorklog,
  next: { workDate: string; minutes: number; note: string; remaining: number | null | undefined },
): UpdateWorklogRequest {
  const body: UpdateWorklogRequest = {};
  if (next.workDate !== worklog.workDate) body.workDate = next.workDate;
  if (next.minutes !== worklog.minutes) body.minutes = next.minutes;
  if (next.note !== (worklog.note ?? '')) {
    if (next.note === '') body.clearNote = true;
    else body.note = next.note;
  }
  if (next.remaining != null) body.remainingMinutes = next.remaining;
  return body;
}
