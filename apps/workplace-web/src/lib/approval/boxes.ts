// 결재 함 정의(WP-3194) — 주소 슬러그 ↔ 서버 ApprovalBox ↔ 화면 문구.
import type { ApprovalBox } from '../../types/approval'

export interface BoxDef {
  slug: string
  box: ApprovalBox
  /** 함 이름 — 탭 제목·문서 경로·상태 필터에 쓴다. */
  label: string
  /** 목록 화면 제목(h1) — 「내 기안」의 상태 함만 label 과 다르다(WP-3399). */
  title: string
  emptyText: string
  /** 목록 머리 부제 — 전체 건수를 받는다. */
  subtitle: (n: number) => string
}

const def = (
  slug: string,
  box: ApprovalBox,
  label: string,
  emptyText: string,
  subtitle: (n: number) => string,
  title = label,
): BoxDef => ({ slug, box, label, title, emptyText, subtitle })

/** 「내 기안」 화면 제목 — 상태 함 넷이 함께 쓴다. */
const MY_TITLE = '내 기안'

export const BOX_DEFS: BoxDef[] = [
  def('pending', 'PENDING', '결재 대기', '결재할 문서가 없습니다', (n) => `내 차례 ${n}건`),
  def('upcoming', 'UPCOMING', '결재 예정', '결재 예정인 문서가 없습니다', (n) => `내 차례를 기다리는 ${n}건`),
  def('reference', 'REFERENCE', '참조', '참조된 문서가 없습니다', (n) => `참조 ${n}건`),
  def('done', 'DONE', '처리한 문서', '처리한 문서가 없습니다', (n) => `내가 처리한 ${n}건`),
  def('my-in-progress', 'MY_IN_PROGRESS', '진행 중', '진행 중인 기안이 없습니다', (n) => `진행 중 ${n}건`, MY_TITLE),
  def('my-approved', 'MY_APPROVED', '완료', '완료된 기안이 없습니다', (n) => `완료 ${n}건`, MY_TITLE),
  def('my-rejected', 'MY_REJECTED', '반려', '반려된 기안이 없습니다', (n) => `반려 ${n}건`, MY_TITLE),
  def('my-withdrawn', 'MY_WITHDRAWN', '회수', '회수한 기안이 없습니다', (n) => `회수 ${n}건`, MY_TITLE),
  def('my-drafts', 'MY_DRAFTS', '임시 저장', '임시 저장한 기안이 없습니다', (n) => `임시 저장 ${n}건`),
  // 내가 직접 속한 부서가 기안한 완료 문서 — 처리할 일이 아니라 열람용이다(WP-3195).
  def('department', 'DEPARTMENT', '부서 문서함', '우리 부서의 완료된 문서가 없습니다', (n) => `완료 ${n}건`),
]

/** 「내 기안」의 상태 함 — 메뉴에서는 한 항목이고 화면 위 필터로 오간다(WP-3399). 순서가 필터 순서다. */
export const MY_STATUS_SLUGS: readonly string[] = ['my-in-progress', 'my-approved', 'my-rejected', 'my-withdrawn']

/** 사이드바 메뉴 한 줄(WP-3399). */
export interface MenuItem {
  /** 누르면 가는 함. 건수도 이 함의 것이다. */
  slug: string
  label: string
  /** 이 메뉴를 활성으로 보이는 함들. */
  boxes: string[]
  /** 사이드바에 건수를 보일지(처리할 일이 쌓이는 함만). */
  showCount: boolean
}

const menu = (slug: string, label: string, showCount: boolean, boxes: string[] = [slug]): MenuItem => ({ slug, label, boxes, showCount })

export const MENU_ITEMS: MenuItem[] = [
  menu('pending', '결재 대기', true),
  menu('upcoming', '결재 예정', true),
  menu('done', '처리한 문서', false),
  menu('reference', '참조', true),
  menu('my-in-progress', MY_TITLE, true, [...MY_STATUS_SLUGS]),
  menu('my-drafts', '임시 저장', true),
  menu('department', '부서 문서함', false),
]

/** 함 슬러그가 속한 메뉴 — 모르거나 없으면 null. */
export function menuItemOf(slug: string | null | undefined): MenuItem | null {
  return MENU_ITEMS.find((m) => m.boxes.includes(slug ?? '')) ?? null
}

/** 슬러그로 함 정의를 찾는다 — 모르는 슬러그는 null. */
export function boxFromSlug(slug: string | undefined): BoxDef | null {
  return BOX_DEFS.find((b) => b.slug === slug) ?? null
}

export const boxPath = (slug: string) => `/approval/${slug}`

/** 문서에서 돌아갈 함 주소 — 주소의 ?box= 가 아는 함이면 그 함, 모르거나 없으면 결재 대기. 데스크톱 돌아가기와 모바일 ‹ 가 같은 곳으로 가게 한곳에 둔다. */
export const boxBackPath = (slug: string | null | undefined) => boxPath(boxFromSlug(slug ?? undefined)?.slug ?? 'pending')

/** 주소의 문서 번호 — 숫자만 받고 그 밖(abc·1a)은 null 로 요청 없이 「없는 문서」. */
export const parseDocumentId = (raw: string | undefined) => (raw && /^\d+$/.test(raw) ? Number(raw) : null)

/** 새 기안 화면 주소(WP-3193) — ?form= 이 없으면 양식 고르기다(WP-3399). */
export const COMPOSE_PATH = '/approval/new'

/** 양식을 고른 새 기안 주소. */
export const composePath = (formId: number): string => `${COMPOSE_PATH}?form=${formId}`

/** 새 기안 주소의 양식 번호 — 없거나 숫자가 아니면 null. */
export const composeFormId = (search: string) => parseDocumentId(new URLSearchParams(search).get('form') ?? undefined)

/** 임시 저장 고치기 화면 주소. */
export const documentEditPath = (id: number) => `/approval/documents/${id}/edit`

/** 문서 주소 — 어느 함에서 왔는지 box 쿼리로 실어 돌아갈 곳을 안다. */
export const documentPath = (id: number, slug?: string) => `/approval/documents/${id}${slug ? `?box=${slug}` : ''}`
