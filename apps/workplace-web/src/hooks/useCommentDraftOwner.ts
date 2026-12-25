import type { CommentDraftOwner } from '../lib/issueCommentDraft';
import { useAuth } from './useAuth';

/** 코멘트 초안 키의 주인(사용자·지금 워크스페이스) — 로그인 정보가 없으면 null(초안을 읽지도 쓰지도 않는다). */
export function useCommentDraftOwner(): CommentDraftOwner | null {
  const { user, activeTenant } = useAuth();
  return user ? { userId: user.id, tenantId: activeTenant?.tenantId ?? null } : null;
}
