// 프로젝트 화면의 권한 판정 — 서버 플래그(viewerIsMember)와 프로젝트 유형으로 UI 노출을 정한다.
import type { MemberResponse, ProjectResponse } from '../types/project'
import type { SavedViewResponse } from '../types/savedView'

/**
 * 이 프로젝트에서 이슈를 만들 수 있는가 — OPEN 프로젝트는 테넌트 전원(비멤버 reporter 포함), TEAM 등은 멤버만.
 * viewerIsMember 는 서버 플래그 — 클라이언트에서 재파생하지 않는다. 프로젝트를 아직 못 불러왔으면 false.
 */
export function canCreateIssueIn(project: Pick<ProjectResponse, 'type' | 'viewerIsMember'> | undefined): boolean {
  if (!project) return false
  return project.type === 'OPEN' || canEditIssuesIn(project)
}

/**
 * 이 프로젝트의 이슈를 바꿀 수 있는가(WP-3066) — 서버 플래그 viewerIsMember 하나로 판정한다.
 * 보기 전용(VIEWER) 멤버는 서버가 false 를 내리므로 보드 드래그·행 메뉴·타임라인 편집이 함께 잠긴다. 프로젝트 미로드면 false.
 */
export function canEditIssuesIn(project: Pick<ProjectResponse, 'viewerIsMember'> | undefined): boolean {
  return project?.viewerIsMember ?? false
}

/**
 * 보기 전용 멤버로 보고 있는가(WP-3066) — 접수함(OPEN)이 아닌 프로젝트에서 viewerRole 이 VIEWER 일 때만.
 * OPEN 의 VIEWER 는 기존 「멤버만」 문구를 그대로 쓴다. 프로젝트 응답의 viewerRole 은 ADMIN 우회가 없는 멤버 행 역할이라
 * 회사 ADMIN 도 VIEWER 행이 있으면 true 다 — 보기 전용 문구는 서버가 해당 동작을 잠갔을 때(viewerCan*=false·canPost=false)만 쓰므로 ADMIN 에게는 보이지 않아 무해하다.
 */
export function isViewerOnly(project: Pick<ProjectResponse, 'type' | 'viewerRole'> | undefined): boolean {
  return project != null && project.type !== 'OPEN' && project.viewerRole === 'VIEWER'
}

/** 보기 전용 잠금 문구(WP-3066) — 잠김 표시·팝오버·댓글 안내·챗 안내가 같은 글을 쓴다. */
export const viewerLockCopy = {
  hint: '보기 전용',
  notice: '보기 전용 멤버는 이슈를 바꿀 수 없습니다.',
  comment: '보기 전용 멤버는 댓글을 달 수 없습니다',
  chat: '보기 전용 멤버는 이 대화에 글을 쓸 수 없습니다.',
} as const

/**
 * 메일 할 일을 담을 수 있는 프로젝트인가 — 실제 멤버 역할(viewerRole, 부서 멤버 포함)이 있어야 한다. viewerIsMember 는 ADMIN 우회가 있어 쓰지 않는다.
 * 보기 전용(VIEWER)은 이슈를 만들 수 없어 뺀다(WP-3066). viewerRole 을 모르는(undefined) 옛 응답은 viewerIsMember 로 본다.
 */
export function canHoldMailTodo(p: Pick<ProjectResponse, 'viewerRole' | 'viewerIsMember'>): boolean {
  return p.viewerRole !== undefined ? p.viewerRole != null && p.viewerRole !== 'VIEWER' : p.viewerIsMember
}

/**
 * 이 프로젝트에 접수만 할 수 있는가(WP-477) — OPEN 프로젝트의 비멤버는 제목·본문만 보내고, 우선순위·일정·담당자·유형·부모는 처리팀이 정한다
 * (서버가 기본값이 아닌 값을 403 으로 거부). 프로젝트를 아직 못 불러왔으면 false.
 */
export function isIntakeOnly(project: Pick<ProjectResponse, 'type' | 'viewerIsMember'> | undefined): boolean {
  return project?.type === 'OPEN' && !project.viewerIsMember
}

/**
 * userId 가 이 프로젝트의 OWNER 인가 — 설정 화면·이슈 상세(첨부 삭제)·행 메뉴가 같은 판정을 쓴다. 백엔드 가드가 최종 검증.
 * 멤버 목록 미로드(undefined)·비로그인(userId 없음)이면 false.
 */
