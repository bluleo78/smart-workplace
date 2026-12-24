package com.workplace.drive.service;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.ISSUE_ATTACHMENT;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFileVersionResponse;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveQuotaRepository;
import com.workplace.file.service.UploadSource;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueAttachmentService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3459: 첨부에서 가져온 드라이브 파일은 원본 첨부의 저장 파일이 버전 1 이다 — 새 버전을 올려도 원래 내용이 남아 내려받기·되돌리기가 되고, 영구삭제·사용량
 * 규칙은 그대로다.
 */
@Transactional
class DriveImportedFileVersionTest extends IntegrationTestBase {

  private static final String ORIGINAL = "attachment";
  private static final String SECOND = "second";

  @Autowired DSLContext dsl;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService driveFileService;
  @Autowired DriveFileRepository driveFileRepo;
  @Autowired DriveTrashService trashService;
  @Autowired DriveLinkService linkService;
  @Autowired DriveQuotaService quotaService;
  @Autowired DriveQuotaRepository quotaRepo;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepo;
  @Autowired IssueAttachmentService issueAttachmentService;

  @TempDir Path tempDir;

  /** 가져오고 새 버전을 올리는 사람. */
  private long me;

  /** 원본 첨부 파일을 올린 사람 — v1 업로더가 가져온 사람이 아니라 파일 업로더인지 가른다. */
  private long author;

  private SeededIssue issue;
  private long originalFileId;

  /** 테넌트#1 에 이슈 첨부 하나("attachment")를 만든다. */
  @BeforeEach
  void setUp() throws IOException {
    TenantContext.set(1L);
    me = TestFixtures.createHuman(dsl);
    author = TestFixtures.createHuman(dsl);
    issue = seedIssue();
    originalFileId = seedPermanentFile(blob());
    dsl.insertInto(ISSUE_ATTACHMENT)
        .set(ISSUE_ATTACHMENT.FILE_ID, originalFileId)
        .set(ISSUE_ATTACHMENT.ISSUE_ID, issue.id())
        .set(ISSUE_ATTACHMENT.ATTACHED_BY, me)
        .execute();
  }

  /** ThreadLocal 누수 방지. */
  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void 가져온_직후_이력에_v1_이_보인다() {
    DriveFileResponse imported = importInto(newSpace());

    assertThat(versionsOf(imported.id()))
        .singleElement()
        .satisfies(
            v -> {
              assertThat(v.versionNo()).isEqualTo(1);
              assertThat(v.fileId()).isEqualTo(originalFileId);
              assertThat(v.uploadedBy()).isEqualTo(author);
              assertThat(v.current()).isTrue();
            });
  }

  /** 새 버전을 더하는 두 길 — 같은 이름으로 올리기와 파일을 지정해 올리기. */
  private enum NewVersionPath {
    BY_NAME,
    BY_ID
  }

  @ParameterizedTest
  @EnumSource(NewVersionPath.class)
  void 새_버전을_올리면_원래_내용이_v1_로_남고_내려받기와_되돌리기가_된다(NewVersionPath path) throws IOException {
    long spaceId = newSpace();
    DriveFileResponse imported = importInto(spaceId);

    DriveFileResponse updated = addSecond(path, spaceId, imported);

    assertThat(updated.id()).isEqualTo(imported.id());
    assertThat(updated.versionCount()).isEqualTo(2);
    assertOriginalIsV1(imported.id());
    assertRollbackRestoresOriginal(imported.id());
  }

  @Test
  void 새_버전_전에_원본_첨부를_지워도_v1_이_남는다() throws IOException {
    long spaceId = newSpace();
    DriveFileResponse imported = importInto(spaceId);
    deleteAttachment();

    addSecond(NewVersionPath.BY_ID, spaceId, imported);

    assertOriginalIsV1(imported.id());
    assertRollbackRestoresOriginal(imported.id());
  }

