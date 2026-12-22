import { Loader2 } from 'lucide-react';

/**
 * 인증·권한 확인을 기다리는 동안의 전체 화면(WP-3204).
 * 왜 글자 없이: 「Loading...」 같은 글자는 브라우저가 LCP 후보로 잡아, 실제 콘텐츠가 그려지기 전의 대기 글자가 LCP 시각이 된다.
 * 회전 아이콘만 그리고 스크린리더용 문구는 sr-only 로 둔다(보이는 글자 없음). role="status" 가 이미 polite 알림 영역이라 aria-live 는 따로 두지 않는다.
 */
export function AuthPendingScreen() {
  return (
    <div
      role="status"
      className="flex min-h-screen items-center justify-center"
      data-testid="auth-pending"
    >
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">불러오는 중</span>
    </div>
  );
}
