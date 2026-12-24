package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.share.ProjectMembership;
import com.workplace.global.share.ProjectVisibility;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.global.util.NameOrder;
import com.workplace.issue.dto.IssueFilterOptionsResponse.MemberOption;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record1;
import org.jooq.Record2;
import org.jooq.Record3;
import org.jooq.Record4;
import org.jooq.Select;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 「모든 이슈」 이름 필터 선택지 조회(WP-2317) — 「/me/issues 에서 볼 수 있는 프로젝트」 범위의 라벨·상태·유형·멤버 원본 행. 이름 중복 제거·대표값
 * 고르기는 서비스가 한다.
 *
 * <p>범위는 {@link IssueRepository#memberScopeCondition} 과 같다 — 멤버(직접·부서) 프로젝트 + OPEN 프로젝트에 내가 올린 이슈가
 * 있는 프로젝트, 삭제된 프로젝트 제외. 이름 해석(IssueFilterResolver 의 횡단 검색 후보 findByVisibleProjects)도 같은 범위({@link
 * ProjectVisibility})를 쓰므로 선택지의 이름은 항상 해석된다.
 */
@Repository
@RequiredArgsConstructor
public class IssueFilterOptionsRepository {

  private final DSLContext dsl;

  /**
   * 선택지 범위의 프로젝트 id — 이름 해석과 같은 규칙({@link ProjectVisibility}). 요청당 한 번만 조회해 라벨·상태·유형·멤버 질의가 같은 목록을
   * 쓴다.
   */
  public List<Long> visibleProjectIds(Long userId, List<String> keys) {
    return dsl.fetchValues(ProjectVisibility.visibleProjectIds(userId, keys));
  }

  /**
   * 라벨 행 (이름, 색, 프로젝트 id) — 한글 먼저 이름순({@link NameOrder})·프로젝트 id 순. projectIds 는 {@link
   * #visibleProjectIds} 결과.
   */
  public List<Record3<String, String, Long>> labels(List<Long> projectIds) {
    return dsl.select(LABEL.NAME, LABEL.COLOR_TOKEN, LABEL.PROJECT_ID)
        .from(LABEL)
        .where(LABEL.PROJECT_ID.in(projectIds))
        .orderBy(NameOrder.key(LABEL.NAME).asc(), LABEL.PROJECT_ID.asc())
        .fetch();
  }

  /** 상태 행 (이름, 범주) — 이름순·프로젝트 id 순. 서비스가 이 차례를 그대로 선택지 차례로 쓴다. */
  public List<Record2<String, String>> statuses(List<Long> projectIds) {
    return dsl.select(PROJECT_STATUS.NAME, PROJECT_STATUS.CATEGORY)
        .from(PROJECT_STATUS)
        .where(PROJECT_STATUS.PROJECT_ID.in(projectIds))
        .orderBy(NameOrder.key(PROJECT_STATUS.NAME).asc(), PROJECT_STATUS.PROJECT_ID.asc())
        .fetch();
  }

  /** 유형 행 (이름, 아이콘, 색, 시스템 여부) — 이름순·프로젝트 id 순이라 같은 이름의 첫 행이 대표다. */
  public List<Record4<String, String, String, Boolean>> types(List<Long> projectIds) {
    return dsl.select(
            ISSUE_TYPE_DEF.NAME,
            ISSUE_TYPE_DEF.ICON,
            ISSUE_TYPE_DEF.COLOR_TOKEN,
            ISSUE_TYPE_DEF.IS_SYSTEM)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.in(projectIds))
        .orderBy(NameOrder.key(ISSUE_TYPE_DEF.NAME).asc(), ISSUE_TYPE_DEF.PROJECT_ID.asc())
        .fetch();
  }

  /**
   * 범위 프로젝트의 실효 멤버(직접 + 멤버로 둔 부서 구성원) — userId 로 중복 제거, 이름·id 오름차순. active 는 프로젝트가 속한 워크스페이스에서의 활성
   * 여부({@link WorkspaceActive}).
   */
  public List<MemberOption> members(List<Long> projectIds) {
    var dept = ProjectMembership.departmentAudience("fo_d", g -> g.PROJECT_ID.in(projectIds), null);
    Select<Record1<Long>> memberIds =
        DSL.select(PROJECT_MEMBER.USER_ID.as("user_id"))
            .from(PROJECT_MEMBER)
            .where(PROJECT_MEMBER.PROJECT_ID.in(projectIds))
            .union(DSL.select(dept.userId().as("user_id")).from(dept.table()));
    // 활성 여부는 현재 요청의 워크스페이스(TenantContext) 기준이다 — 프로젝트는 한 워크스페이스 안에 있다.
    Field<Long> tenant = DSL.val(TenantContext.require());
    return dsl.select(USER.ID, USER.USERNAME, USER.NAME, USER.KIND, WorkspaceActive.field())
        .from(USER)
        .leftJoin(MEMBERSHIP)
        .on(WorkspaceActive.join(USER.ID, tenant))
        .where(USER.ID.in(memberIds))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(
            r ->
                new MemberOption(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    Boolean.TRUE.equals(r.value5())));
  }
}
