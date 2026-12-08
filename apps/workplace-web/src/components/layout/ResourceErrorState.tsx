import type { LucideIcon } from 'lucide-react';

import { useRegisterMobileResourceErrorHeading } from '@/components/mobile/MobileResourceErrorHeadingContext';
import { Button } from '@/components/ui/button';

/**
 * 액션 단추 — 이름과 동작은 늘 함께 준다(한쪽만 빠뜨리면 타입 오류). 갈 곳이 없으면(예: 채널 서랍 안의 드라이브, WP-2569)
 * 둘 다 비워 단추를 그리지 않는다.
 */
export type ResourceErrorAction =
  | { actionLabel: string; onAction: () => void }
  | { actionLabel?: undefined; onAction?: undefined };

type ResourceErrorStateProps = ResourceErrorAction & {
  /** 문맥에 맞는 아이콘 (예: 프로젝트 = FolderX, 이슈 = FileQuestion) */
  icon: LucideIcon;
  title: string;
  description: string;
  /** 액션을 이미 끝내 다시 누를 수 없을 때(예: 노트 공유 「요청함」, WP-579). */
  actionDisabled?: boolean;
  /**
   * 제목 태그 — 기본 p. 화면에 다른 제목이 없는 앱 셸 밖 화면(노트 공유 오류 등)은 'h1' 로 화면 대표 제목을 준다(WP-1429).
   * 앱 셸 안 화면은 머리띠에 이미 h1 이 있어 기본값을 그대로 둔다(h1 중복 방지).
   */
  titleAs?: 'p' | 'h1';
};

// 존재하지 않거나 접근 권한이 없는 리소스(프로젝트/이슈) 진입 시 표시하는 에러 상태.
// 전역 404 페이지(NotFoundPage)와 동일하게 아이콘+제목+설명+액션 버튼 구조를 갖추되,
// 라우트 전용이 아닌 컨텍스트(프로젝트/이슈 상세)에서 재사용할 수 있도록 액션을 파라미터화한다.
export function ResourceErrorState({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
  actionDisabled = false,
  titleAs: Title = 'p',
}: ResourceErrorStateProps) {
  useRegisterMobileResourceErrorHeading(Title === 'h1');
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center min-h-[60vh]">
      <Icon className="h-12 w-12 text-muted-foreground" />
      {/* 페이지 수준 오류라 라이브 영역 밖에서 렌더되므로 role=alert 로 화면 읽기가 자동으로 읽게 한다.
          버튼은 밖에 둬 안내가 제목+설명 두 줄로 끝나게 한다 (WP-1773). */}
      <div role="alert" className="space-y-2">
        <Title className="text-lg font-semibold">{title}</Title>
        <p className="text-sm text-muted-foreground max-w-md">{description}</p>
      </div>
      {actionLabel && onAction && (
        <Button variant="outline" onClick={onAction} disabled={actionDisabled}>
          {actionLabel}
        </Button>
      )}
    </div>
  );
}
