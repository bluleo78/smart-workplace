package com.workplace.global.share;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;

import java.util.List;
import org.jooq.Condition;
import org.jooq.Record1;
import org.jooq.Select;
import org.jooq.impl.DSL;

/**
 * 「/me/issues 에서 볼 수 있는 프로젝트」 id 부분 질의(WP-2317) — 멤버(직접·부서) 프로젝트 + OPEN 프로젝트에 내가 올린 활성 이슈가 있는 프로젝트,
 * 삭제된 프로젝트 제외. {@code IssueRepository#memberScopeCondition} 의 프로젝트 쪽 규칙과 같다.
 *
 * <p>이름 필터 선택지(IssueFilterOptionsRepository)와 이름 해석(IssueFilterResolver 의 횡단 검색 후보)이 같은 범위를 쓰게 한 곳에
 * 둔다 — 범위가 다르면 선택지에 있는 이름이 400 이 되거나 목록에는 보이는 이슈가 이름 필터에 안 걸린다.
 */
public final class ProjectVisibility {

  private ProjectVisibility() {}

  /** 볼 수 있는 프로젝트 id — keys 가 있으면(대문자 정규화됨) 그 키로 좁힌다(교집합). keys 가 null·빈 값이면 좁히지 않는다. */
  public static Select<Record1<Long>> visibleProjectIds(Long userId, List<String> keys) {
    return DSL.select(PROJECT.ID).from(PROJECT).where(scope(userId, keys));
  }

  /**
   * 볼 수 있는 프로젝트 키 — {@link #visibleProjectIds} 와 같은 범위를 키로 돌려준다. 여러 키 후보를 한 번에 판정할 때(공유 뷰 목록) 쓴다.
   * keys 가 null·빈 값이면 좁히지 않는다.
   */
  public static Select<Record1<String>> visibleProjectKeys(Long userId, List<String> keys) {
    return DSL.select(PROJECT.KEY).from(PROJECT).where(scope(userId, keys));
  }

  /** 볼 수 있는 프로젝트 조건 — keys 가 있으면 그 키로 좁힌다. */
  private static Condition scope(Long userId, List<String> keys) {
    Condition scope =
        PROJECT
            .DELETED_AT
            .isNull()
            .and(
                PROJECT
                    .ID
                    .in(ProjectMembership.projectIdsOf(DSL.val(userId)))
                    .or(
                        PROJECT
                            .TYPE
                            .eq("OPEN")
                            .and(
                                DSL.exists(
                                    DSL.selectOne()
                                        .from(ISSUE)
                                        .where(
                                            ISSUE
                                                .PROJECT_ID
                                                .eq(PROJECT.ID)
                                                .and(ISSUE.REPORTER_ID.eq(userId))
                                                .and(ISSUE.DELETED_AT.isNull()))))));
    if (keys != null && !keys.isEmpty()) {
      scope = scope.and(PROJECT.KEY.in(keys));
    }
    return scope;
  }
}
