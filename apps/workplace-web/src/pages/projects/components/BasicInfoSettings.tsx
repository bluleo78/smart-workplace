import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { settingsFieldClass, SettingsSection } from '@/components/layout/SettingsSection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { busyPrimaryProps, lockedFieldProps, preventHeldEnter } from '@/lib/busyControl';
import { cn } from '@/lib/utils';

import { useUpdateProject } from '../../../hooks/queries/useProjects';
import { handleApiError } from '../../../lib/api-error';
import { type UpdateProjectFormData, updateProjectSchema } from '../../../lib/validations/project';
import type { ProjectResponse } from '../../../types/project';
import { useSavedSettingsForm } from '../hooks/useSavedSettingsForm';

interface BasicInfoSettingsProps {
  project: ProjectResponse;
  /** 프로젝트 소유자·관리자(개인 프로젝트는 소유자)만 저장할 수 있다. */
  canManage: boolean;
}

/** 서버의 프로젝트에서 기본 정보 폼의 값(이름·설명)을 꺼낸다. */
const toBasicValues = (p: ProjectResponse) => ({ name: p.name, description: p.description ?? '' });

/** 프로젝트 설정 「기본 정보」 — 이름·설명을 고친다. 프로젝트마다 새로 띄운다(key). */
export function BasicInfoSettings({ project, canManage }: BasicInfoSettingsProps) {
  const update = useUpdateProject(project.key);
  const form = useForm<UpdateProjectFormData>({ resolver: zodResolver(updateProjectSchema) });
  const { register, formState: { errors } } = form;

  // 다른 섹션(연결된 저장소, WP-1011)을 저장해 프로젝트를 다시 받아도 이름·설명이 그대로면 쓰던 입력을 지우지 않는다.
  const onFormSubmit = useSavedSettingsForm(form, toBasicValues(project), async (data) => {
    try {
      const saved = await update.mutateAsync(data);
      toast.success('프로젝트 정보를 저장했습니다');
      return toBasicValues(saved);
    } catch (e) {
      handleApiError(e, '저장에 실패했습니다');
    }
  });

  const saving = update.isPending;

  return (
    <SettingsSection data-help="project-settings.basic" title="기본 정보" description="프로젝트 목록과 상단에 보이는 이름과 설명입니다.">
      <form onSubmit={onFormSubmit} className="space-y-4">
        {/* OWNER 가 아니면 읽기 전용(WP-479) — 저장을 눌러야 403 이 나던 것을 미리 알린다. */}
        {!canManage && (
          <p className="text-sm text-muted-foreground" data-testid="project-settings-readonly">
            기본 정보·멤버·삭제는 프로젝트 소유자만 바꿀 수 있습니다.
          </p>
        )}
        <div className={cn('space-y-1', settingsFieldClass)}>
          <label className="text-sm font-medium" htmlFor="settings-name">이름</label>
          <Input
            id="settings-name"
            aria-invalid={!!errors.name || undefined}
            aria-describedby={errors.name ? 'settings-name-error' : undefined}
            {...register('name')}
            // 저장하는 동안 쓴 글은 저장되지 않고 저장된 값으로 덮이므로 칸을 잠근다(WP-3590).
            {...lockedFieldProps(saving)}
            // Enter 를 누르고 있으면 저장이 끝날 때마다 다시 보낸다 — 반복 입력을 막는다.
            onKeyDown={preventHeldEnter}
            disabled={!canManage}
          />
          {errors.name && (
            <p id="settings-name-error" role="alert" className="text-sm text-destructive">
              {errors.name.message}
            </p>
          )}
        </div>
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="settings-desc">설명</label>
          <Textarea
            id="settings-desc"
            aria-invalid={!!errors.description || undefined}
            aria-describedby={errors.description ? 'settings-desc-error' : undefined}
            {...register('description')}
            {...lockedFieldProps(saving)}
            rows={4}
            disabled={!canManage}
          />
          {/* 2000자 초과 등 검증 실패를 그리지 않으면 저장을 눌러도 요청도 안내도 없어 저장된 줄 안다(WP-929). */}
          {errors.description && (
            <p id="settings-desc-error" role="alert" className="text-sm text-destructive">
              {errors.description.message}
            </p>
          )}
        </div>
        {canManage && (
          <Button type="submit" {...busyPrimaryProps(saving)}>{saving ? '저장 중…' : '저장'}</Button>
        )}
      </form>
    </SettingsSection>
  );
}
