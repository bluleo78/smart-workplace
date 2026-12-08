package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.PersonalProjectProvisioner;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * V384 마이그레이션(이니셔티브 시스템 유형) 검증(WP-2510). DB 는 이미 V384 를 돌린 상태이므로, 픽스처 프로젝트의 시스템 INITIATIVE 를 지우고
 * 겹치는 사용자 유형을 만든 뒤 SQL 파일을 다시 실행해 이름 바꾸기·시드·멱등을 확인한다. 검증은 픽스처 프로젝트에만 한다(SQL 은 테스트 DB 전체 프로젝트에 돈다).
 */
@Transactional
class InitiativeTypeMigrationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired PersonalProjectProvisioner personalProjectProvisioner;
  @Autowired IssueFilterResolver filterResolver;
  @Autowired com.workplace.issue.workflow.service.WorkflowVocabularyLookup vocabularyLookup;

  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  /** 사용자(비시스템) 유형 한 행을 직접 만든다. */
  private Long userType(Long projectId, String name) {
    return dsl.insertInto(ISSUE_TYPE_DEF)
        .set(ISSUE_TYPE_DEF.PROJECT_ID, projectId)
        .set(ISSUE_TYPE_DEF.NAME, name)
        .set(ISSUE_TYPE_DEF.COLOR_TOKEN, "RED")
        .set(ISSUE_TYPE_DEF.ICON, "Bug")
        .set(ISSUE_TYPE_DEF.IS_SYSTEM, false)
        .set(ISSUE_TYPE_DEF.POSITION, 20)
        .returning(ISSUE_TYPE_DEF.ID)
        .fetchOne()
        .getId();
  }

  private void removeSystemInitiative(Long projectId) {
    dsl.deleteFrom(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId), ISSUE_TYPE_DEF.NAME.eq("INITIATIVE"))
        .execute();
  }

  private List<String> userTypeNames(Long projectId) {
    return dsl.select(ISSUE_TYPE_DEF.NAME)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId), ISSUE_TYPE_DEF.IS_SYSTEM.isFalse())
        .orderBy(ISSUE_TYPE_DEF.NAME)
        .fetch(ISSUE_TYPE_DEF.NAME);
  }

  private int systemInitiativeCount(Long projectId) {
    return dsl.fetchCount(
        ISSUE_TYPE_DEF,
        ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId),
        ISSUE_TYPE_DEF.NAME.eq("INITIATIVE"),
        ISSUE_TYPE_DEF.IS_SYSTEM.isTrue());
  }

  @Test
  void renameAndInsert() throws Exception {
    Long owner = createUser("mig");
    var p1 =
        projectService.create(owner, new CreateProjectRequest(uniqueProjectKey("MA"), "m", "x"));
    var p2 =
        projectService.create(owner, new CreateProjectRequest(uniqueProjectKey("MB"), "m", "x"));
    var p3 = personalProjectProvisioner.createPersonal(owner, "개인 작업", null, true);

    // P1: 사용자 「이니셔티브」 유형 + 그 유형을 쓰는 이슈 1건.
    removeSystemInitiative(p1.id());
    Long p1Type = userType(p1.id(), "이니셔티브");
    Long issueId =
        dsl.insertInto(ISSUE)
            .set(ISSUE.PROJECT_ID, p1.id())
            .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(p1.id(), "TODO"))
            .set(ISSUE.NUMBER, 1)
            .set(ISSUE.TITLE, "t")
            .set(ISSUE.PRIORITY, "MID")
            .set(ISSUE.REPORTER_ID, owner)
            .set(ISSUE.TYPE_ID, p1Type)
            .returning(ISSUE.ID)
            .fetchOne()
            .getId();
    // P2: 「INITIATIVE」·「INITIATIVE (사용자)」 둘 — 첫 후보가 이미 차 있어 「(사용자 2)」 로 간다.
    removeSystemInitiative(p2.id());
    userType(p2.id(), "INITIATIVE");
    // 대소문자만 다른 이름도 충돌로 본다(서비스 이름 비교와 같게).
    userType(p2.id(), "initiative (사용자)");
    // P3: 개인 프로젝트 — 건드리지 않는다.
    userType(p3.id(), "이니셔티브");

    // 클래스패스에서 읽는다 — 실행 디렉터리에 의존하지 않게.
    String body;
    try (var in =
        getClass()
            .getClassLoader()
            .getResourceAsStream("db/migration/V384__initiative_issue_type.sql")) {
      body = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
    }
    dsl.execute(body);

    assertThat(userTypeNames(p1.id())).contains("이니셔티브 (사용자)").doesNotContain("이니셔티브");
    assertThat(
            dsl.select(ISSUE.TYPE_ID)
                .from(ISSUE)
                .where(ISSUE.ID.eq(issueId))
                .fetchOne(ISSUE.TYPE_ID))
        .isEqualTo(p1Type);
    assertThat(
            dsl.select(ISSUE_TYPE_DEF.NAME)
                .from(ISSUE_TYPE_DEF)
                .where(ISSUE_TYPE_DEF.ID.eq(p1Type))
                .fetchOne(ISSUE_TYPE_DEF.NAME))
        .isEqualTo("이니셔티브 (사용자)");
    assertThat(systemInitiativeCount(p1.id())).isEqualTo(1);

    assertThat(userTypeNames(p2.id()))
        .containsExactlyInAnyOrder("initiative (사용자)", "INITIATIVE (사용자 2)");
    assertThat(systemInitiativeCount(p2.id())).isEqualTo(1);

    assertThat(userTypeNames(p3.id())).contains("이니셔티브");
    assertThat(systemInitiativeCount(p3.id())).isZero();

    // 멱등 — 한 번 더 돌려도 시스템 INITIATIVE 는 하나, 이름도 더 바뀌지 않는다.
    dsl.execute(body);
    assertThat(systemInitiativeCount(p1.id())).isEqualTo(1);
    assertThat(systemInitiativeCount(p2.id())).isEqualTo(1);
    assertThat(userTypeNames(p1.id())).contains("이니셔티브 (사용자)");
  }

  /**
   * 리뷰 후속(PR #2354) 1번 확인: 개인 프로젝트(시스템 INITIATIVE 없음)의 사용자 유형 「이니셔티브」「initiative」는 이름 바꾸기 없이도 이름으로
   * 찾힌다 — 유형 필터는 토큰과 유형 이름 양쪽을 같은 별칭 규칙(systemTypeKey)으로 바꿔 비교하고, 워크플로우 어휘·일정 템플릿은 저장 이름으로 비교한다.
   * 그래서 개인 프로젝트 유형의 이름은 바꾸지 않는다(바꾸면 그 이름을 쓰는 저장 필터·일정 템플릿이 깨진다).
   */
  @Test
  void personalProjectUserTypeStillResolvableByName() {
    Long owner = createUser("mig-personal");
    var personal = personalProjectProvisioner.createPersonal(owner, "개인 작업", null, true);
    Long koType = userType(personal.id(), "이니셔티브");
    assertThat(systemInitiativeCount(personal.id())).isZero();

    assertThat(filterResolver.resolveTypeIds(List.of("이니셔티브"), personal.id(), owner))
        .containsExactly(koType);
    assertThat(filterResolver.resolveTypeIds(List.of("INITIATIVE"), personal.id(), owner))
        .containsExactly(koType);

    var vocab = vocabularyLookup.of(personal.id());
    assertThat(vocab.hasType("이니셔티브")).isTrue();
  }
}