export function isProjectOwner(
  members: readonly Pick<MemberResponse, 'userId' | 'role'>[] | undefined,
  userId: number | undefined,
): boolean {
  if (userId == null) return false
  return members?.some((m) => m.userId === userId && m.role === 'OWNER') ?? false
}

/**
 * 프로젝트 기본 정보 저장·멤버 관리·삭제를 할 수 있는가(WP-479) — 서버 assertWithRole(OWNER) 와 같은 규칙: OWNER, 또는 개인 프로젝트가
 * 아닌 곳의 ADMIN. 예전엔 MEMBER 에게도 이 조작이 활성으로 보여 눌러야 403 「권한이 부족합니다: OWNER 필요」가 떴다.
 */
export function canManageProject(isOwner: boolean, isAdmin: boolean, isPersonal: boolean): boolean {
  return isOwner || (isAdmin && !isPersonal)
}

/**
 * 저장된 뷰를 지울 수 있는가(WP-655) — 서버 SavedViewService.delete 와 같은 규칙: 내 뷰, 또는 공유(SHARED) 뷰면 프로젝트를 관리할 수
 * 있는 사람(canManageProject — OWNER·ADMIN)이 모더레이션으로 지운다. 수정·고정은 이 판정과 무관하게 내 뷰만.
 */
export function canDeleteSavedView(
  view: Pick<SavedViewResponse, 'mine' | 'visibility'>,
  canManage: boolean,
): boolean {
  return view.mine || (view.visibility === 'SHARED' && canManage)
}

/**
 * 이슈 상세에서 워크플로 필드(유형·상태·우선순위·담당자·일정 등)가 막혔을 때 보여 줄 안내(WP-503) — 막히지 않았으면 null.
 * 왜: 비활성 필드가 흐리게만 보여 OPEN 비멤버가 「기능이 없다」고 받아들였다(VOC WPV-8). 저장 중 잠깐 막히는 경우는 권한이 아니므로
 * 서버 플래그(viewerCanEditWorkflow)만 본다. 코멘트를 쓸 수 있으면(내용 편집 권한 = 코멘트 권한) 바꿀 방법도 함께 알려 준다.
 */
export function workflowLockedNotice(canEditWorkflow: boolean, canEditContent: boolean): string | null {
  if (canEditWorkflow) return null
  // 막히는 건 유형·상태뿐 아니라 담당자·라벨·의존성·커스텀 필드까지라 「속성」으로 묶어 말한다.
  const base = '이슈 속성(유형·상태·일정 등)은 프로젝트 멤버만 바꿀 수 있습니다.'
  return canEditContent ? `${base} 바꿔야 하면 코멘트로 알려 주세요.` : base
}

/**
 * 프로젝트를 고르는 새 이슈 창(WP-1768, 사람 카드 「일 맡기기」)에서 고를 수 있는 프로젝트 — 내가 멤버인 팀 프로젝트만.
 * 개인 프로젝트는 AI 에게 맡길 곳이 아니다. 멤버만 고르므로 접수 전용(OPEN 비멤버)은 따로 거를 필요 없이 함께 빠진다. 서버 순서를 그대로 둔다(첫 항목이 처음 값).
 */
export function selectableCreateProjects<P extends Pick<ProjectResponse, 'type' | 'viewerIsMember'>>(projects: readonly P[] | undefined): P[] {
  return (projects ?? []).filter((p) => p.type !== 'PERSONAL' && p.viewerIsMember)
}

// 원본 후보 이름순 정렬용 — 비교마다 localeCompare(…, 'ko') 로 비교기를 새로 만들지 않게 한 번만 만든다(ProjectListPage 와 같은 방식, WP-2761).
const nameCollator = new Intl.Collator('ko')

/**
 * 새 프로젝트 창의 「설정 가져오기」에서 원본으로 고를 수 있는 프로젝트(WP-2976) — 개인 프로젝트는 뺀다.
 * 멤버인 프로젝트는 모두, 비멤버 프로젝트는 ADMIN 일 때만(서버 복사 권한과 같은 규칙). 이름 한국어 순으로 정렬해 돌려준다.
 */
export function copySourceProjects<P extends Pick<ProjectResponse, 'type' | 'viewerIsMember' | 'name'>>(
  projects: readonly P[] | undefined,
  isAdmin: boolean,
): P[] {
  return (projects ?? [])
    .filter((p) => p.type !== 'PERSONAL' && (p.viewerIsMember || isAdmin))
    .sort((a, b) => nameCollator.compare(a.name, b.name))
}
