// 메일 화면의 불러오기 실패 안내(LoadErrorState)에 서버 사유와 해결 경로를 붙이는 도우미(WP-2578).
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { extractApiErrorCode } from '@/lib/api-error'
import { useFailureKindWithoutData } from '@/lib/queryFailure'

/** 자격증명 오류의 해결 경로 단추 — 상태가 없어 모듈에 한 번만 만든다. */
const SETTINGS_ACTION = (
  <Button asChild size="sm">
    <Link to="/settings/mail">메일 계정 설정</Link>
  </Button>
)

/**
 * LoadErrorState 에 펼쳐 넘길 props — 항상 error(서버 사유 표시용)를 싣고,
 * 저장된 비밀번호·Microsoft 365 토큰을 읽지 못한 오류(MAIL_CREDENTIAL_UNREADABLE)면 「메일 계정 설정」 단추를 action 으로 더한다.
 * 다시 시도로는 풀리지 않고 비밀번호를 다시 입력하거나 계정을 다시 연결해야 하므로 해결 경로를 주된 행동(기본 variant)으로 둔다.
 *
 * 데이터 없이 실패한 쿼리를 다시 부르면 TanStack Query 가 error 를 비워 서버 사유와 단추가 다시 실패할 때까지 사라지므로
 * (WP-1937 과 같은 이유), 같은 key 로 마지막 실패 오류를 이어 쓴다. 훅이므로 조기 return 앞(컴포넌트 최상위)에서 부른다.
 */
export function useMailLoadErrorProps(
  q: Parameters<typeof useFailureKindWithoutData>[0],
  key: unknown,
): { error: unknown; action?: ReactNode } {
  const error = useFailureKindWithoutData(q, key, (e) => e) ?? q.error
  return { error, action: extractApiErrorCode(error) === 'MAIL_CREDENTIAL_UNREADABLE' ? SETTINGS_ACTION : undefined }
}
