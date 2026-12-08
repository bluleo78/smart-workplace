// 단건 이슈 삭제 확인창 문구(WP-469) — 에픽은 「에픽 삭제」로 알린다(에픽 화면은 하위 목록을 「하위 이슈」라 부른다).
// WP-1038 부터 에픽을 지워도 하위 이슈는 지우지 않고 에픽 연결만 푼다(하위가 다른 프로젝트에 있을 수 있다). 일반 이슈의 하위 태스크는 예전처럼
// 함께 지워진다.

import { getIssueTypeLabel } from './issueTypeLabels';
import { isContainerType } from './issueTypeParentLink';

/** 확인창 제목에 쓸 대상 이름 — 에픽은 「에픽」, 이니셔티브는 「이니셔티브」(유형 라벨), 그 밖은 「이슈」. */
export function issueDeleteEntityName(typeName: string | null | undefined): string {
  return isContainerType(typeName) ? getIssueTypeLabel(typeName as string) : '이슈';
}

/**
 * 하위에 대한 경고 문구 — 에픽·이니셔티브는 「하위는 남고 연결만 풀린다」, 일반 이슈는 「하위 태스크도 함께 지워진다」. 하위가 없으면 null(호출측 기본 문구를
 * 쓴다). titleText 가 있으면 「"제목"에는」, 없으면 「이 에픽에는」처럼 쓴다.
 */
export function issueDeleteChildrenWarning(
  typeName: string | null | undefined,
  childCount: number,
  titleText?: string,
): string | null {
  if (childCount <= 0) return null;
  // 왜: WP-2510 이니셔티브도 서버(ChildLevel.isContainer)가 담긴 에픽을 지우지 않고 연결만 푼다 — 에픽과 문구 틀이 같고 명사만 다르다.
  if (isContainerType(typeName)) {
    const noun = issueDeleteEntityName(typeName);
    // 조사(이/가·은/는)가 명사마다 달라 문구째로 둔다.
    const [found, kept] = typeName === 'INITIATIVE' ? ['담긴 에픽이', '에픽은'] : ['하위 이슈가', '하위 이슈는'];
    const subject = titleText ? `「${titleText}」에는` : `이 ${noun}에는`;
    return `${subject} ${found} ${childCount}개 있습니다. ${kept} 지워지지 않고 ${noun} 연결만 풀립니다. 이 작업은 되돌릴 수 없습니다.`;
  }
  const subject = titleText ? `「${titleText}」에는` : '이 이슈에는';
  return `${subject} 하위 태스크가 ${childCount}개 있습니다. 함께 삭제됩니다. 이 작업은 되돌릴 수 없습니다.`;
}
