// 사이클 생성/수정 다이얼로그. cycle 이 주어지면 수정, 없으면 생성.
import { useEffect, useId, useRef, useState } from 'react';

import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FieldError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useFieldHint } from '@/hooks/useFieldHint';

import { useCreateCycle, useUpdateCycle } from '../../hooks/queries/useCycles';
import {
  capacityInputText,
  CYCLE_NAME_MAX,
  isCycleDateMissing,
  isCycleDateRangeInvalid,
  parseCapacityInput,
} from '../../lib/cycleMeta';
import { CYCLE_STATUS_LABEL, CYCLE_STATUSES, type CycleResponse, type CycleStatus } from '../../types/cycle';

/** 보이는 안내 id 만 공백으로 이어 aria-describedby 값으로 — 하나도 없으면 undefined 라 속성이 빠진다(WP-2598). */
function joinIds(...ids: Array<string | false | undefined>): string | undefined {
  return ids.filter(Boolean).join(' ') || undefined;
}

export function CycleFormDialog({
  projectKey,
  cycle,
  open,
  onOpenChange,
}: {
  projectKey: string;
  cycle?: CycleResponse;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const create = useCreateCycle(projectKey);
  const update = useUpdateCycle(projectKey);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [status, setStatus] = useState<CycleStatus>('PLANNED');
  // 팀 가용량(시간) 칸 글자 — 빈 칸은 가용량 없음(WP-2308).
  const [capacityText, setCapacityText] = useState('');
  // 저장 중복 제출 가드(WP-1554) — 빠른 두 번 클릭은 리렌더 전에 들어와 isPending 이 아직 false 일 수 있어
  // 동기적으로 읽히는 ref 로 실제 차단한다. 요청 promise 가 끝나면(성공·실패) 푼다.
  const submittingRef = useRef(false);
  // 저장 중에는 버튼을 잠가 사용자가 다시 누르지 않게 시각 반영한다(WP-1554).
  // 모드별로 해당 mutation 만 본다 — 수정 창이 생성 mutation 상태에 영향받지 않게.
  const saving = cycle ? update.isPending : create.isPending;

  // 기간은 필수(WP-1316) — 비어 있으면 저장을 잠그고 안내만 보인다(아직 입력 전이라 오류색은 쓰지 않는다).
  const dateMissing = isCycleDateMissing(startDate, endDate);
  // 종료일이 시작일보다 빠르면 오류(#804).
  const dateRangeInvalid = isCycleDateRangeInvalid(startDate, endDate);
  const rangeHint = useFieldHint(dateRangeInvalid);
  // 팀 가용량 칸 해석 — 잘못된 값이면 칸 아래에 오류를 보이고 저장을 막는다(WP-2308).
  const capacity = parseCapacityInput(capacityText);
  const capacityError = capacity.ok ? null : capacity.error;
  const capacityHint = useFieldHint(capacityError !== null);
  // 이름이 비면(공백만도 비어 있는 것) 필수 안내를 보인다(WP-2598) — 입력 전이라 오류색·aria-invalid 는 쓰지 않는다.
  const nameMissing = name.trim().length === 0;
  const nameRequiredId = useId();
  const dateRequiredId = useId();
  // 보이는 라벨과 입력 칸을 잇는 id(WP-3135) — placeholder·안내문이 사라져도 칸 이름이 남게 한다. useId 하나에 칸 이름을 붙여 만든다.
  const fieldId = useId();
  const nameInputId = `${fieldId}-name`;
  const goalInputId = `${fieldId}-goal`;
  const startDateInputId = `${fieldId}-start`;
  const endDateInputId = `${fieldId}-end`;
  const capacityInputId = `${fieldId}-capacity`;
  const statusInputId = `${fieldId}-status`;
  // 저장 단추 잠금 조건 — 단추와 Enter 제출(WP-1616)이 같이 쓴다.
  const canSubmit = !nameMissing && !dateMissing && !dateRangeInvalid && capacity.ok && !saving;

  // 날짜 칸 describedby — 보이는 날짜 안내(없음·뒤집힘)만 잇는다(WP-2598).
  const dateDescribedBy = joinIds(dateMissing && dateRequiredId, dateRangeInvalid && rangeHint.id);
  // 저장 단추 잠금 사유 — 보이는 사유 안내를 잇는다(WP-2598). 저장 중 잠금은 안내가 없어 넣지 않는다.
  const submitReasonIds = joinIds(
    nameMissing && nameRequiredId,
    dateDescribedBy,
    capacityError !== null && capacityHint.id,
  );

  useEffect(() => {
    if (open) {
      setName(cycle?.name ?? '');
      setGoal(cycle?.goal ?? '');
      setStartDate(cycle?.startDate ?? '');
      setEndDate(cycle?.endDate ?? '');
      setStatus(cycle?.status ?? 'PLANNED');
      setCapacityText(capacityInputText(cycle?.capacityMinutes ?? null));
    }
  }, [open, cycle]);

  // 저장 요청이 나가 있는 동안은 창을 닫지 못한다(WP-1554) — 닫고 다시 열어 재저장하면 성공+409 토스트가
  // 같이 뜨고, 늦게 온 onSuccess 가 다시 연 창을 닫는다. ESC·오버레이 닫기는 무시한다(폴더 선택창 WP-1527 과 같은 규칙).
  function handleOpenChange(o: boolean) {
    if (!o && saving) return;
    onOpenChange(o);
  }

  async function submit() {
    // 저장 요청 진행 중(두 번째 POST 가 409 로 성공·오류 토스트가 같이 뜨던 문제, WP-1554)이거나
    // 단추가 잠길 조건이면(폼 submit 이벤트로 들어와도, WP-1616) 보내지 않는다.
    // !capacity.ok 는 canSubmit 이 이미 포함하지만, 아래에서 capacity.minutes 를 쓰도록 타입을 좁히기 위해 다시 적는다
    if (submittingRef.current || !canSubmit || !capacity.ok) return;
    const body = {
      name: name.trim(),
      goal: goal.trim() || null,
      startDate,
      endDate,
      status,
      // 가용량은 늘 싣는다 — 값이 있으면 그 값, 빈 칸이면 null + clearCapacity(서버는 capacityMinutes 만 없으면 기존 값을 유지한다, WP-2308).
      capacityMinutes: capacity.minutes,
      ...(capacity.minutes === null && cycle ? { clearCapacity: true } : {}),
    };
    submittingRef.current = true;
    // 가드는 렌더 타이밍이 아니라 요청 promise 가 끝나는 시점에 푼다(WP-1554) — 응답이 빨라 pending→idle 이
    // 한 번에 묶여 렌더되거나 observer 가 리셋돼도 mutateAsync promise 는 반드시 settle 된다.
    try {
      if (cycle) await update.mutateAsync({ id: cycle.id, body });
      else await create.mutateAsync(body);
      onOpenChange(false);
    } catch {
      // 실패 토스트는 훅의 onError 가 이미 띄운다 — 여기서는 처리되지 않은 rejection 만 막고 창·입력은 남긴다.
    } finally {
      submittingRef.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="cycle-form-dialog">
        <DialogHeader>
          <DialogTitle>{cycle ? '사이클 수정' : '새 사이클'}</DialogTitle>
          <DialogDescription className="sr-only">{cycle ? '사이클 수정' : '새 사이클'}</DialogDescription>
        </DialogHeader>
        {/* 이름 칸 Enter 로도 저장되게 form 으로 감싼다(WP-1616). contents 라 DialogContent 의 grid 간격은 그대로다. */}
        {/* noValidate — required 는 aria-required 로만 쓰고 사유는 칸 아래 안내가 알린다(WP-2598) */}
        <form
          noValidate
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-3">
            {/* 보이는 라벨(WP-3135) — placeholder 는 예시 안내로만 쓰고 칸 이름은 라벨이 맡는다. 필수 표식 * 은 aria-hidden(필수는 aria-required 가 알린다). */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={nameInputId}>
                사이클 이름<span aria-hidden="true">*</span>
              </Label>
              <Input
                id={nameInputId}
                placeholder="이름 (필수)"
                required
                aria-describedby={nameMissing ? nameRequiredId : undefined}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={CYCLE_NAME_MAX} // 서버 상한(CreateCycleRequest.name) — 넘긴 채 저장하면 400 이었다(WP-687)
                aria-label="사이클 이름"
                data-testid="cycle-name-input"
              />
              {nameMissing && (
                <p id={nameRequiredId} className="text-sm text-muted-foreground" data-testid="cycle-name-required">
                  이름을 입력해 주세요
                </p>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={goalInputId}>사이클 목표</Label>
              <Textarea
                id={goalInputId}
                placeholder="목표 (선택)"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                maxLength={2000} // 서버 상한(CreateCycleRequest.goal)
                aria-label="사이클 목표"
              />
            </div>
            {/* 날짜 칸 래퍼는 min-w-0 — flex 항목 기본 최소 너비(date input 의 min-content)가 390px 창을 넘치게 하던 WP-1605 를 되살리지 않는다(WP-3135). */}
            <div className="flex gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label htmlFor={startDateInputId}>
                  시작일<span aria-hidden="true">*</span>
                </Label>
                <Input
                  id={startDateInputId}
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  aria-label="시작일"
                  {...rangeHint.inputProps}
                  // rangeHint 의 aria-invalid 는 두고 describedby 만 날짜 안내 전체로 덮는다(WP-2598) — 순서가 뜻을 가진다
                  aria-describedby={dateDescribedBy}
                  required
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label htmlFor={endDateInputId}>
                  종료일<span aria-hidden="true">*</span>
                </Label>
                <Input
                  id={endDateInputId}
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  aria-label="종료일"
                  {...rangeHint.inputProps}
                  aria-describedby={dateDescribedBy}
                  required
                />
              </div>
            </div>
            {dateMissing && (
              <p id={dateRequiredId} className="text-sm text-muted-foreground" data-testid="cycle-date-required">
                시작일과 종료일을 모두 입력해 주세요
              </p>
            )}
            {/* 날짜 뒤집힘은 입력하는 도중에 뜨는 안내라 polite 로 읽히게 한다(WP-1901 리뷰) — role=alert 는 제출 실패에만. */}
            <FieldError id={rangeHint.id} data-testid="cycle-date-range-error">
              {dateRangeInvalid ? '종료일은 시작일 이후여야 합니다' : null}
            </FieldError>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={capacityInputId}>팀 가용량(시간)</Label>
              <Input
                id={capacityInputId}
                placeholder="팀 가용량(시간) — 예: 40 또는 37h 30m (선택)"
                value={capacityText}
                onChange={(e) => setCapacityText(e.target.value)}
                aria-label="팀 가용량(시간)"
                data-testid="cycle-capacity-input"
                {...capacityHint.inputProps}
              />
              <FieldError id={capacityHint.id} data-testid="cycle-capacity-error">
                {capacityError}
              </FieldError>
            </div>
            {/* shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270) */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={statusInputId}>상태</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as CycleStatus)}>
                <SelectTrigger
                  id={statusInputId}
                  className="w-full"
                  aria-label="상태"
                  data-testid="cycle-status-select"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CYCLE_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {CYCLE_STATUS_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              취소
            </Button>
            <Button type="submit" disabled={!canSubmit} aria-describedby={submitReasonIds} data-testid="cycle-submit">
              저장
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
