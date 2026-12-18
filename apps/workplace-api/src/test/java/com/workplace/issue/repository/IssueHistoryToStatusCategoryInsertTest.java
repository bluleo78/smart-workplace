package com.workplace.issue.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3017 — insertStatusChanged 가 같은 INSERT 에서 이후 상태의 범주(to_status_category)를 채운다. 상태 id 가 없거나 없는
 * 상태를 가리키면 NULL 이고 예외도 없다. {@code @Transactional} 이라 끝나면 롤백된다.
 */
@Transactional
class IssueHistoryToStatusCategoryInsertTest extends IntegrationTestBase {

  @Autowired IssueHistoryRepository historyRepository;
  @Autowired DSLContext dsl;

  private long issueId;
  private long doneId;

  /** 프로젝트·이슈와 DONE 상태 하나를 시드한다. */
  @BeforeEach
  void seed() {
    dsl.execute("SELECT set_config('app.tenant_id', '1', true)");
    long userId = TestFixtures.createHuman(dsl);
    String key = TestFixtures.uniqueProjectKey("IC");
    long projectId =
        ((Number)
                dsl.fetchValue(
                    "INSERT INTO project (key, name, owner_id, type, is_default)"
                        + " VALUES (?, ?, ?, 'TEAM', false) RETURNING id",
                    key,
                    "범주-" + key,
                    userId))
            .longValue();
    doneId = status(projectId, "끝남", "DONE", 100);
    long todo = status(projectId, "할일", "TODO", 1);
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

  private long status(long projectId, String name, String category, int position) {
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

  private String lastCategory() {
    return (String)
        dsl.fetchValue(
            "SELECT to_status_category FROM issue_history WHERE issue_id = ? ORDER BY id DESC"
                + " LIMIT 1",
            issueId);
  }

  /** 상태 id 가 있으면 그 상태의 범주가 같은 INSERT 로 남는다. */
  @Test
  void insertStatusChanged_fillsCategoryOfStatus() {
    historyRepository.insertStatusChanged(issueId, null, null, "할일", "끝남", doneId, null);

    assertThat(lastCategory()).isEqualTo("DONE");
  }

  /** 상태 id 가 null 이거나 없는 상태면 범주는 NULL 이고 예외 없이 남는다. */
  @Test
  void insertStatusChanged_unknownOrNullStatusId_leavesCategoryNull() {
    historyRepository.insertStatusChanged(issueId, null, null, "a", "b", null, null);
    assertThat(lastCategory()).isNull();

    historyRepository.insertStatusChanged(issueId, null, null, "a", "c", 987654321L, null);
    assertThat(lastCategory()).isNull();
  }
}