  @Test
  void 새_버전_뒤에_원본_첨부를_지워도_v1_이_남는다() throws IOException {
    long spaceId = newSpace();
    DriveFileResponse imported = importInto(spaceId);
    addSecond(NewVersionPath.BY_ID, spaceId, imported);

    deleteAttachment();

    assertOriginalIsV1(imported.id());
    assertRollbackRestoresOriginal(imported.id());
  }

  /** 옛 서버(롤링 배포 중)가 가져와 버전 행 없이 남은 파일. */
  @Test
  void 버전_행_없이_남은_파일에_새_버전을_올려도_v1_이_남는다() throws IOException {
    long spaceId = newSpace();
    long driveFileId = driveFileRepo.insert(spaceId, null, originalFileId, "shared.txt");

    driveFileService.addVersion(me, driveFileId, secondSource("shared.txt"));

    assertOriginalIsV1(driveFileId);
  }

  /** 이름 정리 규칙 전에 올린 첨부는 확장자를 뒤집어 보이게 하는 문자가 저장된 이름에 남아 있다 — v1 은 그 이름 대신 정리한 이름으로 나간다. */
  @Test
  void 정리되지_않은_원본_이름의_v1_은_정리한_이름과_제_확장자로_내려받는다() throws IOException {
    dsl.update(FILE)
        .set(FILE.ORIGINAL_NAME, "invoice\u202Efdp.exe")
        .where(FILE.ID.eq(originalFileId))
        .execute();
    long spaceId = newSpace();
    DriveFileResponse imported = importInto(spaceId);
    addSecond(NewVersionPath.BY_ID, spaceId, imported);
    driveFileService.rename(me, imported.id(), "renamed.txt");

    assertThat(driveFileService.downloadVersion(me, imported.id(), 1).originalName())
        .isEqualTo("invoice_fdp.exe");
  }

  /** 휴지통 항목을 영구히 지우는 경로. */
  private enum PurgePath {
    PURGE_FILE,
    EMPTY_TRASH
  }

  @ParameterizedTest
  @EnumSource(PurgePath.class)
  void 원본_첨부를_지웠으면_영구삭제와_휴지통_비우기가_원래_파일도_만료한다(PurgePath path) throws IOException {
    long spaceId = newSpace();
    DriveFileResponse imported = importInto(spaceId);
    DriveFileResponse updated = addSecond(NewVersionPath.BY_ID, spaceId, imported);
    deleteAttachment();

    trashAndPurge(path, spaceId, imported.id());

    assertThat(expiresAtOf(originalFileId)).isNotNull();
    assertThat(expiresAtOf(updated.fileId())).isNotNull();
  }

  @ParameterizedTest
  @EnumSource(PurgePath.class)
  void 원본_첨부가_있으면_원래_파일은_만료되지_않는다(PurgePath path) throws IOException {
    long spaceId = newSpace();
    DriveFileResponse imported = importInto(spaceId);
    DriveFileResponse updated = addSecond(NewVersionPath.BY_ID, spaceId, imported);

    trashAndPurge(path, spaceId, imported.id());

    assertThat(expiresAtOf(originalFileId)).isNull();
    assertThat(expiresAtOf(updated.fileId())).isNotNull();
  }

  @Test
  void 사용량은_같은_저장_파일을_한_번만_센다() throws IOException {
    long usedBefore = quotaService.usedBytes();
    long spaceId = newSpace();
    DriveFileResponse first = importInto(spaceId);
    DriveFileResponse other = importInto(newSpace());

    assertThat(versionsOf(first.id())).hasSize(1);
    assertThat(versionsOf(other.id())).hasSize(1);
    assertThat(quotaService.usedBytes()).isEqualTo(usedBefore);

    addSecond(NewVersionPath.BY_ID, spaceId, first);

    assertThat(quotaService.usedBytes()).isEqualTo(usedBefore + SECOND.length());
    assertThat(quotaRepo.breakdown().values().stream().mapToLong(Long::longValue).sum())
        .isEqualTo(quotaRepo.sumUsedBytes());
  }

  // ─── 도우미 ────────────────────────────────────────────────────────────

