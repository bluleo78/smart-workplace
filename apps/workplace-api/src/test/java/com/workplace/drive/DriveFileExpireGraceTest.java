// DriveFileExpireGraceTest.java — 드라이브 영구 삭제가 거는 만료가 본문 이미지의 강등 유예를 지키는지(WP-3460)
package com.workplace.drive;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.ISSUE_BODY_IMAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3460: 본문에서 뺀(강등) 노트 첨부·이슈 본문 이미지의 file 은 드라이브 사본을 영구 삭제해도 「뺀 때 + 유예」에 만료된다. 유예가 지났거나 강등 행이 없으면
 * 지금 만료하고, 어느 한 곳에 아직 보이면 만료를 걸지 않는다.
 *
 * <p>영구 삭제 경로 전부가 지나는 {@link DriveFileRepository#expireFiles} 를 직접 부른다. 테넌트#1 트랜잭션 안에서 돌고 롤백된다.
 */
@Transactional
class DriveFileExpireGraceTest extends IntegrationTestBase {

  /** 노트·이슈 본문 이미지의 기본 강등 유예(시간). */
  private static final int GRACE_HOURS = 168;

  @Autowired DSLContext dsl;
  @Autowired DriveFileRepository driveFileRepository;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepo;

  private long me;

  /** 강등 시각의 기준 — DB 정밀도(마이크로초)에 맞춰 자른다. */
  private OffsetDateTime now;

  /** RLS GUC — 모든 시드를 테넌트#1 로. */
  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    me = TestFixtures.createHuman(dsl);
    now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.MICROS);
  }

  /** ThreadLocal 누수 방지. */
  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void 유예중인_노트_첨부는_유예가_끝나는_시각에_만료된다() {
    long fileId = seedFile();
    OffsetDateTime demotedAt = now.minusHours(1);
    seedWikiAttachment(fileId, demotedAt);

    driveFileRepository.expireFiles(List.of(fileId));

    assertGraceEnd(fileId, demotedAt);
  }

  @Test
  void 유예중인_이슈_본문_이미지는_유예가_끝나는_시각에_만료된다() {
    long fileId = seedFile();
    OffsetDateTime demotedAt = now.minusHours(1);
    seedBodyImage(fileId, demotedAt);

    driveFileRepository.expireFiles(List.of(fileId));

    assertGraceEnd(fileId, demotedAt);
  }

  @Test
  void 유예가_지났으면_바로_만료된다() {
    long wikiFile = seedFile();
    seedWikiAttachment(wikiFile, now.minusHours(GRACE_HOURS + 1));
    long bodyFile = seedFile();
    seedBodyImage(bodyFile, now.minusHours(GRACE_HOURS + 1));

    driveFileRepository.expireFiles(List.of(wikiFile, bodyFile));

    assertExpiresNow(wikiFile);
    assertExpiresNow(bodyFile);
  }

  @Test
  void 두_곳에서_강등됐으면_늦게_끝나는_유예를_따른다() {
    long fileId = seedFile();
    seedWikiAttachment(fileId, now.minusHours(100));
    OffsetDateTime later = now.minusHours(10);
    seedBodyImage(fileId, later);

    driveFileRepository.expireFiles(List.of(fileId));

    assertGraceEnd(fileId, later);
  }

  @Test
  void 한쪽에_아직_보이면_만료를_걸지_않는다() {
    long fileId = seedFile();
    seedWikiAttachment(fileId, now.minusHours(1));
    seedBodyImage(fileId, null);

    driveFileRepository.expireFiles(List.of(fileId));

    assertThat(expiresAtOf(fileId)).isNull();
  }

  @Test
  void 여러_file_을_한번에_만료해도_각자의_시각이다() {
    long inGrace = seedFile();
    OffsetDateTime demotedAt = now.minusHours(1);
    seedWikiAttachment(inGrace, demotedAt);
    long graceOver = seedFile();
    seedWikiAttachment(graceOver, now.minusHours(GRACE_HOURS + 1));
    long plain = seedFile();

    driveFileRepository.expireFiles(List.of(inGrace, graceOver, plain));

    assertGraceEnd(inGrace, demotedAt);
    assertExpiresNow(graceOver);
    assertExpiresNow(plain);
  }

  // ─── 도우미 ────────────────────────────────────────────────────────────

  /** 만료 시각이 「강등 시각 + 유예」인지. */
  private void assertGraceEnd(long fileId, OffsetDateTime demotedAt) {
    assertThat(expiresAtOf(fileId))
        .isCloseTo(demotedAt.plusHours(GRACE_HOURS), within(1, ChronoUnit.SECONDS));
  }

  /** 만료 시각이 지금인지(NULL 이 아니다) — 시드가 느려도 흔들리지 않게 테스트 시작과 단언 시점 사이로 본다. */
  private void assertExpiresNow(long fileId) {
    assertThat(expiresAtOf(fileId)).isNotNull().isBetween(now, OffsetDateTime.now(ZoneOffset.UTC));
  }

  /** file 행의 만료 시각(없으면 null). */
  private OffsetDateTime expiresAtOf(long fileId) {
    return dsl.select(FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.EXPIRES_AT);
  }

  /** 만료 없는 이미지 file 행. */
  private long seedFile() {
    String name = "eg-" + suffix() + ".png";
    return dsl.insertInto(FILE)
        .set(FILE.ORIGINAL_NAME, name)
        .set(FILE.STORED_NAME, name)
        .set(FILE.STORAGE_PATH, name)
        .set(FILE.MIME_TYPE, "image/png")
        .set(FILE.SIZE_BYTES, 10L)
        .set(FILE.CATEGORY, "IMAGE")
        .set(FILE.UPLOADED_BY, me)
        .returning(FILE.ID)
        .fetchOne()
        .getId();
  }

  /** 새 노트 페이지의 첨부 매핑 — `demotedAt` 이 null 이면 보이는 첨부. */
  private void seedWikiAttachment(long fileId, OffsetDateTime demotedAt) {
    long space =
        dsl.insertInto(WIKI_SPACE)
            .set(WIKI_SPACE.TYPE, "TEAM")
            .set(WIKI_SPACE.NAME, "eg-" + suffix())
            .set(WIKI_SPACE.OWNER_ID, me)
            .returning(WIKI_SPACE.ID)
            .fetchOne()
            .getId();
    long page =
        dsl.insertInto(WIKI_PAGE)
            .set(WIKI_PAGE.SPACE_ID, space)
            .set(WIKI_PAGE.TITLE, "p")
            .returning(WIKI_PAGE.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(WIKI_PAGE_ATTACHMENT)
        .set(WIKI_PAGE_ATTACHMENT.FILE_ID, fileId)
        .set(WIKI_PAGE_ATTACHMENT.PAGE_ID, page)
        .set(WIKI_PAGE_ATTACHMENT.ATTACHED_BY, me)
        .set(WIKI_PAGE_ATTACHMENT.DEMOTED_AT, demotedAt)
        .execute();
  }

  /** 새 프로젝트 이슈의 본문 이미지 매핑 — `demotedAt` 이 null 이면 보이는 첨부. */
  private void seedBodyImage(long fileId, OffsetDateTime demotedAt) {
    String key = TestFixtures.uniqueProjectKey("EG");
    ProjectResponse proj = projectService.create(me, new CreateProjectRequest(key, "P-grace", "x"));
    long issueId =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "본문", null, "MID", null, me).id();
    dsl.insertInto(ISSUE_BODY_IMAGE)
        .set(ISSUE_BODY_IMAGE.FILE_ID, fileId)
        .set(ISSUE_BODY_IMAGE.PROJECT_ID, proj.id())
        .set(ISSUE_BODY_IMAGE.ISSUE_ID, issueId)
        .set(ISSUE_BODY_IMAGE.UPLOADED_BY, me)
        .set(ISSUE_BODY_IMAGE.DEMOTED_AT, demotedAt)
        .execute();
  }

  /** 이름·키 충돌을 피하는 8자 무작위 접미사. */
  private static String suffix() {
    return UUID.randomUUID().toString().replace("-", "").substring(0, 8);
  }
}
