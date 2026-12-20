// 프로젝트 멤버 역할 글자·고르기 목록 (WP-3066) — 화면마다 흩어진 「소유자/멤버」 삼항을 한 곳으로 모은다.
import type { ProjectMemberRole } from '../types/project'
import type { UserKind } from '../types/user'

/** 역할 한국어 글자 — 설정·멤버 목록·홈 위젯이 같은 문구를 쓴다. */
export function projectRoleLabel(role: ProjectMemberRole): string {
  switch (role) {
    case 'OWNER':
      return '소유자'
    case 'VIEWER':
      return '보기 전용'
    default:
      return '멤버'
  }
}

/** 역할 고르기 선택지 — 보기 전용은 사람만(AI 는 서버가 400 으로 거부하므로 보여 주지 않는다). */
export function roleOptionsFor(kind: UserKind): ProjectMemberRole[] {
  return kind === 'AGENT' ? ['MEMBER', 'OWNER'] : ['MEMBER', 'VIEWER', 'OWNER']
}
