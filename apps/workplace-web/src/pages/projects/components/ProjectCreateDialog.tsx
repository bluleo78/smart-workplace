import { zodResolver } from '@hookform/resolvers/zod';
import { isAxiosError } from 'axios';
import { useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FOCUSABLE } from '@/hooks/useDialogFocusRestore';
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint';

import { useCreateProject } from '../../../hooks/queries/useProjects';
import { extractApiError, handleApiError } from '../../../lib/api-error';
import {
  type CreateProjectFormData,
  type CreateProjectFormInput,
  createProjectSchema,
} from '../../../lib/validations/project';

// 새 프로젝트 생성 모달. 성공 시 부모(목록 페이지)가 닫고 invalidate 처리.
export function ProjectCreateDialog({
  open, onOpenChange,
}: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const create = useCreateProject();
  const { register, handleSubmit, reset, watch, setValue, setError, formState: { errors } } = useForm<
    CreateProjectFormInput,
    unknown,
    CreateProjectFormData
  >({
    resolver: zodResolver(createProjectSchema),
    defaultValues: { type: 'TEAM' },
  });
  // 프로젝트 유형 — TEAM(팀 공유, 키 입력) | PERSONAL(개인 전용, 키 자동) | OPEN(공개 접수함, 키 입력).
  const type = watch('type');

  // dialog가 열릴 때 폼 상태 초기화 — 닫혀있는 동안 react-hook-form 상태가 유지되므로 재열기 시 reset 필요.
  useEffect(() => {
    if (!open) return;
    reset({ type: 'TEAM' });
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

  const onSubmit = async (data: CreateProjectFormData) => {
    try {
      // PERSONAL 은 key 를 보내지 않는다(서버가 자동 생성). TEAM·OPEN 은 key 포함.
      const payload =
        data.type === 'PERSONAL'
          ? { name: data.name, description: data.description, type: 'PERSONAL' as const }
          : data;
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
      handleApiError(e, '프로젝트 생성에 실패했습니다');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>새 프로젝트</DialogTitle><DialogDescription className="sr-only">새 프로젝트</DialogDescription></DialogHeader>
        {fieldsReady && (
        <form ref={formRef} onSubmit={handleSubmit(onSubmit)} className="space-y-4">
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
                  onClick={() => setValue('type', t)}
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
