package com.workplace.approval.repository;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;

import com.workplace.approval.dto.DefaultLineSuggestion.Department;
import com.workplace.global.org.Departments;
import com.workplace.jooq.tables.UserGroup;
import java.util.Comparator;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 결재가 읽는 조직도(WP-3191) — 기안 부서 판정과 부서 체인의 리더. 결재 모듈은 user 패키지에 의존하지 않으므로 jOOQ 로 직접 읽고, 부서 규칙은 {@link
 * Departments} 를 쓴다. 그룹·구성원 표는 RLS 가 지금 워크스페이스 행만 보여 준다.
 */
@Repository
@RequiredArgsConstructor
public class ApprovalOrgRepository {

  private final DSLContext dsl;

  /**
   * 부서 체인의 리더 한 명.
   *
   * @param depth 출발 부서에서 올라간 깊이(출발 부서 0)
   */
  public record ChainLeader(int depth, long userId, String userName) {}

  /** 사람이 직접 속한 조직도 부서 — 조직도 순서(sort_order, id). */
  @Transactional(readOnly = true)
  public List<Department> directDepartments(long userId) {
    UserGroup g = USER_GROUP.as("apv_dd");
    return dsl.select(g.ID, g.NAME)
        .from(g)
        .where(Departments.directDepartmentOf(g, DSL.val(userId)))
        .orderBy(g.SORT_ORDER, g.ID)
        .fetch(r -> new Department(r.get(g.ID), r.get(g.NAME)));
  }

  /**
   * 부서(deptId)와 모든 상위 부서의 활성 사람 리더를 한 번에 읽는다 — 가까운 부서부터, 한 부서 안에서는 조직도 화면과 같은 순서(대소문자 무시 이름, id).
   * 리더가 없는 부서는 행이 없다. 기안자 본인도 거르지 않는다(기안자가 리더인 부서를 통째로 건너뛰는 판단에 필요하다).
   */
  @Transactional(readOnly = true)
  public List<ChainLeader> findChainLeaders(long deptId) {
    Departments.Ancestors chain = Departments.ancestors("apv_chain", DSL.select(DSL.val(deptId)));
    return dsl
        .select(chain.depth(), USER.ID, USER.NAME)
        .from(chain.table())
        .join(USER_GROUP_MEMBER)
        .on(USER_GROUP_MEMBER.GROUP_ID.eq(chain.groupId()))
        .and(USER_GROUP_MEMBER.TARGET_TYPE.eq("MEMBER"))
        .and(USER_GROUP_MEMBER.IS_LEADER.isTrue())
        .join(USER)
        .on(USER.ID.eq(USER_GROUP_MEMBER.TARGET_ID))
        .where(Departments.activeHumanMember(USER.ID, USER_GROUP_MEMBER.TENANT_ID))
        .fetch(r -> new ChainLeader(r.get(chain.depth()), r.get(USER.ID), r.get(USER.NAME)))
        .stream()
        .sorted(
            Comparator.comparingInt(ChainLeader::depth)
                .thenComparing(ChainLeader::userName, String.CASE_INSENSITIVE_ORDER)
                .thenComparingLong(ChainLeader::userId))
        .toList();
  }
}
