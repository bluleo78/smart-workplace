// 프로젝트 설정 — 커스텀 필드 정의 관리 (Phase 4c).
// OWNER 만 추가/삭제 UI 노출. type 은 immutable 이라 수정 시에도 name/options 만 PATCH.

import { useCallback, useRef, useState } from 'react';

import { EmptyState } from '@/components/layout/EmptyState';
import { settingsFieldClass, SettingsSection } from '@/components/layout/SettingsSection';
import { LoadErrorState } from '@/components/LoadErrorState';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/overlay/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Input } from '@/components/ui/input';
import { useSaveSession } from '@/hooks/useSaveSession';
import { busyPrimaryProps, lockedFieldProps, preventHeldEnter } from '@/lib/busyControl';
import { parseFieldOptions } from '@/lib/customFieldOptions';
import { cn } from '@/lib/utils';

import {
  useCreateCustomField,
  useCustomFields,
  useDeleteCustomField,
} from '../../../hooks/queries/useCustomFields';
import { useListFocusRescue } from '../../../hooks/useListFocusRescue';
import { FIELD_TYPE_LABEL, FIELD_TYPES, type FieldType, type IssueFieldDef } from '../../../types/customField';
import { useRequiredName } from '../hooks/useRequiredName';
import { CustomFieldEditDialog } from './CustomFieldEditDialog';

// 필드 행 표식 — 삭제로 빠진 행의 초점을 이어 주는 useListFocusRescue 가 찾는다(WP-3664).
const CUSTOM_FIELD_ROW_SELECTOR = '[data-custom-field-row]';

/** 행의 「삭제」 단추 — 비소유자 행에는 없어 null 이다(WP-3664). */
function customFieldRowDelete(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-custom-field-delete]');
}

