import { isClosedStatus } from '@/lib/issueGrouping'
import type { IssueStatus } from '@/types/issue'

// 왜: 서버 IssueService.setType 의 releasesParent 와 식을 같이 유지해야 한다(WP-2097)

/** 유형 단계 — 이니셔티브 > 에픽 > 일반(그 밖의 모든 유형, 사용자 정의 포함) > 하위 태스크. */
export type TypeLevel = 'INITIATIVE' | 'EPIC' | 'NORMAL' | 'SUBTASK'

/** 유형 이름을 단계로 바꾼다 — 시스템 유형 3종 외에는 모두 NORMAL. */
export function typeLevel(name: string): TypeLevel {
  if (name === 'INITIATIVE' || name === 'EPIC' || name === 'SUBTASK') return name
  return 'NORMAL'
}

/** 담는 유형(이니셔티브·에픽)인지 — 서버 ChildLevel.isContainer 와 같은 판정. 지워도 담긴 하위는 남고 연결만 풀린다. */
export function isContainerType(name: string | null | undefined): boolean {
  return name === 'EPIC' || name === 'INITIATIVE'
}

/**
 * 유형 변경이 기존 상위를 풀어 주는지(WP-2097) — 서버 IssueService.setType 의 releasesParent 와
 * 식을 같이 둔 유일한 판정 원본. 다른 함수는 이 함수를 부른다.
 *
 * 서버 규칙(issue.parentIssueId != null 조건은 shouldShowParentLinkChange 가 맡는다):
 * 단계(typeLevel)가 바뀌고 새 단계가 SUBTASK 가 아니면 true (WP-2511 — 이니셔티브·에픽 단계 포함)
 */
export function releasesParentType(oldTypeName: string, newTypeName: string): boolean {
  return typeLevel(oldTypeName) !== typeLevel(newTypeName) && typeLevel(newTypeName) !== 'SUBTASK'
}

/**
 * 상위 변경 확인 대화상자를 열지 — 서버의 `issue.parentIssueId() != null` 에 해당하는
 * 상위가 있어야(hasParent) releases 여부를 묻는다(Review Focus 4).
 * (WP-2131) 읽을 수 없는 상위는 키가 없어도 상위가 있으므로 parentKey 대신 hasParent 로 판정한다.
 */
export function shouldShowParentLinkChange(input: {
  oldTypeName: string
  newTypeName: string
  hasParent: boolean
}): boolean {
  return input.hasParent && releasesParentType(input.oldTypeName, input.newTypeName)
}

/**
 * 대화상자 선택지 — 지금 상위가 에픽 아래면(할아버지가 에픽) 「에픽 아래로 유지」 선택지에 그 에픽을
 * 싣고, 아니면 상위 없이 떼어내기(detach) 만 돌려준다.
 *
 * 신규 유형이 EPIC·INITIATIVE 면(완료 기준 7) 에픽의 상위는 이니셔티브뿐이고 이니셔티브는 상위가 없어 에픽 아래로 옮길 곳이 없다(상위 이니셔티브는 따로 정한다) —
 * 할아버지 에픽이 실려 있어도 무조건 detach 만 낸다(그래야 parentKey 없는 payload 가 나간다).
 */
export function parentLinkChangeChoices(input: {
  newTypeName: string
  grandparentTypeName: string | null
  grandparentKey: string | null
  grandparentTitle: string | null
  /** 할아버지 에픽의 상태 — 없으면(구 응답) 막지 않는다(WP-2132). */
  grandparentStatus?: IssueStatus | null
  /** 이 이슈의 상태 — 없으면(구 응답) 막지 않는다(WP-2132). */
  issueStatus?: IssueStatus | null
}): { choice: 'move-under-epic' | 'detach'; epic?: { key: string; title: string }; moveBlocked?: boolean } {
  const { newTypeName, grandparentTypeName, grandparentKey, grandparentTitle, grandparentStatus, issueStatus } = input
  if (
    !isContainerType(newTypeName) &&
    grandparentTypeName === 'EPIC' &&
    grandparentKey != null &&
    grandparentTitle != null
  ) {
    // WP-2132 — 완료(DONE) 에픽 아래로 열린 이슈를 옮기면 서버가 거절하므로(막힘) 이동을 못 고르게 하고
    // 에픽은 안내용으로 그대로 싣는다. DONE·CANCELED 이슈나 상태를 모르는 구 응답은 막지 않는다.
    if (grandparentStatus === 'DONE' && issueStatus != null && !isClosedStatus(issueStatus)) {
      return { choice: 'detach', epic: { key: grandparentKey, title: grandparentTitle }, moveBlocked: true }
    }
    return { choice: 'move-under-epic', epic: { key: grandparentKey, title: grandparentTitle } }
  }
  return { choice: 'detach' }
}
