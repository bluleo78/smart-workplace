// DrivePurgeDemotedGraceTest.java — 드라이브 영구 삭제 경로마다 본문에서 뺀 이미지가 유예를 지키고, 본문에 되돌리면 다시 영구가
// 되는지(WP-3460)
package com.workplace.file.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_BODY_IMAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.jooq.Tables.WIKI_SPACE_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveLinkService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.drive.service.DriveTrashService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.IssueBodyImageResponse;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueBodyImageService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.WikiAttachmentResponse;
import com.workplace.wiki.service.WikiAttachmentService;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3460: 「드라이브로 저장」한 노트 이미지·이슈 본문 이미지를 본문에서 뺀 뒤 드라이브 사본을 영구 삭제하는 실제 경로(휴지통 비우기·파일 영구 삭제·폴더 영구
 * 삭제·보존기간 정리·공간 삭제)마다, 유예 안에는 남아 되돌릴 수 있고 유예가 지났으면 바로 회수되는지 끝까지 확인한다.
 *
 * <p>스윕은 package-private {@code cleanupExpiredForCurrentTenant} 를 직접 부르므로 file.service 패키지에 둔다.
 * 테넌트#1 트랜잭션 안에서 돌고 롤백된다.
 */
@Transactional
class DrivePurgeDemotedGraceTest extends IntegrationTestBase {

  /** 노트·이슈 본문 이미지의 기본 강등 유예(시간). */
  private static final int GRACE_HOURS = 168;

  /** 드라이브 사본이 영구 삭제되는 경로. */
  enum PurgePath {
    EMPTY_TRASH,
    PURGE_FILE,
    PURGE_FOLDER,
    PURGE_EXPIRED,
    DELETE_SPACE
  }

  @Autowired DSLContext dsl;
  @Autowired FileCleanupService cleanup;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService driveFileService;
  @Autowired DriveFolderService folderService;
  @Autowired DriveTrashService trashService;
  @Autowired DriveLinkService linkService;
  @Autowired ProjectService projectService;
  @Autowired ProjectRepository projectRepo;
  @Autowired IssueRepository issueRepo;
  @Autowired WikiAttachmentService wikiAttachmentService;
  @Autowired IssueBodyImageService bodyImageService;

  @TempDir Path tempDir;

  private long me;

