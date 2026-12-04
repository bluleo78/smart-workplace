import { toast } from 'sonner';

import { BusySwitch } from '@/components/BusySwitch';
import { Label } from '@/components/ui/label';
import { cn, eulReul } from '@/lib/utils';

import { useProjectDevSync, useUpdateProjectDevSync } from '../../../hooks/queries/useProjectDevSync';
import { handleApiError } from '../../../lib/api-error';
import { formatDateTimeMinute } from '../../../lib/formatters';
import type { ProjectResponse } from '../../../types/project';
import type { UpdateProjectDevSyncRequest } from '../../../types/projectDevSync';

interface ProjectDevSyncSettingsProps {
  project: ProjectResponse;
  /** 변경 권한(저장소 주소와 같은 규칙 — 소유자·관리자). 없으면 스위치를 막고 상태만 보인다. */
  canManage: boolean;
}

/**
 * 프로젝트 설정 「GitLab 연동」(WP-2343) — 이슈 자동 연결·상태 자동 변경 스위치와 마지막 조회 상태.
 * 저장소 폼 아래에 끼우는 영역이라 GitLab 으로 연결된 프로젝트에서만 그리고, 불러오는 중이거나 조회에 실패하면 아무것도 그리지 않는다
 * (저장소 폼은 이 영역과 무관하게 동작해야 한다). 스위치는 누르면 바로 저장한다 — 저장 단추 없음, 낙관 갱신 없음:
 * 저장 중에는 스위치를 잠가 연타를 막고, 실패하면 토스트를 띄우며 서버 값이 그대로 남는다.
 */
export function ProjectDevSyncSettings({ project, canManage }: ProjectDevSyncSettingsProps) {
  const { data } = useProjectDevSync(project.key);
  const update = useUpdateProjectDevSync(project.key);

  if (!data?.connected) return null;

  // 저장 성공은 토스트로 알린다(다른 설정 저장과 같은 방식) — 어느 설정을 켜고 껐는지 이름과 함께.
  function save(label: string, checked: boolean, body: UpdateProjectDevSyncRequest): void {
    update.mutate(body, {
      onSuccess: () => toast.success(`${label}${eulReul(label)} ${checked ? '켰습니다' : '껐습니다'}`),
      onError: (e) => handleApiError(e, '저장에 실패했습니다'),
    });
  }

  // 조회 상태 줄 — 실패면 마지막 시도 시각(없으면 마지막 성공 시각)과 이유를 경고색으로, 성공이면 성공 시각, 둘 다 없으면 안내.
  const failed = !!data.lastError;
  let statusText: string;
  if (failed) {
    statusText = `마지막 조회 실패 ${formatDateTimeMinute(data.lastAttemptAt ?? data.lastSyncedAt)} — ${data.lastError}`;
  } else if (data.lastSyncedAt) {
    statusText = `마지막 조회 ${formatDateTimeMinute(data.lastSyncedAt)}`;
  } else {
    statusText = '아직 조회하지 않았습니다';
  }

  return (
    <div data-testid="project-dev-sync" className="space-y-4 border-t pt-4">
      <h3 className="text-sm font-semibold">GitLab 연동</h3>
      <SettingSwitch
        id="settings-dev-auto-link"
        label="이슈 자동 연결"
        description="끄면 GitLab 조회를 멈춥니다. 이미 연결된 항목은 그대로 남습니다."
        checked={data.autoLink}
        busy={update.isPending}
        disabled={!canManage}
        onCheckedChange={(checked) => save('이슈 자동 연결', checked, { autoLink: checked })}
      />
      <SettingSwitch
        id="settings-dev-auto-status"
        label="상태 자동 변경"
        description="켜 둔 뒤 새로 열리거나 다시 열린 MR 의 할 일 이슈만 진행 중으로 바꿉니다. 머지돼도 완료로 바꾸지 않습니다. 저장소를 처음 연결하거나 주소를 바꾼 직후, 「이슈 자동 연결」을 다시 켠 직후의 첫 조회에서는 열려 있던 MR 의 이슈도 바꾸지 않습니다."
        checked={data.autoStatus}
        busy={update.isPending}
        disabled={!canManage}
        onCheckedChange={(checked) => save('상태 자동 변경', checked, { autoStatus: checked })}
      />
      <p data-testid="project-dev-sync-status" className={cn('text-sm', failed ? 'text-destructive' : 'text-muted-foreground')}>
        {statusText}
      </p>
    </div>
  );
}

interface SettingSwitchProps {
  id: string;
  label: string;
  /** 스위치 아래 보조 설명. */
  description: string;
  checked: boolean;
  busy: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** 스위치 + 라벨 + 설명 한 묶음 — 영역 안의 두 설정이 같은 모양을 공유한다. */
function SettingSwitch({ id, label, description, checked, busy, disabled, onCheckedChange }: SettingSwitchProps) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-3">
        <BusySwitch id={id} checked={checked} busy={busy} disabled={disabled} onCheckedChange={onCheckedChange} />
        <Label htmlFor={id}>{label}</Label>
      </div>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
