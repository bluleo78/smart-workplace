package com.workplace.issue.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2985 V405 — 옛 STATUS_CHANGED 이력의 to_status_id 채우기. Flyway 는 이미 돌았으므로 마이그레이션 파일의 마커 사이 UPDATE
 * 문을 시드 위에 다시 돌려 본다(같은 문장을 테스트한다). 시드는 to_status_id 가 NULL 인 옛 행이다.
 */
@Transactional
class IssueHistoryToStatusIdMigrationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;

  private long projectId;
  private long issueId;
  private long userId;
  private long firstDoneId;

  /** V405 의 채우기 문장 — `-- @wp2985-backfill-begin` 과 `-- @wp2985-backfill-end` 사이. */
  private static String backfillSql() throws IOException {
    String all =
        new ClassPathResource("db/migration/V405__issue_history_to_status_id_backfill.sql")
            .getContentAsString(StandardCharsets.UTF_8);
    int begin = all.indexOf("-- @wp2985-backfill-begin");
    int end = all.indexOf("-- @wp2985-backfill-end");
    return all.substring(all.indexOf('\n', begin) + 1, end).strip();
  }

  /** 프로젝트·이슈와, 첫 DONE 상태(position 이 가장 앞)를 포함한 상태 몇 개를 시드한다. */
  @BeforeEach
  void seed() {
    dsl.execute("SELECT set_config('app.tenant_id', '1', true)");
    userId = TestFixtures.createHuman(dsl);
    String key = TestFixtures.uniqueProjectKey("MG");
    projectId =
        ((Number)
                dsl.fetchValue(
                    "INSERT INTO project (key, name, owner_id, type, is_default)"
                        + " VALUES (?, ?, ?, 'TEAM', false) RETURNING id",
                    key,
                    "이력채우기-" + key,
                    userId))
            .longValue();
    // 프로젝트에 이미 시드된 상태가 있을 수 있어, 순서를 확정하려고 position 이 가장 앞·뒤인 DONE 을 직접 둔다.
    firstDoneId = status("첫완료", "DONE", -100);
    status("뒤완료", "DONE", 999);
    long todo = status("대기중", "TODO", 1);
    long typeId =
        ((Number)
                dsl.fetchValue(
                    "INSERT INTO issue_type_def (project_id, name, color_token, icon)"
                        + " VALUES (?, 'TASK', 'blue', 'check') RETURNING id",
                    projectId))
            .longValue();
    issueId =
        ((Number)
                dsl.fetchValue(
                    "INSERT INTO issue (project_id, number, title, status, status_id, type_id,"
                        + " reporter_id) VALUES (?, 1, '이슈', 'TODO', ?, ?, ?) RETURNING id",
                    projectId,
                    todo,
                    typeId,
                    userId))
            .longValue();
  }

  private long status(String name, String category, int position) {
    return ((Number)
            dsl.fetchValue(
                "INSERT INTO project_status (project_id, name, category, position)"
                    + " VALUES (?, ?, ?, ?) RETURNING id",
                projectId,
                name,
                category,
                position))
        .longValue();
  }

  /** 옛 행 시드 — to_status_id 는 넣지 않는다(NULL). */
  private long history(String eventType, String toValue, Long toStatusId) {
    return ((Number)
            dsl.fetchValue(
                "INSERT INTO issue_history (issue_id, actor_id, event_type, to_value, to_status_id)"
                    + " VALUES (?, ?, ?, ?, ?) RETURNING id",
                issueId,
                userId,
                eventType,
                toValue,
                toStatusId))
        .longValue();
  }

  private Long toStatusIdOf(long historyId) {
    Object v = dsl.fetchValue("SELECT to_status_id FROM issue_history WHERE id = ?", historyId);
    return v == null ? null : ((Number) v).longValue();
  }

  /** 대소문자·앞뒤 공백이 달라도 프로젝트 안 유일 규칙과 같게 이름이 맞는다. */
  @Test
  void backfill_matchesStatusNameCaseInsensitive() throws IOException {
    long released = status("Released", "DONE", 500);
    long h = history("STATUS_CHANGED", " rELEASED ", null);

    dsl.execute(backfillSql());

    assertThat(toStatusIdOf(h)).isEqualTo(released);
  }

  /** 범주 코드 값은 그 범주의 첫 상태(position, id 순)로 채운다. */
  @Test
  void backfill_categoryCode_usesFirstStatusOfCategory() throws IOException {
    long h = history("STATUS_CHANGED", "DONE", null);

    dsl.execute(backfillSql());

    assertThat(toStatusIdOf(h)).isEqualTo(firstDoneId);
  }

  /** 범주 코드 'DONE' 행은 이름이 「Done」인 열린(진행 중) 상태가 아니라 DONE 범주 첫 상태로 채운다. */
  @Test
  void backfill_doneCode_ignoresOpenStatusNamedDone() throws IOException {
    status("Done", "IN_PROGRESS", -200);
    long h = history("STATUS_CHANGED", "DONE", null);

    dsl.execute(backfillSql());

    assertThat(toStatusIdOf(h)).isEqualTo(firstDoneId);
  }

  /** 범주 코드 'TODO' 행은 이름이 「todo」인 완료 상태가 아니라 TODO 범주 첫 상태로 채운다. */
  @Test
  void backfill_todoCode_ignoresDoneStatusNamedTodo() throws IOException {
    long firstTodo = status("첫할일", "TODO", -300);
    status("todo", "DONE", -400);
    long h = history("STATUS_CHANGED", "TODO", null);

    dsl.execute(backfillSql());

    assertThat(toStatusIdOf(h)).isEqualTo(firstTodo);
  }

  /** 맞는 이름도 범주 코드도 아니면 NULL 로 남겨 이름 폴백에 맡긴다. */
  @Test
  void backfill_unknownName_staysNull() throws IOException {
    long h = history("STATUS_CHANGED", "없는 이름", null);

    dsl.execute(backfillSql());

    assertThat(toStatusIdOf(h)).isNull();
  }

  /** 이미 채워진 행과 STATUS_CHANGED 가 아닌 행은 건드리지 않는다. */
  @Test
  void backfill_leavesFilledAndOtherEvents() throws IOException {
    long other = status("기존값", "IN_PROGRESS", 2);
    long filled = history("STATUS_CHANGED", "첫완료", other);
    long priority = history("PRIORITY_CHANGED", "첫완료", null);

    dsl.execute(backfillSql());

    assertThat(toStatusIdOf(filled)).isEqualTo(other);
    assertThat(toStatusIdOf(priority)).isNull();
  }
}
