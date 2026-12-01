package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.workflow.repository.WorkflowAssignmentRepository;
import com.workplace.issue.workflow.repository.WorkflowAssignmentRepository.Row;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2230 워크플로우 담당 지정(workflow_assignment) 저장소·마이그레이션 통합 시험. 시험이 만든 프로젝트·사용자를 {@link #cleanup()} 이
 * 지운다 (지정 행은 정의→프로젝트 삭제에 CASCADE 로 따라 지워진다).
 */
class WorkflowAssignmentRepositoryTest extends IntegrationTestBase {

  @Autowired WorkflowAssignmentRepository repo;
  @Autowired WorkflowRepository workflows;

  private final List<long[]> projects = new ArrayList<>();
  private final List<Long> users = new ArrayList<>();

  private static final Instant AT = Instant.parse("2026-12-01T01:02:03Z");

  @AfterEach
  void cleanup() {
    for (long[] p : projects) {
      // 실행은 버전을 NO ACTION 으로 참조하므로 프로젝트(→정의→버전)를 지우기 전에 실행부터 지운다.
      cleanupInTenant(
          p[0],
          () ->
              baseDsl
                  .deleteFrom(WORKFLOW_RUN)
                  .where(
                      WORKFLOW_RUN.ISSUE_ID.in(
                          baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(p[1]))))
                  .execute());
      cleanupInTenant(
          p[0], () -> baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(p[1])).execute());
      cleanupInTenant(p[0], () -> baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(p[1])).execute());
    }
    for (Long u : users) {
      cleanupInTenant(1L, () -> baseDsl.deleteFrom(USER).where(USER.ID.eq(u)).execute());
    }
  }

  private long newUser() {
    long id = callInTenant(1L, () -> TestFixtures.createHuman(baseDsl));
    users.add(id);
    // 마이그레이션은 그 워크플로우 테넌트의 활성 소속 사용자만 옮긴다(WP-2230) — 테스트 사용자에게 소속을 준다.
    baseDsl.execute(
        "insert into membership (user_id, tenant_id) values (?, 1) on conflict do nothing", id);
    return id;
  }

  private String usernameOf(long userId) {
    return baseDsl
        .select(USER.USERNAME)
        .from(USER)
        .where(USER.ID.eq(userId))
        .fetchSingle()
        .value1();
  }

  private long newWorkflow(long actor, String yaml) {
    long pid =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .insertInto(PROJECT)
                    .set(PROJECT.KEY, uniqueProjectKey("WA"))
                    .set(PROJECT.NAME, "assignment test")
                    .set(PROJECT.OWNER_ID, actor)
                    .returning(PROJECT.ID)
                    .fetchOne()
                    .getId());
    projects.add(new long[] {1L, pid});
    return callInTenant(1L, () -> workflows.insert(pid, "흐름", yaml, actor, AT));
  }

  @Test
  @DisplayName("replace 는 멱등이고 중복을 한 번만 담으며 다른 워크플로우 것과 섞이지 않는다")
  void replace_idempotent_dedup_isolated() {
    long u1 = newUser();
    long u2 = newUser();
    long w1 = newWorkflow(u1, "schema: x\n");
    long w2 = newWorkflow(u1, "schema: x\n");

    callInTenant(
        1L,
        () -> {
          repo.replace(w1, "ROLE", "dev", List.of(u1, u2, u1));
          return null;
        });
    callInTenant(
        1L,
        () -> {
          repo.replace(w1, "ROLE", "dev", List.of(u1, u2, u2));
          return null;
        });
    callInTenant(
        1L,
        () -> {
          repo.replace(w1, "NODE", "review", List.of(u2));
          return null;
        });
    callInTenant(
        1L,
        () -> {
          repo.replace(w2, "ROLE", "dev", List.of(u1));
          return null;
        });

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w1)))
        .isEqualTo(Map.of("dev", Set.of(u1, u2)));
    assertThat(callInTenant(1L, () -> repo.nodeUserIds(w1)))
        .isEqualTo(Map.of("review", Set.of(u2)));
    assertThat(callInTenant(1L, () -> repo.roleUserIds(w2))).isEqualTo(Map.of("dev", Set.of(u1)));
    assertThat(callInTenant(1L, () -> repo.listAll(w1))).hasSize(3);

    // 빈 목록으로 바꾸면 그 키의 지정이 모두 사라진다.
    callInTenant(
        1L,
        () -> {
          repo.replace(w1, "ROLE", "dev", List.of());
          return null;
        });
    assertThat(callInTenant(1L, () -> repo.roleUserIds(w1))).isEmpty();
    assertThat(callInTenant(1L, () -> repo.listAll(w1)))
        .containsExactly(new Row("NODE", "review", u2));
  }

  @Test
  @DisplayName("renameKey 는 지정을 새 키로 옮기고, 새 키에 이미 행이 있으면 예외를 던진다")
  void renameKey_moves_and_conflicts() {
    long u1 = newUser();
    long u2 = newUser();
    long w = newWorkflow(u1, "schema: x\n");
    callInTenant(
        1L,
        () -> {
          repo.replace(w, "ROLE", "dev", List.of(u1, u2));
          return null;
        });
    callInTenant(
        1L,
        () -> {
          repo.replace(w, "ROLE", "ops", List.of(u1));
          return null;
        });

    int moved = callInTenant(1L, () -> repo.renameKey(w, "ROLE", "dev", "engineer", false));
    assertThat(moved).isEqualTo(2);
    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("engineer", Set.of(u1, u2), "ops", Set.of(u1)));

    assertThatThrownBy(
            () -> callInTenant(1L, () -> repo.renameKey(w, "ROLE", "ops", "engineer", false)))
        .isInstanceOf(IllegalStateException.class);
    // 옮길 행이 없으면 0 — 새 키에 행이 있어도 예외 없이 아무것도 바꾸지 않는다.
    assertThat(callInTenant(1L, () -> repo.renameKey(w, "ROLE", "none", "other", false))).isZero();
    assertThat(callInTenant(1L, () -> repo.renameKey(w, "ROLE", "none", "engineer", false)))
        .isZero();
    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("engineer", Set.of(u1, u2), "ops", Set.of(u1)));
  }

  /** 마이그레이션 파일에서 데이터 이전 블록(표식 사이)만 꺼내 다시 돌린다 — 이미 적용된 DB 에서도 멱등이라 안전하다. */
  private void runDataMigration() throws Exception {
    runDataMigration("V358__workflow_assignment.sql");
  }

  private void runDataMigration(String file) throws Exception {
    String sql =
        Files.readString(
            Path.of("src/main/resources/db/migration/" + file), StandardCharsets.UTF_8);
    int b = sql.indexOf("-- DATA-MIGRATION-BEGIN");
    int e = sql.indexOf("-- DATA-MIGRATION-END");
    assertThat(b).isGreaterThanOrEqualTo(0);
    assertThat(e).isGreaterThan(b);
    String block = sql.substring(b, e);
    baseDsl.connection(
        c -> {
          try (var st = c.createStatement()) {
            st.execute(block);
          }
        });
  }

  @Test
  @DisplayName("마이그레이션: 게시본 model 과 초안 YAML 의 역할 members 가 지정 행으로 옮겨지고 모르는 사용자는 건너뛴다")
  void migration_movesYamlMembers() throws Exception {
    long actor = newUser();
    long pub = newUser();
    long flow = newUser();
    long blk = newUser();
    String yaml =
        "schema: genia/workflow@1\n"
            + "roles:\n"
            + "  owner: { name: 소유, members: [\""
            + usernameOf(flow)
            + "\", ghost-user-x] }\n"
            + "  dev:\n"
            + "    name: 개발\n"
            + "    members:\n"
            + "      - "
            + usernameOf(blk)
            + "\n"
            + "      - ghost-user-y\n"
            + "  # 주석\n"
            + "  empty: { members: [] }\n"
            + "nodes:\n  end: { type: end }\n";
    long w = newWorkflow(actor, yaml);
    String model =
        "{\"roles\":[{\"key\":\"qa\",\"name\":\"검수\",\"memberUsernames\":[\""
            + usernameOf(pub)
            + "\",\"ghost-user-z\"]}]}";
    callInTenant(
        1L,
        () -> {
          workflows.lockById(w);
          workflows.insertVersion(w, "schema: x\n", model, actor);
          return null;
        });

    runDataMigration();
    runDataMigration(); // 두 번 돌려도 같다(멱등).

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("qa", Set.of(pub), "owner", Set.of(flow), "dev", Set.of(blk)));
    assertThat(callInTenant(1L, () -> repo.nodeUserIds(w))).isEmpty();
  }

  @Test
  @DisplayName("마이그레이션: 대소문자만 다른 username 은 유일할 때 옮기고, 소속이 없는 사용자는 옮기지 않는다")
  void migration_caseInsensitiveUniqueMatch() throws Exception {
    long actor = newUser();
    long kim = newUser();
    // 소속 없는 사용자 — newUser() 와 달리 membership 을 넣지 않는다.
    long outsider = callInTenant(1L, () -> TestFixtures.createHuman(baseDsl));
    users.add(outsider);
    String upper = usernameOf(kim).toUpperCase();
    String yaml =
        "schema: genia/workflow@1\nroles:\n  dev: { name: 개발, members: [\""
            + upper
            + "\", \""
            + usernameOf(outsider)
            + "\"] }\nnodes:\n  end: { type: end }\n";
    long w = newWorkflow(actor, yaml);

    runDataMigration();

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w))).isEqualTo(Map.of("dev", Set.of(kim)));
  }

  @Test
  @DisplayName("마이그레이션 V359: V358 이 못 옮긴 정지 구성원도 앞선 출처 기준으로 보충하고 멱등이다")
  void migration_v359_addsSuspendedMembers() throws Exception {
    long actor = newUser();
    long active = newUser();
    long suspended = newUser();
    baseDsl.execute(
        "update membership set status = 'SUSPENDED' where user_id = ? and tenant_id = 1",
        suspended);
    long w = newWorkflow(actor, "schema: genia/workflow@1\nnodes:\n  end: { type: end }\n");
    callInTenant(
        1L,
        () -> {
          workflows.lockById(w);
          workflows.insertVersion(
              w,
              "schema: x\n",
              rolesModel("dev", usernameOf(active), usernameOf(suspended)),
              actor);
          return null;
        });

    runDataMigration(); // V358 — 정지 구성원은 건너뛴다.
    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("dev", Set.of(active)));

    runDataMigration("V359__workflow_assignment_suspended_members.sql");
    runDataMigration("V359__workflow_assignment_suspended_members.sql"); // 멱등

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("dev", Set.of(active, suspended)));
  }

  @Test
  @DisplayName("마이그레이션 V359: 게시본 전원 정지 + 초안 활성이면 V358 이 고른 초안 출처만 보충한다(출처가 섞이지 않는다)")
  void migration_v359_doesNotMixSources() throws Exception {
    long actor = newUser();
    long pubSuspended = newUser();
    long draftActive = newUser();
    long draftSuspended = newUser();
    baseDsl.execute(
        "update membership set status = 'SUSPENDED' where user_id in (?, ?) and tenant_id = 1",
        pubSuspended,
        draftSuspended);
    String yaml =
        "schema: genia/workflow@1\nroles:\n  dev: { members: [\""
            + usernameOf(draftActive)
            + "\", \""
            + usernameOf(draftSuspended)
            + "\"] }\nnodes:\n  end: { type: end }\n";
    long w = newWorkflow(actor, yaml);
    callInTenant(
        1L,
        () -> {
          workflows.lockById(w);
          workflows.insertVersion(
              w, "schema: x\n", rolesModel("dev", usernameOf(pubSuspended)), actor);
          return null;
        });
    runDataMigration(); // V358 — 게시본 출처에 활성이 없어 초안의 활성 구성원만 옮긴다.
    runDataMigration("V359__workflow_assignment_suspended_members.sql");

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("dev", Set.of(draftActive, draftSuspended)));
  }

  @Test
  @DisplayName("renameKey(keepOld) 는 옛 키 행을 남기고 새 키로 복사한다")
  void renameKey_keepOldCopies() {
    long u1 = newUser();
    long u2 = newUser();
    long w = newWorkflow(u1, "schema: x\n");
    callInTenant(
        1L,
        () -> {
          repo.replace(w, "ROLE", "dev", List.of(u1, u2));
          return null;
        });

    int copied = callInTenant(1L, () -> repo.renameKey(w, "ROLE", "dev", "engineer", true));

    assertThat(copied).isEqualTo(2);
    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(Map.of("dev", Set.of(u1, u2), "engineer", Set.of(u1, u2)));
  }

  /** 버전 하나를 게시한다(번호는 올라간다). */
  private long publishVersion(long w, long actor, String model) {
    return callInTenant(
        1L,
        () -> {
          workflows.lockById(w);
          return workflows.insertVersion(w, "schema: x\n", model, actor).id();
        });
  }

  private static String rolesModel(String key, String... usernames) {
    StringBuilder sb =
        new StringBuilder(
            "{\"roles\":[{\"key\":\"" + key + "\",\"name\":\"n\",\"memberUsernames\":[");
    for (int i = 0; i < usernames.length; i++) {
      sb.append(i == 0 ? "" : ",").append('"').append(usernames[i]).append('"');
    }
    return sb.append("]}]}").toString();
  }

  /** 마지막으로 만든 프로젝트에 이슈 하나를 만들고 그 이슈에 버전을 고정한 실행을 넣는다. */
  private void insertRun(long version, long actor, int number, String status) {
    long project = projects.get(projects.size() - 1)[1];
    callInTenant(
        1L,
        () -> {
          long type =
              baseDsl
                  .insertInto(ISSUE_TYPE_DEF)
                  .set(ISSUE_TYPE_DEF.PROJECT_ID, project)
                  .set(ISSUE_TYPE_DEF.NAME, "TASK")
                  .set(ISSUE_TYPE_DEF.COLOR_TOKEN, "BLUE")
                  .set(ISSUE_TYPE_DEF.ICON, "Circle")
                  .onConflictDoNothing()
                  .returning(ISSUE_TYPE_DEF.ID)
                  .fetchOptional()
                  .map(r -> r.getId())
                  .orElseGet(
                      () ->
                          baseDsl
                              .select(ISSUE_TYPE_DEF.ID)
                              .from(ISSUE_TYPE_DEF)
                              .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(project))
                              .fetchAny(ISSUE_TYPE_DEF.ID));
          long issue =
              baseDsl
                  .insertInto(ISSUE)
                  .set(ISSUE.PROJECT_ID, project)
                  .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(project, "TODO"))
                  .set(ISSUE.NUMBER, number)
                  .set(ISSUE.TITLE, "i" + number)
                  .set(ISSUE.REPORTER_ID, actor)
                  .set(ISSUE.TYPE_ID, type)
                  .returning(ISSUE.ID)
                  .fetchOne()
                  .getId();
          baseDsl
              .insertInto(WORKFLOW_RUN)
              .set(WORKFLOW_RUN.ISSUE_ID, issue)
              .set(WORKFLOW_RUN.WORKFLOW_VERSION_ID, version)
              .set(WORKFLOW_RUN.STATUS, status)
              .execute();
          return null;
        });
  }

  @Test
  @DisplayName("마이그레이션: 게시본 [b] 와 초안 [a] 가 같은 역할이면 게시본 b 만 옮긴다(초안 미게시 담당이 새지 않는다)")
  void migration_draftDoesNotMergeIntoPublishedRole() throws Exception {
    long actor = newUser();
    long b = newUser();
    long a = newUser();
    long w =
        newWorkflow(
            actor,
            "schema: genia/workflow@1\nroles:\n  qa: { members: [" + usernameOf(a) + "] }\n");
    publishVersion(w, actor, rolesModel("qa", usernameOf(b)));

    runDataMigration();
    runDataMigration();

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w))).isEqualTo(Map.of("qa", Set.of(b)));
  }

  @Test
  @DisplayName("마이그레이션: 진행 중 실행이 고정한 옛 버전의 역할은 옮기되, 활성 버전에 이미 있는 키·끝난 실행의 버전은 건드리지 않는다")
  void migration_pinnedOlderVersionRoles() throws Exception {
    long actor = newUser();
    long pinned = newUser();
    long olderQa = newUser();
    long done = newUser();
    long pub = newUser();
    long draft = newUser();
    long w =
        newWorkflow(
            actor,
            "schema: genia/workflow@1\nroles:\n  old: { members: ["
                + usernameOf(draft)
                + "] }\n  fresh: { members: ["
                + usernameOf(draft)
                + "] }\n");
    // v1: 진행 중 실행이 고정 — old·qa 역할. v2: 끝난 실행만 고정 — done 역할. v3(최신): qa 만.
    long v1 =
        publishVersion(
            w,
            actor,
            "{\"roles\":[{\"key\":\"old\",\"name\":\"n\",\"memberUsernames\":[\""
                + usernameOf(pinned)
                + "\"]},{\"key\":\"qa\",\"name\":\"n\",\"memberUsernames\":[\""
                + usernameOf(olderQa)
                + "\"]}]}");
    long v2 = publishVersion(w, actor, rolesModel("done", usernameOf(done)));
    publishVersion(w, actor, rolesModel("qa", usernameOf(pub)));
    insertRun(v1, actor, 1, "RUNNING");
    insertRun(v2, actor, 2, "COMPLETED");

    runDataMigration();
    runDataMigration();

    assertThat(callInTenant(1L, () -> repo.roleUserIds(w)))
        .isEqualTo(
            Map.of(
                "qa", Set.of(pub),
                "old", Set.of(pinned),
                "fresh", Set.of(draft)));
  }
}
