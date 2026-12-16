// 이슈 만들기 창의 「템플릿」 고르기(WP-2311) — 본문 칸 바로 위. 데스크톱·모바일 공용 표시부.
// 프로젝트에 템플릿이 하나도 없으면 그리지 않는다(지금 유형에 없어도 다른 유형 것이 있으면 그린다, WP-2357). 본문을 이미 써서 템플릿을 못 넣었으면 안내 + 「바꾸기」(확인 뒤 템플릿으로 덮는다).

import { useState } from 'react';

import { IssueTypeBadge } from '@/components/issueTypes/IssueTypeBadge';
import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue,
} from '@/components/overlay/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { getIssueTypeLabel } from '@/lib/issueTypeLabels';

import type { IssueTemplateResponse } from '../../../types/issueTemplate';
import type { IssueTypeResponse } from '../../../types/issueType';

// 「템플릿 없음」 항목의 Select 값 — 템플릿 id 는 숫자 문자열이라 겹치지 않는다.
const NONE = 'none';

/** 항목 옆 만든 사람 이름(회색) — 만든 사람이 없으면(null) 그리지 않는다. */
function Creator({ t }: { t: IssueTemplateResponse }) {
  return t.createdBy ? <span className="ml-2 text-xs text-muted-foreground">{t.createdBy.name}</span> : null;
}

export function CreateTemplateField({
  groups, types, currentTypeId, selectedId, onSelect, blocked, onReplace, mobile = false, replaceDisabled = false,
}: {
  /** 지금 유형의 템플릿(current)과 다른 유형의 템플릿(other) — 각각 순서대로. */
  groups: { current: IssueTemplateResponse[]; other: IssueTemplateResponse[] };
  /** 프로젝트 유형 목록 — 지금 유형 머리 이름과 다른 유형 항목의 배지를 그린다. */
  types: IssueTypeResponse[];
  /** 지금 고른 유형 id — 지금 유형 묶음의 머리 이름용. */
  currentTypeId?: number | null;
  /** 고른 템플릿 id — null 이면 「템플릿 없음」. */
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  /** 본문을 못 덮어 「바꾸기」 안내를 보일 때. */
  blocked: boolean;
  /** 「바꾸기」 확인 뒤. */
  onReplace: () => void;
  /** 모바일 시트 — Select 대신 바텀시트(MobilePickerSheet)로 고른다. */
  mobile?: boolean;
  /** 「바꾸기」를 잠글 때 — 이미지 업로드 중엔 본문을 다시 쓰면 올리던 그림이 어긋난다. */
  replaceDisabled?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const templates = [...groups.current, ...groups.other];
  if (templates.length === 0) return null;
  const typeOf = (typeId: number) => types.find((ty) => ty.id === typeId);
  const currentType = currentTypeId == null ? undefined : typeOf(currentTypeId);
  // 우선순위가 없는 템플릿은 「바꾸기」가 우선순위를 건드리지 않으므로 문구에서 뺀다.
  const replaceNote = templates.find((t) => t.id === selectedId)?.defaultPriority != null ? '라벨·우선순위도' : '라벨도';
  return (
    <div className="space-y-1" data-testid="create-template-field">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium" id="create-template-label">템플릿</span>
        {mobile ? (
          <>
            <Button
              type="button" variant="outline" className="h-11 min-w-40 justify-start" aria-labelledby="create-template-label"
              data-testid="create-template-select" onClick={() => setSheetOpen(true)}
            >
              {templates.find((t) => t.id === selectedId)?.name ?? '템플릿 없음'}
            </Button>
            <MobilePickerSheet
              testId="create-template-sheet"
              open={sheetOpen}
              onClose={() => setSheetOpen(false)}
              title="템플릿"
              value={selectedId === null ? NONE : String(selectedId)}
              options={[
                { value: NONE, label: '템플릿 없음' },
                // 지금 유형 묶음(머리=유형 이름) → 「다른 유형」 묶음(항목에 유형 배지). 부제=만든 사람. 데스크톱 목록과 같은 순서·머리.
                ...groups.current.map((t) => ({
                  value: String(t.id), label: t.name, sub: t.createdBy?.name,
                  group: currentType ? getIssueTypeLabel(currentType.name) : '이 유형',
                })),
                ...groups.other.map((t) => {
                  const ty = typeOf(t.typeId);
                  return {
                    value: String(t.id), label: t.name, sub: t.createdBy?.name, group: '다른 유형',
                    icon: ty ? <IssueTypeBadge type={ty} size="sm" iconOnly /> : undefined,
                  };
                }),
              ]}
              onSelect={(v) => onSelect(v === NONE ? null : Number(v))}
            />
          </>
        ) : (
        <Select
          value={selectedId === null ? NONE : String(selectedId)}
          // 빈 값은 무시 — Radix 가 아직 항목을 모를 때 숨은 select 로 빈 값 변경을 알려 오는 경우가 있어, 그대로 받으면 「템플릿 없음」으로 오인한다.
          onValueChange={(v) => { if (v !== '') onSelect(v === NONE ? null : Number(v)); }}
        >
          <SelectTrigger size="sm" aria-labelledby="create-template-label" data-testid="create-template-select" className="w-auto min-w-40">
            {/* 항목 자식(배지·만든 사람)이 버튼에 복사되지 않게 선택된 템플릿 이름만 직접 그린다. */}
            <SelectValue>{templates.find((t) => t.id === selectedId)?.name ?? '템플릿 없음'}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>템플릿 없음</SelectItem>
            {/* 지금 유형 묶음(머리=유형 이름) 다음에 「다른 유형」 묶음. 빈 묶음은 머리도 그리지 않는다. */}
            {groups.current.length > 0 && (
              <SelectGroup>
                <SelectLabel>{currentType ? getIssueTypeLabel(currentType.name) : '이 유형'}</SelectLabel>
                {groups.current.map((t) => <SelectItem key={t.id} value={String(t.id)}>{t.name}<Creator t={t} /></SelectItem>)}
              </SelectGroup>
            )}
            {groups.current.length > 0 && groups.other.length > 0 && <SelectSeparator />}
            {groups.other.length > 0 && (
              <SelectGroup>
                <SelectLabel>다른 유형</SelectLabel>
                {groups.other.map((t) => {
                  const ty = typeOf(t.typeId);
                  return (
                    <SelectItem key={t.id} value={String(t.id)}>
                      {ty && <IssueTypeBadge type={ty} size="sm" iconOnly />}
                      {t.name}<Creator t={t} />
                    </SelectItem>
                  );
                })}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        )}
      </div>
      {blocked && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="create-template-blocked">
          <span>{replaceDisabled ? '이미지를 올리는 중이라 템플릿을 넣지 않았습니다 · 업로드가 끝나면 바꿀 수 있습니다' : '본문을 이미 써서 템플릿을 넣지 않았습니다'}</span>
          <Button type="button" variant="outline" size="sm" data-testid="create-template-replace" disabled={replaceDisabled} onClick={() => setConfirming(true)}>
            바꾸기
          </Button>
        </div>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-testid="create-template-replace-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>본문을 템플릿으로 바꿀까요?</AlertDialogTitle>
            <AlertDialogDescription>쓴 본문이 템플릿으로 바뀝니다. {replaceNote} 템플릿 값으로 바뀝니다</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction data-testid="create-template-replace-confirm" onClick={onReplace}>바꾸기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