/** 프로젝트 설정 「프로젝트 필드」 — 프로젝트마다 새로 띄운다(key). */
export function CustomFieldManagement({
  projectKey,
  isOwner,
}: {
  projectKey: string;
  isOwner: boolean;
}) {
  const fields = useCustomFields(projectKey);
  const create = useCreateCustomField(projectKey);
  const del = useDeleteCustomField(projectKey);

  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('TEXT');
  const [optionsText, setOptionsText] = useState('');
  const optionsRef = useRef<HTMLInputElement>(null);
  // 빈 이름으로 「추가」하면 칸 아래 안내·포커스(WP-1561) — 예전엔 아무 반응 없이 끝났다.
  const { error: emptyNameError, inputRef: nameInputRef, check: checkName, clear: clearEmptyNameError } = useRequiredName();
  // 키보드로 필드를 지우면 초점을 이웃 필드의 「삭제」로, 남은 필드가 없으면 「이름」 칸으로 옮긴다(WP-3664).
  const focusName = useCallback(() => nameInputRef.current, [nameInputRef]);
  const listRef = useListFocusRescue(fields.data, focusName, CUSTOM_FIELD_ROW_SELECTOR, customFieldRowDelete);
  // 이름·옵션 편집 대화상자 대상(WP-611).
  const [editing, setEditing] = useState<IssueFieldDef | null>(null);

  // 목록은 한 번만 계산해 빈 판정과 렌더에 같이 쓴다(WP-1653).
  const list = fields.data ?? [];

  const needsOptions = type === 'SELECT' || type === 'MULTI_SELECT';

  // 저장 중의 두 번째 추가를 막는다(WP-3590) — 단추를 disabled 로 끄면 초점이 body 로 떨어져 끄지 않는다.
  const { saving, begin } = useSaveSession();

  // 콤마 구분 옵션을 trim + 빈 제거. 비-SELECT 타입은 null.
  async function onCreate() {
    const trimmed = name.trim();
    if (!checkName(trimmed)) return;
    const attempt = begin();
    if (!attempt) return;
    const opts = needsOptions ? parseFieldOptions(optionsText) : null;
    try {
      await create.mutateAsync({ name: trimmed, type, options: opts });
      // 타입이 「텍스트」로 돌아가면 옵션 칸이 사라진다 — 거기서 Enter 로 추가했으면 초점을 「이름」 칸으로 옮긴다(WP-3590).
      if (document.activeElement === optionsRef.current) nameInputRef.current?.focus();
      setName('');
      setType('TEXT');
      setOptionsText('');
    } catch {
      /* toast 는 hook 이 처리 */
    } finally {
      attempt.release();
    }
  }

  return (
    <SettingsSection data-help="project-settings.fields" title="프로젝트 필드" description="이슈에 붙일 이 프로젝트만의 입력 항목입니다.">
      <div ref={listRef} className="space-y-4">
        {isOwner && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onCreate();
            }}
            className="flex flex-wrap gap-2 items-end"
            data-testid="custom-field-create-form"
          >
            <div className={cn('flex min-w-[160px] flex-1 flex-col gap-1', settingsFieldClass)}>
              <label className="text-sm font-medium" htmlFor="cf-name">
                이름
              </label>
              <Input
                ref={nameInputRef}
                id="cf-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearEmptyNameError();
                }}
                maxLength={40}
                {...lockedFieldProps(saving)}
                onKeyDown={preventHeldEnter}
                aria-invalid={!!emptyNameError}
                aria-describedby={emptyNameError ? 'cf-name-error' : undefined}
              />
              {emptyNameError && (
                <p id="cf-name-error" role="alert" className="text-sm text-destructive">
                  {emptyNameError}
                </p>
              )}
            </div>
            {/* 열을 flex-col 로 — SelectTrigger(inline-flex)가 줄 상자 기준선에 앉아 생기는 아래 여백(≈4px) 때문에 '타입' 라벨이 '이름'보다 떠 있었다(WP-397). */}
            <div className="flex flex-col gap-1">
              <label className="text-sm font-medium" htmlFor="cf-type">
                타입
              </label>
              {/* shadcn Select — native select 대신 디자인 시스템 통일 (#317) */}
              <Select
                value={type}
                onValueChange={(v) => setType(v as FieldType)}
                locked={saving}
              >
                <SelectTrigger
                  id="cf-type"
                  className="w-36"
                  data-testid="cf-type-select"
                  aria-label="타입"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIELD_TYPES.map((t) => (
                    <SelectItem key={t} value={t} data-testid={`cf-type-option-${t}`}>
                      {FIELD_TYPE_LABEL[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {needsOptions && (
              <div className="flex min-w-[160px] flex-1 flex-col gap-1">
                <label className="text-sm font-medium" htmlFor="cf-options">
                  옵션 (콤마 구분)
                </label>
                <Input
                  ref={optionsRef}
                  id="cf-options"
                  value={optionsText}
                  onChange={(e) => setOptionsText(e.target.value)}
                  placeholder="a, b, c"
                  {...lockedFieldProps(saving)}
                  onKeyDown={preventHeldEnter}
                />
              </div>
            )}
            {/* WP-2599 — 접근 이름에 섹션 이름을 담아 같은 「추가」 단추들과 구분한다(보이는 글자는 그대로). */}
            <Button type="submit" aria-label="프로젝트 필드 추가" {...busyPrimaryProps(saving)}>
              추가
            </Button>
          </form>
        )}

        {fields.isLoading ? (
          <p className="text-muted-foreground">로딩 중…</p>
        ) : fields.isError && !fields.data ? (
          // 목록 조회 실패(WP-1653) — data 가 없다고 「필드가 없습니다」로 보이면 있는 필드를 없다고 오해하므로
          // 오류를 따로 알리고 다시 시도할 수 있게 한다. 이미 받은 목록이 있으면(재조회만 실패) 그 목록을 그대로 둔다.
          <LoadErrorState variant="inline" title="프로젝트 필드를 불러오지 못했습니다." queries={[fields]} testId="custom-field-load-error" className="py-2" />
        ) : list.length === 0 ? (
          // 필드가 하나도 없을 때 공용 EmptyState 규격으로 안내(WP-1653, WP-3136) — 무엇이 생기는지, 누가 추가하는지를 알린다.
          // 소유자에게는 위 폼으로, 소유자가 아니면 소유자가 추가한다고 안내한다(폼이 없으므로).
          // 빈 상태는 행동을 하나 준다 — 소유자만 추가 폼 이름 칸으로 이동. 비소유자는 할 수 있는 행동이 없어 글만 둔다.
          <EmptyState
            title="프로젝트 필드가 없습니다"
            description={
              isOwner
                ? '위에서 이름과 타입을 정해 추가하면 모든 이슈 상세에 입력 칸이 생깁니다.'
                : '프로젝트 소유자가 필드를 추가하면 모든 이슈 상세에 입력 칸이 생깁니다.'
            }
            action={
              isOwner ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  data-testid="custom-field-empty-add"
                  onClick={() => nameInputRef.current?.focus()}
                >
                  필드 추가
                </Button>
              ) : undefined
            }
            className="items-start text-left py-2"
            descriptionClassName="mt-0.5"
            testId="custom-field-empty"
          />
        ) : (
          <ul className="space-y-1">
            {list.map((f) => (
              // 줄 배치(WP-1124) — 옵션 칩이 많거나 길어도 이름·타입이 한 줄로 읽히게 한다. 예전엔 옵션 묶음이 칩 전부를
              // 한 줄에 놓을 폭을 가져가 이름이 한두 글자씩, 타입(「선택」)이 한 글자씩 세로로 꺾였다.
              // - 이름: 남는 폭에서 한 줄 말줄임(전체 이름은 title). 데스크톱은 줄 폭의 40% 까지만 써 옵션 자리를 남긴다.
              // - 타입·버튼: 줄지 않는다(shrink-0·nowrap).
              // - 옵션: 데스크톱은 남은 폭(basis-0 flex-1) 안에서 줄바꿈, 모바일은 이름 아래 줄 전체(order-last basis-full).
              <li
                key={f.id}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 row-divider py-2"
                data-testid={`custom-field-row-${f.id}`}
                data-custom-field-row="" // 삭제 뒤 초점이 갈 행(WP-3664)
              >
                <span className="min-w-0 flex-1 truncate font-medium sm:max-w-[40%] sm:flex-none" title={f.name}>
                  {f.name}
                </span>
                {/* 한국어 레이블로 표시 (#317) */}
                <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{FIELD_TYPE_LABEL[f.type]}</span>
                {/* 옵션 목록 — raw 배열 텍스트 대신 Badge 칩으로 표시 (#784) */}
                {f.options && f.options.length > 0 && (
                  <div
                    className="order-last flex min-w-0 basis-full flex-wrap gap-1 sm:order-none sm:flex-1 sm:basis-0"
                    data-testid={`custom-field-options-${f.id}`}
                  >
                    {f.options.map((opt) => (
                      // 띄어쓰기 없는 긴 옵션(최대 40자)도 칩 안에서 줄바꿈 — Badge 기본 nowrap 이면 칩 하나가 줄을 넘친다.
                      <Badge key={opt} variant="outline" className="max-w-full whitespace-normal text-xs wrap-anywhere">
                        {opt}
                      </Badge>
                    ))}
                  </div>
                )}
                {isOwner && (
                  <div className="ml-auto flex shrink-0 gap-2">
                    {/* 편집 — 이름·옵션 고치기(WP-611). 예전엔 없어서 옵션 하나를 더하려면 필드를 지워야 했다. */}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditing(f)}
                      data-testid={`custom-field-edit-${f.id}`}
                      aria-label={`${f.name} 편집`}
                    >
                      편집
                    </Button>
                    {/* 삭제 — window.confirm 대신 shadcn AlertDialog (#148). 이슈 값 cascade 경고 포함.
                        다른 설정 목록처럼 창을 행 안에 두고 단추를 trigger 로 넘긴다. 취소·실패 때의 초점 복귀는 공용 AlertDialog 가 맡는다(WP-3664). */}
                    <DeleteConfirmDialog
                      entityName="프로젝트 필드"
                      itemName={f.name}
                      // 무엇을 지우는지 창에서 확인할 수 있게 필드 이름을 넣는다(WP-3664).
                      description={`「${f.name}」 필드는 이슈 값들과 함께 삭제됩니다. 이 작업은 되돌릴 수 없습니다. 정말 진행하시겠습니까?`}
                      contentTestId="custom-field-delete-dialog"
                      confirmTestId="custom-field-delete-confirm"
                      data-help="project-settings.fields"
                      onConfirm={() => del.mutate(f.id)}
                      // 이웃을 지운 뒤 초점이 오는 곳 — 누르고 있던 Enter 가 확인 창을 열지 않게 막는다(WP-3664).
                      trigger={
                        <Button
                          variant="ghost"
                          size="sm"
                          onKeyDown={preventHeldEnter}
                          data-testid={`custom-field-delete-${f.id}`}
                          data-custom-field-delete=""
                          aria-label={`${f.name} 삭제`}
                        >
                          삭제
                        </Button>
                      }
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <CustomFieldEditDialog projectKey={projectKey} field={editing} onClose={() => setEditing(null)} />
    </SettingsSection>
  );
}
