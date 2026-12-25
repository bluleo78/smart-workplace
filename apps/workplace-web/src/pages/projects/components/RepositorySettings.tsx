import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { settingsFieldClass, SettingsSection } from '@/components/layout/SettingsSection';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { busyPrimaryProps, lockedFieldProps, preventHeldEnter } from '@/lib/busyControl';
import { cn } from '@/lib/utils';

import { projectDevSyncKey } from '../../../hooks/queries/useProjectDevSync';
import { useUpdateProject } from '../../../hooks/queries/useProjects';
import { handleApiError } from '../../../lib/api-error';
import { type ProjectRepositoryFormData, projectRepositorySchema } from '../../../lib/validations/project';
import type { ProjectResponse } from '../../../types/project';
import { useSavedSettingsForm } from '../hooks/useSavedSettingsForm';
import { ProjectDevSyncSettings } from './ProjectDevSyncSettings';

interface RepositorySettingsProps {
  project: ProjectResponse;
  /** 저장 권한(기본 정보와 같은 규칙 — 소유자·관리자). 없으면 읽기 전용. */
  canManage: boolean;
}

/** 서버의 프로젝트에서 저장소 폼의 값(주소·브랜치)을 꺼낸다. */
const toRepositoryValues = (p: ProjectResponse) => ({
  repositoryUrl: p.repositoryUrl ?? '',
  repositoryBranch: p.repositoryBranch ?? '',
});

/**
 * 프로젝트 설정 「연결된 저장소」(WP-1011) — AI 가 이 프로젝트의 이슈를 처리할 때 clone 해 쓰는 코드 저장소 주소와 기본 브랜치.
 * 외부 AI 를 띄우는 스킬(start-agent)이 이 칸이 있는 프로젝트만 맡는다. 개발이 아닌 프로젝트는 비워 둔다. 빈 값으로 저장하면 지운다.
 */
export function RepositorySettings({ project, canManage }: RepositorySettingsProps) {
  const update = useUpdateProject(project.key);
  const queryClient = useQueryClient();
  const form = useForm<ProjectRepositoryFormData>({ resolver: zodResolver(projectRepositorySchema) });
  const { register, formState: { errors, isDirty } } = form;

  const submitForm = useSavedSettingsForm(form, toRepositoryValues(project), async (data) => {
    try {
      // 주소를 지우면 브랜치도 지운다(서버와 같은 규칙) — 옛 브랜치가 다음 연결에 따라붙지 않게.
      const payload = data.repositoryUrl ? data : { repositoryUrl: '', repositoryBranch: '' };
      const saved = await update.mutateAsync(payload);
      // 저장소 주소가 바뀌면 GitLab 연결 여부(아래 「GitLab 연동」 영역)도 바뀐다 — 30초 신선 시간 동안 옛 조회가 남지 않게 바로 다시 읽는다.
      void queryClient.invalidateQueries({ queryKey: projectDevSyncKey(project.key) });
      toast.success(data.repositoryUrl ? '연결된 저장소를 저장했습니다' : '저장소 연결을 지웠습니다');
      return toRepositoryValues(saved);
    } catch (e) {
      handleApiError(e, '저장에 실패했습니다');
    }
  });

  // 바뀐 것이 없으면 제출을 무시한다(WP-3590) — 단추를 disabled 로 끄면 저장을 누른 초점이 body 로 떨어져 끄지 않는다.
  const onFormSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (isDirty) void submitForm(e);
    else e.preventDefault();
  };

  const saving = update.isPending;

  return (
    <SettingsSection
      data-help="project-settings.repo"
      title="연결된 저장소"
      description="AI가 이 프로젝트의 이슈를 처리할 때 쓰는 코드 저장소입니다. 개발 프로젝트가 아니면 비워 두세요."
      data-testid="project-repository"
    >
      <form onSubmit={onFormSubmit} className="space-y-4">
        {/* 주소는 긴 값이라 폭 상한(settingsFieldClass)을 두지 않는다(WP-397). */}
        <FormField label="저장소 주소" htmlFor="settings-repo-url" error={errors.repositoryUrl?.message}>
          <Input
            id="settings-repo-url"
            placeholder="https://github.com/조직/저장소.git"
            {...register('repositoryUrl')}
            {...lockedFieldProps(saving)}
            onKeyDown={preventHeldEnter}
            disabled={!canManage}
          />
        </FormField>
        <div className={cn('space-y-1', settingsFieldClass)}>
          {/* FormField 는 오류가 있을 때만 aria-describedby 를 오류로 바꾼다 — 평소엔 아래 안내 문구를 가리킨다. */}
          <FormField label="기본 브랜치" htmlFor="settings-repo-branch" error={errors.repositoryBranch?.message}>
            <Input
              id="settings-repo-branch"
              placeholder="비워 두면 저장소의 기본 브랜치"
              aria-describedby="settings-repo-branch-hint"
              {...register('repositoryBranch')}
              {...lockedFieldProps(saving)}
              onKeyDown={preventHeldEnter}
              disabled={!canManage}
            />
          </FormField>
          {!errors.repositoryBranch && (
            <p id="settings-repo-branch-hint" className="text-sm text-muted-foreground">
              AI가 작업 브랜치를 만들고 PR 을 올리는 기준입니다.
            </p>
          )}
        </div>
        {canManage && (
          // 바뀐 것이 없을 때도 저장 중처럼 aria-disabled 로만 알린다 — 저장이 끝나면 바로 이 상태가 된다.
          <Button type="submit" {...busyPrimaryProps(saving, !isDirty)}>
            {saving ? '저장 중…' : '저장'}
          </Button>
        )}
      </form>
      {/* GitLab 로 연결된 프로젝트만 — 자동 연결·상태 자동 변경 설정과 조회 상태(WP-2343). */}
      <ProjectDevSyncSettings project={project} canManage={canManage} />
    </SettingsSection>
  );
}
