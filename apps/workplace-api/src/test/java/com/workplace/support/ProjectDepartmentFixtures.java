package com.workplace.support;

import static com.workplace.jooq.Tables.PROJECT_MEMBER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;

import java.util.UUID;
import org.jooq.DSLContext;

/**
 * 프로젝트 조직(부서) 멤버 픽스처(WP-3225) — 조직도 부서를 만들고, 사람을 부서에 넣고, 부서를 역할(MEMBER·VIEWER)과 함께 프로젝트 멤버로 둔다.
 *
 * <p>왜 직접 SQL 인가: 조직 행 역할을 바꾸는 API 가 아직 없어(조직 추가 API 는 MEMBER 만 넣는다) 보기 전용 조직 행을 테스트에서 바로 심는다. 여러
 * 보기 전용 테스트가 같은 시드를 손으로 반복하지 않게 한 곳에 둔다. 호출 전에 TenantContext 가 설정돼 있어야 한다(tenant_id 기본값이 GUC 를
 * 읽는다).
 */
public final class ProjectDepartmentFixtures {

  private ProjectDepartmentFixtures() {}

  /** 조직도 부서(SHARED) 하나를 만든다 — parentId 가 있으면 그 하위 부서. 이름은 겹치지 않게 접미사를 붙인다. */
  public static long department(DSLContext dsl, String name, Long parentId) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name + "-" + UUID.randomUUID().toString().substring(0, 8))
        .set(USER_GROUP.VISIBILITY, "SHARED")
        .set(USER_GROUP.PARENT_ID, parentId)
        .returning(USER_GROUP.ID)
        .fetchOne()
        .getId();
  }

  /** 사람을 부서 구성원(MEMBER 대상)으로 넣는다. */
  public static void addToDepartment(DSLContext dsl, long groupId, long userId) {
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, userId)
        .execute();
  }

  /** 부서를 주어진 역할(MEMBER·VIEWER)로 프로젝트 멤버에 둔다. */
  public static void attachDepartment(DSLContext dsl, long projectId, long groupId, String role) {
    dsl.insertInto(PROJECT_MEMBER_GROUP)
        .set(PROJECT_MEMBER_GROUP.PROJECT_ID, projectId)
        .set(PROJECT_MEMBER_GROUP.GROUP_ID, groupId)
        .set(PROJECT_MEMBER_GROUP.ROLE, role)
        .execute();
  }
}
