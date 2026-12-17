import { zodResolver } from '@hookform/resolvers/zod';
import { isAxiosError } from 'axios';
import { useEffect, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';
import { FOCUSABLE } from '@/hooks/useDialogFocusRestore';
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint';

import { useAllProjects, useCreateProject } from '../../../hooks/queries/useProjects';
import { extractApiError, handleApiError } from '../../../lib/api-error';
import { copySourceProjects } from '../../../lib/projectPermissions';
import {
  type CreateProjectFormData,
  type CreateProjectFormInput,
  createProjectSchema,
  PROJECT_COPY_ITEMS,
} from '../../../lib/validations/project';
import { ProjectCreateCopySettings } from './ProjectCreateCopySettings';

// 창을 열 때의 폼 값 — 팀 유형, 원본 없음(설정 가져오기 안 함). useForm 기본값과 다시 열 때의 reset 이 같은 값을 쓴다.
const FORM_DEFAULTS: Partial<CreateProjectFormInput> = { type: 'TEAM', sourceKey: '', copyItems: [] };

// 새 프로젝트 생성 모달. 성공 시 부모(목록 페이지)가 닫고 invalidate 처리.
export function ProjectCreateDialog({
  open, onOpenChange,
}: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const create = useCreateProject();
  const { isAdmin } = useAuth();
  // 「설정 가져오기」 원본 후보 — 개인 프로젝트를 뺀 내 프로젝트(ADMIN 은 전체). 서버 복사 권한과 같은 규칙(WP-2976).
  const { data: allProjects } = useAllProjects();
  // 창이 닫혀 있어도 목록 화면이 다시 그려질 때마다 거르고 정렬하지 않게 목록·권한이 바뀔 때만 다시 만든다.
  const sources = useMemo(() => copySourceProjects(allProjects?.content, isAdmin), [allProjects, isAdmin]);
  const copySourceTriggerRef = useRef<HTMLButtonElement>(null);
  const { register, handleSubmit, reset, watch, setValue, setError, clearErrors, formState: { errors } } = useForm<
    CreateProjectFormInput,
    unknown,
    CreateProjectFormData
  >({
    resolver: zodResolver(createProjectSchema),
    defaultValues: FORM_DEFAULTS,
  });
  // 프로젝트 유형 — TEAM(팀 공유, 키 입력) | PERSONAL(개인 전용, 키 자동) | OPEN(공개 접수함, 키 입력).
  const type = watch('type');
  const sourceKey = watch('sourceKey') ?? '';
  const copyItems = watch('copyItems') ?? [];

  // dialog가 열릴 때 폼 상태 초기화 — 닫혀있는 동안 react-hook-form 상태가 유지되므로 재열기 시 reset 필요.
  useEffect(() => {
    if (!open) return;
    reset(FORM_DEFAULTS);
  }, [open, reset]);

  // 양식은 첫 페인트 뒤에 그린다(WP-2761) — 「+ 새 프로젝트」 클릭 처리 안에서 폼·입력칸을 한꺼번에 마운트하면 목록이 긴 화면에서 창이 늦게 뜬다.
  // 제목·닫기만 먼저 보이고 두 프레임(길어야 200ms) 안에 양식이 붙는다. 닫을 때는 `useMountAfterPaint` 가 true 를 유지해 닫힘 애니메이션 동안 양식이 사라지지 않는다.
  // Radix 는 열릴 때 첫 포커스 가능 요소(양식이 아직 없어 닫기 단추나 창 자체)로 포커스를 주므로, 양식이 붙는 순간 첫 칸으로 옮겨 열자마자 키보드로 쓸 수 있게 한다.
  // 다만 포커스가 아직 Radix 가 준 자리(창 자체·닫기 단추·본문)일 때만 옮긴다 — 그 밖(이미 양식 안이거나 창 밖)에 있는 포커스는 사용자·다른 UI 가 옮긴 것이라 끌어오지 않는다.
  const fieldsReady = useMountAfterPaint(open);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!open || !fieldsReady) return;
    const form = formRef.current;
    if (!form) return;
    const active = document.activeElement;
    const content = form.closest('[data-slot="dialog-content"]');
    const radixGiven =
      !active || active === document.body || active === content ||
      (content?.contains(active) === true && active.matches('[data-slot="dialog-close"]'));
    if (!radixGiven) return;
    form.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }, [open, fieldsReady]);

  // 원본을 바꾸면 가져올 항목을 8개 모두 켠 채로 다시 시작하고(없음이면 비운다), 이전 오류를 지운다.
  const onSourceChange = (key: string) => {
    setValue('sourceKey', key);
    setValue('copyItems', key ? PROJECT_COPY_ITEMS.map((i) => i.value) : []);
    clearErrors(['sourceKey', 'copyItems']);
  };

  // 검증 실패 — 가져올 항목 오류(copyItems)는 등록된 입력이 아니라 RHF 가 포커스를 못 옮긴다. 다른 칸 오류가 없을 때(그 칸이 먼저 포커스를 받는다) 체크 목록 첫 칸으로 옮긴다.
  const onInvalid = (errs: typeof errors) => {
    if (!errs.copyItems || errs.key || errs.name || errs.description) return;
    formRef.current?.querySelector<HTMLElement>(`#project-copy-item-${PROJECT_COPY_ITEMS[0].value}`)?.focus();
  };

  const onSubmit = async (data: CreateProjectFormData) => {
    try {
      // PERSONAL 은 key 를 보내지 않는다(서버가 자동 생성)·원본도 쓰지 않는다. TEAM·OPEN 은 key 포함.
      // 스키마의 copyItems 는 default([]) 라 늘 들어 있다 — 원본을 안 골랐으면 sourceKey·copyItems 를 둘 다 빼야 하므로 data 를 펼치지 않고 명시해 만든다.
      const payload =
        data.type === 'PERSONAL'
          ? { name: data.name, description: data.description, type: 'PERSONAL' as const }
          : {
              type: data.type,
              key: data.key,
              name: data.name,
              description: data.description,
              ...(data.sourceKey ? { sourceKey: data.sourceKey, copyItems: data.copyItems } : {}),
            };
      await create.mutateAsync(payload);
      toast.success('프로젝트를 생성했습니다');
      reset();
      onOpenChange(false);
    } catch (e) {
      // key 충돌(409 — 쓰는 key·삭제된 프로젝트가 쓰던 key, WP-692)은 key 칸 아래에 보인다. 토스트는 열린 창의 배경 뒤로 가려 이유를 못 읽는다.
      // 서버 문구가 비면 쓰는 기본 문구도 같은 폼의 라벨(「프로젝트 키 (예: WP)」)과 같은 표기로 쓴다 — 영문 key 표기가 남아 한 화면에서 언어가 갈린다(WP-2944 리뷰 후속).
      if (data.type !== 'PERSONAL' && isAxiosError(e) && e.response?.status === 409) {
        setError('key', { message: extractApiError(e, '이미 사용 중인 프로젝트 키입니다') }, { shouldFocus: true });
        return;
      }
      // 원본을 서버가 거절(404 없음/403 권한 없음)하면 원본 칸 아래에 사유를 보이고 포커스를 칸으로 옮긴다 — 창은 열어 둬 다른 원본을 바로 고를 수 있다.
      if (
        data.type !== 'PERSONAL' && isAxiosError(e) &&
        (e.response?.status === 404 || e.response?.status === 403) &&
        e.response.data?.errors?.sourceKey
      ) {
        setError('sourceKey', { message: extractApiError(e, '원본 프로젝트를 찾을 수 없습니다') });
        copySourceTriggerRef.current?.focus();
        return;
      }
      handleApiError(e, '프로젝트 생성에 실패했습니다');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>새 프로젝트</DialogTitle><DialogDescription className="sr-only">새 프로젝트</DialogDescription></DialogHeader>
        {fieldsReady && (
        <form ref={formRef} onSubmit={handleSubmit(onSubmit, onInvalid)} className="space-y-4">
          <div className="space-y-1">
            <span className="text-sm font-medium">유형</span>
            {/* 유형 토글 — TEAM(팀 공유) | PERSONAL(개인 전용) | OPEN(공개 접수함). MemberSearchPopover 필터와 같은 모양.
                하나만 고르는 폼 값이라 탭(role=tab)이 아니라 눌림 토글 묶음으로 알린다 — 패널 없는 탭은 화면이 바뀌는 것으로 오해된다(WP-855). */}
            <div className="flex gap-1" role="group" aria-label="프로젝트 유형" data-testid="project-type-toggle">
              {(['TEAM', 'PERSONAL', 'OPEN'] as const).map((t) => (
                <Button
                  key={t}
                  type="button"
                  size="sm"
                  variant={type === t ? 'default' : 'ghost'}
                  onClick={() => {
                    setValue('type', t);
                    // 개인으로 바꾸면 고른 원본·항목도 비운다 — 팀·공개로 돌아와도 「가져오지 않음」에서 다시 시작한다.
                    if (t === 'PERSONAL') onSourceChange('');
                  }}
                  aria-pressed={type === t}
                  data-testid={`project-type-${t}`}
                >
                  {t === 'TEAM' ? '팀' : t === 'PERSONAL' ? '개인' : '공개'}
                </Button>
              ))}
            </div>
          </div>
          {/* key 는 TEAM·OPEN 모두 필요(공유 프로젝트). PERSONAL 만 서버 자동 생성. */}
          {(type === 'TEAM' || type === 'OPEN') && (
            // 공용 FormField — 오류가 있으면 입력에 aria-invalid·aria-describedby 를 잇고 오류를 role=alert 로 알린다(WP-466, 새 이슈 다이얼로그와 같은 패턴).
            <FormField label="프로젝트 키 (예: WP)" htmlFor="project-key" required error={errors.key?.message}>
              <Input id="project-key" {...register('key')} placeholder="WP" />
            </FormField>
          )}
          <FormField label="이름" htmlFor="project-name" required error={errors.name?.message}>
            <Input id="project-name" {...register('name')} />
          </FormField>
          <FormField label="설명" htmlFor="project-desc" error={errors.description?.message}>
            <Textarea id="project-desc" {...register('description')} />
          </FormField>
          {/* 설정 가져오기 — 팀·공개 유형에서 고를 원본이 있을 때만 보인다(개인은 가져오지 않는다). 원본을 고르면 모든 항목을 켠 채 시작한다. 설명 아래, 버튼 위에 둔다.
              이미 원본을 골랐으면 목록이 새로 와 그 원본이 빠져도(다른 창에서 지움 등) 칸을 남긴다 — 보내는 값이 화면에서 사라지면 서버 404 오류를 보일 자리도 없다. */}
          {type !== 'PERSONAL' && (sources.length > 0 || sourceKey !== '') && (
            <ProjectCreateCopySettings
              sources={sources}
              sourceKey={sourceKey}
              onSourceChange={onSourceChange}
              copyItems={copyItems}
              onCopyItemsChange={(items) => { setValue('copyItems', items); clearErrors('copyItems'); }}
              sourceError={errors.sourceKey?.message}
              itemsError={errors.copyItems?.message}
              triggerRef={copySourceTriggerRef}
            />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>취소</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? '생성 중…' : '생성'}</Button>
          </DialogFooter>
        </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