  /** 이력이 [2, 1] 이고 v1 이 원본 저장 파일이며 원래 내용으로 내려받아지는지. */
  private void assertOriginalIsV1(long driveFileId) throws IOException {
    List<DriveFileVersionResponse> history = versionsOf(driveFileId);
    assertThat(history).extracting(DriveFileVersionResponse::versionNo).containsExactly(2, 1);
    assertThat(history.get(1).fileId()).isEqualTo(originalFileId);
    assertThat(contentOf(driveFileId, 1)).isEqualTo(ORIGINAL);
  }

  /** v1 로 되돌리면 v3 이 생기고 지금 내용이 원래 내용인지. */
  private void assertRollbackRestoresOriginal(long driveFileId) throws IOException {
    driveFileService.rollback(me, driveFileId, 1);

    assertThat(versionsOf(driveFileId))
        .extracting(DriveFileVersionResponse::versionNo)
        .containsExactly(3, 2, 1);
    assertThat(contentOf(driveFileId, 3)).isEqualTo(ORIGINAL);
  }

  private List<DriveFileVersionResponse> versionsOf(long driveFileId) {
    return driveFileService.listVersions(me, driveFileId);
  }

  private String contentOf(long driveFileId, int versionNo) throws IOException {
    try (InputStream in =
        driveFileService.downloadVersion(me, driveFileId, versionNo).resource().getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  private DriveFileResponse importInto(long spaceId) {
    return linkService.importAttachment(me, spaceId, null, originalFileId);
  }

  private DriveFileResponse addSecond(NewVersionPath path, long spaceId, DriveFileResponse target)
      throws IOException {
    UploadSource source = secondSource(target.name());
    return path == NewVersionPath.BY_NAME
        ? driveFileService.upload(me, spaceId, null, source)
        : driveFileService.addVersion(me, target.id(), source);
  }

  private static UploadSource secondSource(String name) {
    return UploadSource.ofBytes(name, "text/plain", SECOND.getBytes(StandardCharsets.UTF_8));
  }

  private void deleteAttachment() {
    issueAttachmentService.delete(me, issue.projectKey(), 1, originalFileId);
  }

  private void trashAndPurge(PurgePath path, long spaceId, long driveFileId) {
    driveFileService.delete(me, driveFileId);
    switch (path) {
      case PURGE_FILE -> trashService.purgeFile(me, driveFileId);
      case EMPTY_TRASH -> trashService.emptyTrash(me, spaceId);
    }
  }

  /** 프로젝트 키와 이슈 id(번호는 1). */
  private record SeededIssue(String projectKey, long id) {}

  private SeededIssue seedIssue() {
    var proj =
        projectService.create(
            me, new CreateProjectRequest(TestFixtures.uniqueProjectKey("WI"), "P-3459", "x"));
    long issueId =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "가져온 첨부", null, "MID", null, me).id();
    return new SeededIssue(proj.key(), issueId);
  }

  private OffsetDateTime expiresAtOf(long fileId) {
    return dsl.select(FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.EXPIRES_AT);
  }

  /** 디스크에 실제 blob 을 만든다(절대경로 — FileStore 가 레거시 경로로 다룬다). */
  private Path blob() throws IOException {
    Path p = tempDir.resolve("blob-" + suffix() + ".txt");
    Files.writeString(p, ORIGINAL);
    return p;
  }

  private long seedPermanentFile(Path blob) {
    return dsl.insertInto(FILE)
        .set(FILE.ORIGINAL_NAME, "shared.txt")
        .set(FILE.STORED_NAME, blob.getFileName().toString())
        .set(FILE.STORAGE_PATH, blob.toString())
        .set(FILE.MIME_TYPE, "text/plain")
        .set(FILE.SIZE_BYTES, (long) ORIGINAL.length())
        .set(FILE.CATEGORY, "ATTACHMENT")
        .set(FILE.UPLOADED_BY, author)
        .returning(FILE.ID)
        .fetchOne()
        .getId();
  }

  private long newSpace() {
    return spaceService.createTeamSpace(me, "가져오기-" + suffix()).id();
  }

  private static String suffix() {
    return UUID.randomUUID().toString().replace("-", "").substring(0, 8);
  }
}
