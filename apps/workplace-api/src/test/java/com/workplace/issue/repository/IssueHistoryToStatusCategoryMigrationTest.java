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
 * WP-3017 V407 — 옛 STATUS_CHANGED 이력의 to_status_category 채우기. Flyway 는 이미 돌았으므로 마이그레이션 파일의 마커 사이
 * UPDATE 문을 시드 위에 다시 돌려 본다(같은 문장을 테스트한다). 시드는 to_status_category 가 NULL 인 옛 행이다.
 */
@Transactional
class IssueHistoryToStatusCategoryMigrationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;

  private long projectId;
  private long issueId;
  private long userId;
  private long doneId;

  /** V407 의 채우기 문장 — `-- @wp3017-backfill-begin` 과 `-- @wp3017-backfill-end` 사이. */
  private static String backfillSql() throws IOException {
    String all =
        new ClassPathResource("db/migration/V407__issue_history_to_status_category_backfill.sql")
            .getContentAsString(StandardCharsets.UTF_8);
    int begin = all.indexOf("-- @wp3017-backfill-begin");
    int end = all.indexOf("-- @wp3017-backfill-end");
    return all.substring(all.indexOf('\n', begin) + 1, end).strip();
  }

  /** 프로젝트·이슈와, DONE 상태(position 100)를 포함한 상태 몇 개를 시드한다. */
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
    doneId = status("끝남", "DONE", 100);
    long todo = status("할일", "TODO", 1);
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

  /** 옛 행 시드 — to_status_category 는 NULL 이거나 지정한 값. */
  private long history(String eventType, Long toStatusId, String category) {
    return ((Number)
            dsl.fetchValue(
                "INSERT INTO issue_history (issue_id, actor_id, event_type, to_value, to_status_id,"
                    + " to_status_category) VALUES (?, ?, ?, 'x', ?, ?) RETURNING id",
                issueId,
                userId,
                eventType,
                toStatusId,
                category))
        .longValue();
  }

  private String categoryOf(long historyId) {
    return (String)
        dsl.fetchValue("SELECT to_status_category FROM issue_history WHERE id = ?", historyId);
  }

  /** to_status_id 가 가리키는 상태가 있으면 그 상태의 범주로 채운다. */
  @Test
  void backfill_fillsCategoryFromExistingStatus() throws IOException {
    long h = history("STATUS_CHANGED", doneId, null);

    dsl.execute(backfillSql());

    assertThat(categoryOf(h)).isEqualTo("DONE");
  }

  /** 존재하지 않는(이미 지워진) 상태 id 는 NULL 로 남는다. */
  @Test
  void backfill_missingStatus_staysNull() throws IOException {
    long h = history("STATUS_CHANGED", 987654321L, null);

    dsl.execute(backfillSql());

    assertThat(categoryOf(h)).isNull();
  }

  /** 이미 범주가 있는 행은 그 값을 유지하고, STATUS_CHANGED 가 아닌 행은 NULL 로 남는다. */
  @Test
  void backfill_leavesFilledAndOtherEvents() throws IOException {
    long filled = history("STATUS_CHANGED", doneId, "CANCELED");
    long priority = history("PRIORITY_CHANGED", doneId, null);

    dsl.execute(backfillSql());

    assertThat(categoryOf(filled)).isEqualTo("CANCELED");
    assertThat(categoryOf(priority)).isNull();
  }
}
