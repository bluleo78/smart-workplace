// 결재 함 정의(WP-3194) — 주소 슬러그 ↔ 서버 ApprovalBox ↔ 화면 문구.
import type { ApprovalBox } from '../../types/approval'

export interface BoxDef {
  slug: string
  box: ApprovalBox
  label: string
  group: '결재함' | '기안함' | '부서 문서함'
  emptyText: string
  /** 목록 머리 부제 — 전체 건수를 받는다. */
  subtitle: (n: number) => string
  /** 사이드바에 건수를 보일지(처리할 일이 쌓이는 함만). */
  showCount: boolean
}

const def = (
  slug: string,
  box: ApprovalBox,
  label: string,
  group: BoxDef['group'],
  emptyText: string,
  subtitle: (n: number) => string,
  showCount = false,
): BoxDef => ({ slug, box, label, group, emptyText, subtitle, showCount })

export const BOX_DEFS: BoxDef[] = [
  def('pending', 'PENDING', '결재 대기', '결재함', '결재할 문서가 없습니다', (n) => `내 차례 ${n}건`, true),
  def('upcoming', 'UPCOMING', '결재 예정', '결재함', '결재 예정인 문서가 없습니다', (n) => `내 차례를 기다리는 ${n}건`, true),
  def('reference', 'REFERENCE', '참조', '결재함', '참조된 문서가 없습니다', (n) => `참조 ${n}건`, true),
  def('done', 'DONE', '결재 완료', '결재함', '처리한 문서가 없습니다', (n) => `내가 처리한 ${n}건`),
  def('my-in-progress', 'MY_IN_PROGRESS', '진행 중', '기안함', '진행 중인 기안이 없습니다', (n) => `진행 중 ${n}건`, true),
  def('my-approved', 'MY_APPROVED', '완료', '기안함', '완료된 기안이 없습니다', (n) => `완료 ${n}건`),
  def('my-rejected', 'MY_REJECTED', '반려', '기안함', '반려된 기안이 없습니다', (n) => `반려 ${n}건`),
  def('my-withdrawn', 'MY_WITHDRAWN', '회수', '기안함', '회수한 기안이 없습니다', (n) => `회수 ${n}건`),
  def('my-drafts', 'MY_DRAFTS', '임시 저장', '기안함', '임시 저장한 기안이 없습니다', (n) => `임시 저장 ${n}건`),
  // 내가 직접 속한 부서가 기안한 완료 문서 — 처리할 일이 아니라 열람용이라 건수 배지는 없다(WP-3195).
  def('department', 'DEPARTMENT', '완료 문서', '부서 문서함', '우리 부서의 완료된 문서가 없습니다', (n) => `완료 ${n}건`),
]

/** 슬러그로 함 정의를 찾는다 — 모르는 슬러그는 null. */
export function boxFromSlug(slug: string | undefined): BoxDef | null {
  return BOX_DEFS.find((b) => b.slug === slug) ?? null
}

export const boxPath = (slug: string) => `/approval/${slug}`

/** 문서에서 돌아갈 함 주소 — 주소의 ?box= 가 아는 함이면 그 함, 모르거나 없으면 결재 대기. 데스크톱 돌아가기와 모바일 ‹ 가 같은 곳으로 가게 한곳에 둔다. */
export const boxBackPath = (slug: string | null | undefined) => boxPath(boxFromSlug(slug ?? undefined)?.slug ?? 'pending')

/** 주소의 문서 번호 — 숫자만 받고 그 밖(abc·1a)은 null 로 요청 없이 「없는 문서」. */
export const parseDocumentId = (raw: string | undefined) => (raw && /^\d+$/.test(raw) ? Number(raw) : null)

/** 새 기안 화면 주소(WP-3193). */
export const COMPOSE_PATH = '/approval/new'

/** 임시 저장 고치기 화면 주소. */
export const documentEditPath = (id: number) => `/approval/documents/${id}/edit`

/** 문서 주소 — 어느 함에서 왔는지 box 쿼리로 실어 돌아갈 곳을 안다. */
export const documentPath = (id: number, slug?: string) => `/approval/documents/${id}${slug ? `?box=${slug}` : ''}`
