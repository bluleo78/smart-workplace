package com.workplace.devlink.repository;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2343 프로젝트 개발 연동 설정(enabled·auto_status) 저장 계층 테스트 — {@link DevLinkRepository#upsertSettings} 가
 * null 인자를 건드리지 않고, 행이 없으면 기본값(조회 켬·상태 자동 변경 끔)으로 만들며, 동기화 결과 기록({@code upsertSync})이 두 설정을 지우지 않는지
 * 본다. {@code @Transactional} 이라 끝나면 롤백된다.
 */
@Transactional
class DevLinkRepositorySettingsTest extends IntegrationTestBase {

  @Autowired DevLinkRepository repository;
  @Autowired ProjectService projectService;
  @Autowired DSLContext dsl;

  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    long owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    String key = uniqueProjectKey("DS");
    projectService.create(owner, new CreateProjectRequest(key, "설정", "x"));
    projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
  }

  /** 행이 없으면 findSync 는 empty, 조회만 끄면 행이 생기고 상태 자동 변경은 기본(끔)이다. */
  @Test
  void upsertSettings_createsRowWithDefaults() {
    assertThat(repository.findSync(projectId)).isEmpty();

    repository.upsertSettings(projectId, false, null);

    var s = repository.findSync(projectId).orElseThrow();
    assertThat(s.enabled()).isFalse();
    assertThat(s.autoStatus()).isFalse();
  }

  /** 행이 없을 때 상태 자동 변경만 켜면 조회는 기본(켬)으로 만들어진다. */
  @Test
  void upsertSettings_autoStatusOnly_defaultsEnabledTrue() {
    repository.upsertSettings(projectId, null, true);

    var s = repository.findSync(projectId).orElseThrow();
    assertThat(s.enabled()).isTrue();
    assertThat(s.autoStatus()).isTrue();
  }

  /** null 인자는 바꾸지 않는다 — enabled 는 그대로 false 이고 autoStatus 만 켜진다. */
  @Test
  void upsertSettings_nullLeavesOtherValue() {
    repository.upsertSettings(projectId, false, null);

    repository.upsertSettings(projectId, null, true);

    var s = repository.findSync(projectId).orElseThrow();
    assertThat(s.enabled()).isFalse();
    assertThat(s.autoStatus()).isTrue();
  }

  /** 동기화 결과 기록(upsertSync)은 두 설정 값을 지우지 않는다. */
  @Test
  void upsertSync_keepsSettings() {
    repository.upsertSettings(projectId, false, true);

    repository.upsertSync(
        projectId,
        Instant.parse("2026-12-04T03:00:00Z"),
        Instant.parse("2026-12-04T03:00:00Z"),
        null,
        "https://x/y");

    var s = repository.findSync(projectId).orElseThrow();
    assertThat(s.enabled()).isFalse();
    assertThat(s.autoStatus()).isTrue();
    assertThat(s.lastSyncedAt()).isEqualTo(Instant.parse("2026-12-04T03:00:00Z"));
  }
}
