package com.workplace.label.repository;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** LabelRepository 통합 테스트 — insert/findByProject/findByIds 검증. */
@Transactional
class LabelRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired LabelRepository labelRepository;
  @Autowired ProjectService projectService;

  /** USER 역할 가진 사용자 직접 INSERT. */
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

  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  @Test
  void insert_and_find_by_project_returns_all_for_that_project() {
    Long owner = createUser("la");
    ProjectResponse p1 =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PA"), "Proj A", "x"));
    ProjectResponse p2 =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PB"), "Proj B", "x"));
    labelRepository.insert(p1.id(), "버그", "RED", null);
    labelRepository.insert(p1.id(), "개선", "GREEN", null);
    labelRepository.insert(p2.id(), "버그", "RED", null);

    var rows = labelRepository.findByProject(p1.id());
    assertThat(rows).hasSize(2);
  }

  @Test
  void find_by_ids_returns_only_matching() {
    Long owner = createUser("lb");
    ProjectResponse p1 =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PC"), "Proj C", "x"));
    var a = labelRepository.insert(p1.id(), "라벨A", "RED", null);
    var b = labelRepository.insert(p1.id(), "라벨B", "BLUE", null);

    var rows = labelRepository.findByIds(List.of(a.id(), b.id()));
    assertThat(rows).hasSize(2);
  }

  /** WP-3449: 라벨 목록은 한글 먼저인 이름순이다. 라벨 이름은 대소문자만 달라도 겹쳐 Bob 은 뺀다. */
  @Test
  void find_by_project_orders_korean_first() {
    Long owner = createUser("lc");
    ProjectResponse p =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PD"), "Proj D", "x"));
    NameOrderSamples.INPUT_CASE_UNIQUE.forEach(n -> labelRepository.insert(p.id(), n, "RED", null));

    assertThat(labelRepository.findByProject(p.id()))
        .extracting(r -> r.name())
        .containsExactlyElementsOf(NameOrderSamples.SORTED_CASE_UNIQUE);
  }
}