  /** RLS GUC — 모든 시드·삭제를 테넌트#1 로. 호출자는 테스트마다 새 사람. */
  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    me = TestFixtures.createHuman(dsl);
  }

  /** ThreadLocal 누수 방지. */
  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 유예 안의 영구 삭제는 유예 끝 만료만 걸어 스윕 뒤에도 남고, 본문에 되돌리면 만료·강등 표시가 모두 풀린다. */
  @ParameterizedTest
  @EnumSource(PurgePath.class)
  void 유예_안에_영구삭제하면_스윕_뒤에도_남고_본문에_되돌리면_다시_영구가_된다(PurgePath path) throws IOException {
    Seed seed = seedRemovedImages();
    OffsetDateTime wikiDemotedAt = wikiDemotedAt(seed.wikiFile());
    OffsetDateTime bodyDemotedAt = bodyDemotedAt(seed.bodyFile());
    assertThat(expiresAtOf(seed.wikiFile())).as("드라이브가 쓰는 동안은 만료 없음").isNull();
    assertThat(expiresAtOf(seed.bodyFile())).as("드라이브가 쓰는 동안은 만료 없음").isNull();

    purge(path, seed);

    assertDriveCopiesGone(seed);
    assertGraceEnd(seed.wikiFile(), wikiDemotedAt);
    assertGraceEnd(seed.bodyFile(), bodyDemotedAt);
    cleanup.cleanupExpiredForCurrentTenant();
    assertKept(seed);

    saveWikiBody(seed.pageId(), wikiBodyOf(seed));
    String issueBody = issueBodyOf(seed);
    saveIssueBody(seed, "", issueBody);

    assertThat(expiresAtOf(seed.wikiFile())).isNull();
    assertThat(expiresAtOf(seed.bodyFile())).isNull();
    assertThat(wikiDemotedAt(seed.wikiFile())).isNull();
    assertThat(bodyDemotedAt(seed.bodyFile())).isNull();
    cleanup.cleanupExpiredForCurrentTenant();
    assertKept(seed);
  }

  /** 유예가 지난 뒤의 영구 삭제는 지금 만료를 걸어 다음 스윕이 file·원본을 회수한다. */
  @ParameterizedTest
  @EnumSource(PurgePath.class)
  void 유예가_지난_뒤_영구삭제하면_바로_회수된다(PurgePath path) throws IOException {
    Seed seed = seedRemovedImages();
    OffsetDateTime longAgo = OffsetDateTime.now(ZoneOffset.UTC).minusHours(GRACE_HOURS + 1);
    dsl.update(WIKI_PAGE_ATTACHMENT)
        .set(WIKI_PAGE_ATTACHMENT.DEMOTED_AT, longAgo)
        .where(WIKI_PAGE_ATTACHMENT.FILE_ID.eq(seed.wikiFile()))
        .execute();
    dsl.update(ISSUE_BODY_IMAGE)
        .set(ISSUE_BODY_IMAGE.DEMOTED_AT, longAgo)
        .where(ISSUE_BODY_IMAGE.FILE_ID.eq(seed.bodyFile()))
        .execute();

    purge(path, seed);

    assertDriveCopiesGone(seed);
    cleanup.cleanupExpiredForCurrentTenant();
    assertThat(dsl.fetchExists(FILE, FILE.ID.in(seed.wikiFile(), seed.bodyFile()))).isFalse();
    assertThat(seed.wikiBlob()).doesNotExist();
    assertThat(seed.bodyBlob()).doesNotExist();
  }

  // ─── 도우미 ────────────────────────────────────────────────────────────

  /** 본문에서 뺀 노트 이미지·이슈 본문 이미지와 그 드라이브 사본이 놓인 자리. */
  private record Seed(
      long pageId,
      long wikiFile,
      Path wikiBlob,
      ProjectRow project,
      long issueId,
      long bodyFile,
      Path bodyBlob,
      long spaceId,
      Long folderId,
      long wikiCopy,
      long bodyCopy) {}

  /**
   * 노트·이슈 본문에 실린 이미지를 같은 드라이브 폴더로 가져온 뒤 실제 서비스로 본문에서 뺀다. 저장된 본문에도 뺀 상태를 반영한다 — URL 이 남으면 보존 정책이 살려
   * 거짓 통과한다.
   */
  private Seed seedRemovedImages() throws IOException {
    long pageId = seedWikiPage();
    Path wikiBlob = blob();
    long wikiFile = seedPermanentFile(wikiBlob);
    dsl.insertInto(WIKI_PAGE_ATTACHMENT)
        .set(WIKI_PAGE_ATTACHMENT.FILE_ID, wikiFile)
        .set(WIKI_PAGE_ATTACHMENT.PAGE_ID, pageId)
        .set(WIKI_PAGE_ATTACHMENT.ATTACHED_BY, me)
        .execute();

    String key = TestFixtures.uniqueProjectKey("DG");
    ProjectResponse created =
        projectService.create(me, new CreateProjectRequest(key, "P-grace", "x"));
    ProjectRow project = projectRepo.findByKey(created.key()).orElseThrow();
    Path bodyBlob = blob();
    long bodyFile = seedPermanentFile(bodyBlob);
    String issueBody = "![](" + IssueBodyImageResponse.urlOf(created.key(), bodyFile) + ")";
    long issueId =
        IssueSeeds.insert(issueRepo, baseDsl, created.id(), 1, "본문", issueBody, "MID", null, me)
            .id();
    dsl.insertInto(ISSUE_BODY_IMAGE)
        .set(ISSUE_BODY_IMAGE.FILE_ID, bodyFile)
        .set(ISSUE_BODY_IMAGE.PROJECT_ID, created.id())
        .set(ISSUE_BODY_IMAGE.ISSUE_ID, issueId)
        .set(ISSUE_BODY_IMAGE.UPLOADED_BY, me)
        .execute();

    long spaceId = spaceService.createTeamSpace(me, "dg-" + suffix()).id();
    long folderId = folderService.create(me, spaceId, null, "f-" + suffix()).id();
    long wikiCopy = linkService.importAttachment(me, spaceId, folderId, wikiFile).id();
    long bodyCopy = linkService.importAttachment(me, spaceId, folderId, bodyFile).id();

    Seed seed =
        new Seed(
            pageId, wikiFile, wikiBlob, project, issueId, bodyFile, bodyBlob, spaceId, folderId,
            wikiCopy, bodyCopy);
    saveWikiBody(pageId, "");
    saveIssueBody(seed, issueBody, "");
    return seed;
  }

  /** 드라이브 사본 두 개를 지정한 경로로 영구 삭제한다. */
  private void purge(PurgePath path, Seed seed) {
    switch (path) {
      case EMPTY_TRASH -> {
        trashCopies(seed);
        trashService.emptyTrash(me, seed.spaceId());
      }
      case PURGE_FILE -> {
        trashCopies(seed);
        trashService.purgeFile(me, seed.wikiCopy());
        trashService.purgeFile(me, seed.bodyCopy());
      }
      case PURGE_FOLDER -> {
        folderService.delete(me, seed.folderId());
        trashService.purgeFolder(me, seed.folderId());
      }
      case PURGE_EXPIRED -> {
        trashCopies(seed);
        trashService.purgeExpired(OffsetDateTime.now(ZoneOffset.UTC).plusMinutes(1));
      }
      case DELETE_SPACE -> spaceService.deleteTeamSpace(me, seed.spaceId());
    }
  }

  /** 사본 두 개를 휴지통에 넣는다. */
  private void trashCopies(Seed seed) {
    driveFileService.delete(me, seed.wikiCopy());
    driveFileService.delete(me, seed.bodyCopy());
  }

  /** 노트 이미지를 실은 본문. */
  private String wikiBodyOf(Seed seed) {
    return "![](" + WikiAttachmentResponse.urlOf(seed.pageId(), seed.wikiFile()) + ")";
  }

  /** 이슈 본문 이미지를 실은 본문. */
  private String issueBodyOf(Seed seed) {
    return "![](" + IssueBodyImageResponse.urlOf(seed.project().key(), seed.bodyFile()) + ")";
  }

  /** 노트 본문 저장 + 첨부 연결 동기화. */
  private void saveWikiBody(long pageId, String body) {
    dsl.update(WIKI_PAGE).set(WIKI_PAGE.BODY, body).where(WIKI_PAGE.ID.eq(pageId)).execute();
    wikiAttachmentService.syncReferences(pageId, body);
  }

  /** 이슈 본문 저장 + 이미지 연결 동기화. */
  private void saveIssueBody(Seed seed, String before, String after) {
    dsl.update(ISSUE).set(ISSUE.BODY, after).where(ISSUE.ID.eq(seed.issueId())).execute();
    bodyImageService.syncIssueImages(seed.project(), seed.issueId(), me, before, after);
  }

  /** drive_file 행이 모두 지워졌는지. */
  private void assertDriveCopiesGone(Seed seed) {
    assertThat(dsl.fetchExists(DRIVE_FILE, DRIVE_FILE.ID.in(seed.wikiCopy(), seed.bodyCopy())))
        .isFalse();
  }

  /** file 행·정션 행·디스크 blob 이 모두 남아 있는지. */
  private void assertKept(Seed seed) {
    assertThat(dsl.fetchCount(FILE, FILE.ID.in(seed.wikiFile(), seed.bodyFile()))).isEqualTo(2);
    assertThat(
            dsl.fetchExists(WIKI_PAGE_ATTACHMENT, WIKI_PAGE_ATTACHMENT.FILE_ID.eq(seed.wikiFile())))
        .isTrue();
    assertThat(dsl.fetchExists(ISSUE_BODY_IMAGE, ISSUE_BODY_IMAGE.FILE_ID.eq(seed.bodyFile())))
        .isTrue();
    assertThat(seed.wikiBlob()).exists();
    assertThat(seed.bodyBlob()).exists();
  }

  /** 만료 시각이 「뺀 때 + 유예」인지. */
  private void assertGraceEnd(long fileId, OffsetDateTime demotedAt) {
    assertThat(demotedAt).as("강등 표시").isNotNull();
    assertThat(expiresAtOf(fileId))
        .isCloseTo(demotedAt.plusHours(GRACE_HOURS), within(1, ChronoUnit.SECONDS));
  }

  /** file 행의 만료 시각(없으면 null). */
  private OffsetDateTime expiresAtOf(long fileId) {
    return dsl.select(FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.EXPIRES_AT);
  }

  /** 노트 첨부 매핑의 강등 시각(강등 아니면 null). */
  private OffsetDateTime wikiDemotedAt(long fileId) {
    return dsl.select(WIKI_PAGE_ATTACHMENT.DEMOTED_AT)
        .from(WIKI_PAGE_ATTACHMENT)
        .where(WIKI_PAGE_ATTACHMENT.FILE_ID.eq(fileId))
        .fetchOne(WIKI_PAGE_ATTACHMENT.DEMOTED_AT);
  }

  /** 본문 이미지 매핑의 강등 시각(강등 아니면 null). */
  private OffsetDateTime bodyDemotedAt(long fileId) {
    return dsl.select(ISSUE_BODY_IMAGE.DEMOTED_AT)
        .from(ISSUE_BODY_IMAGE)
        .where(ISSUE_BODY_IMAGE.FILE_ID.eq(fileId))
        .fetchOne(ISSUE_BODY_IMAGE.DEMOTED_AT);
  }

  /** 내가 OWNER 인 노트 공간의 페이지 하나. */
  private long seedWikiPage() {
    long space =
        dsl.insertInto(WIKI_SPACE)
            .set(WIKI_SPACE.TYPE, "TEAM")
            .set(WIKI_SPACE.NAME, "dg-" + suffix())
            .set(WIKI_SPACE.OWNER_ID, me)
            .returning(WIKI_SPACE.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(WIKI_SPACE_MEMBER)
        .set(WIKI_SPACE_MEMBER.SPACE_ID, space)
        .set(WIKI_SPACE_MEMBER.USER_ID, me)
        .set(WIKI_SPACE_MEMBER.ROLE, "OWNER")
        .execute();
    return dsl.insertInto(WIKI_PAGE)
        .set(WIKI_PAGE.SPACE_ID, space)
        .set(WIKI_PAGE.TITLE, "p")
        .returning(WIKI_PAGE.ID)
        .fetchOne()
        .getId();
  }

  /** 본문에 실려 영구가 된 이미지 file 행(만료 없음) — 디스크 blob 을 가리킨다. */
  private long seedPermanentFile(Path blob) {
    return dsl.insertInto(FILE)
        .set(FILE.ORIGINAL_NAME, "img-" + suffix() + ".png")
        .set(FILE.STORED_NAME, blob.getFileName().toString())
        .set(FILE.STORAGE_PATH, blob.toString())
        .set(FILE.MIME_TYPE, "image/png")
        .set(FILE.SIZE_BYTES, 10L)
        .set(FILE.CATEGORY, "IMAGE")
        .set(FILE.UPLOADED_BY, me)
        .returning(FILE.ID)
        .fetchOne()
        .getId();
  }

  /** 디스크에 실제 blob 을 만든다(절대경로 — FileStore 가 레거시 경로로 다룬다). */
  private Path blob() throws IOException {
    Path p = tempDir.resolve("blob-" + suffix() + ".png");
    Files.writeString(p, "image");
    return p;
  }

  /** 이름·키 충돌을 피하는 8자 무작위 접미사. */
  private static String suffix() {
    return UUID.randomUUID().toString().replace("-", "").substring(0, 8);
  }
}
