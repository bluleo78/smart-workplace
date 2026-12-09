import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { FormField } from '@/components/ui/form-field';
import { useClearOnFormChange } from '@/hooks/useClearOnFormChange';
import { extractApiError } from '@/lib/api-error';

import { rolesApi } from '../../api/roles';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import type { CreateRoleFormData } from '../../lib/validations/role';
import { createRoleSchema } from '../../lib/validations/role';
import type { RoleResponse } from '../../types/role';

/**
 * 「역할 추가」 단추와 역할 생성 다이얼로그(WP-2622).
 *
 * 열림·생성 오류·폼 상태를 목록 페이지가 아니라 이 컴포넌트가 든다 — 페이지가 들면 단추를 누를 때마다
 * 목록 전체(행마다 DeleteConfirmDialog 등)가 다시 그려져 행 수에 비례해 느려졌다.
 * 생성에 성공하면 토스트·닫기·폼 초기화 뒤 onCreated 로 알려 목록 갱신은 페이지가 맡는다.
 */
export function CreateRoleDialog({
  triggerRef,
  onCreated,
}: {
  /** 「역할 추가」 단추 ref — 페이지가 목록 초점 이어 주기의 대상으로 쓴다 */
  triggerRef: React.Ref<HTMLButtonElement>;
  /** 생성 성공 알림 — 응답 본문(없을 수 있음)을 넘겨 페이지가 목록에 더하고 다시 불러온다 */
  onCreated: (created: RoleResponse | undefined) => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [createError, setCreateError] = useState('');

  const form = useForm<CreateRoleFormData>({
    resolver: zodResolver(createRoleSchema),
    defaultValues: {
      name: '',
      description: '',
    },
  });
  // 입력이 바뀌면 옛 서버 오류(「이미 존재하는 역할 이름입니다」 등)를 지운다 — 클라이언트 검증이 막아 제출 함수가 불리지 않아도
  // 지금 입력과 모순된 문구가 남지 않게(WP-1558).
  useClearOnFormChange(form, () => setCreateError(''));

  // dialog가 열릴 때 폼 상태 및 에러 초기화 — 닫혀있는 동안 react-hook-form 상태가 유지되므로 재열기 시 reset 필요.
  useEffect(() => {
    if (!dialogOpen) return;
    form.reset();
    setCreateError('');
  }, [dialogOpen, form]);

  const onCreateSubmit = async (data: CreateRoleFormData) => {
    try {
      setCreateError('');
      const { data: created } = await rolesApi.createRole({
        name: data.name,
        description: data.description || undefined,
      });
      toast.success('역할이 생성되었습니다.');
      setDialogOpen(false);
      form.reset();
      onCreated(created);
    } catch (error) {
      setCreateError(extractApiError(error, '역할 생성에 실패했습니다.'));
    }
  };

  return (
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild>
        <Button ref={triggerRef}>
          <Plus className="h-4 w-4" />
          역할 추가
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>새 역할 생성</DialogTitle>
          <DialogDescription className="sr-only">새로운 사용자 역할을 생성합니다.</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(onCreateSubmit)} className="space-y-4">
          <FormField
            label="역할 이름"
            htmlFor="role-name"
            error={form.formState.errors.name?.message}
          >
            <Input
              id="role-name"
              {...form.register('name')}
            />
          </FormField>
          <FormField
            label="설명 (선택)"
            htmlFor="role-description"
            error={form.formState.errors.description?.message}
          >
            <Input
              id="role-description"
              {...form.register('description')}
            />
          </FormField>
          {createError && (
            <p role="alert" className="text-sm text-destructive">{createError}</p>
          )}
          <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? '생성 중...' : '생성'}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
