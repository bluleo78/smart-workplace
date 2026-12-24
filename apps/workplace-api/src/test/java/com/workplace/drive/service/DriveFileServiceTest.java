package com.workplace.drive.service;

import static com.workplace.drive.service.DriveExistenceHiding.assertHiddenLikeMissing;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveSpaceResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.repository.DriveFileVersionRepository;
import com.workplace.file.service.FileUploadService;
import com.workplace.file.service.FileUploadService.FileContentResult;
import com.workplace.file.service.UploadSource;
import com.workplace.fileai.repository.WorkerJobRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import javax.imageio.ImageIO;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class DriveFileServiceTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService fileService;
  @Autowired FileUploadService fileUploadService;
  @Autowired DriveFolderService folderService;
  @Autowired DriveQuotaService quotaService;
  @Autowired DriveFileVersionRepository versionsRepo;
  @Autowired WorkerJobRepository jobRepo;

  /** drive 복사(copyFile)는 TenantContext 를 요구한다 — 테스트에선 tenant#1 로 고정. */
  @BeforeEach
  void setTenantContext() {
    TenantContext.set(1L);
  }

  /** ThreadLocal 누수 방지. */
  @AfterEach
  void clearTenantContext() {
    TenantContext.clear();
  }

  private long seedUser() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "fi_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Fi" + s)
            .set(USER.EMAIL, "fi_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // 테넌트#1 ACTIVE 멤버십 — MembershipGuard(#713) 가 addMember 대상의 테넌트 소속을 검증하므로 필요.
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  private MockMultipartFile txt() {
    return new MockMultipartFile("file", "memo.txt", "text/plain", "hello".getBytes());
  }

  private MockMultipartFile png() throws Exception {
    BufferedImage img = new BufferedImage(300, 200, BufferedImage.TYPE_INT_RGB);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(img, "png", out);
    return new MockMultipartFile("file", "pic.png", "image/png", out.toByteArray());
  }

  /** 썸네일까지 만든 이미지 출처 — 이 클래스는 트랜잭션 안이라, 운영처럼 먼저 써 두는 경로를 거쳐야 썸네일이 생긴다(WP-3262). */
  private UploadSource stagedPng() throws Exception {
    return fileUploadService.stageForDrive(UploadSource.of(png()), 1024L * 1024 * 1024);
  }

  /** 이미지 업로드 후 thumbnail() 이 콘텐츠를 반환. */
  @Test
  void thumbnail_returnsContent_forImage() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, stagedPng());

    Optional<FileContentResult> thumb = fileService.thumbnail(u, f.id()).content();

    assertThat(thumb).isPresent();
    assertThat(thumb.get().mimeType()).isEqualTo("image/png");
  }

  /** 텍스트 파일은 썸네일이 없어 빈 Optional. */
  @Test
  void thumbnail_isEmpty_forText() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    assertThat(fileService.thumbnail(u, f.id()).content()).isEmpty();
  }

  /**
   * 파일 id 로 여는 읽기 경로를 비멤버가 남의 파일 id 로 부르면 없는 id 와 같은 예외·같은 문구다(WP-1422) — 응답만으로 그 id 의 파일이 있는지 알 수
   * 없다. 가드가 내용을 읽기 전에 돌므로 작은 텍스트 파일 하나로 모든 경로를 본다.
   */
  @Test
  void readPaths_byNonMember_areHiddenAsFileNotFound() throws Exception {
    long owner = seedUser();
    long outsider = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    long id = fileService.upload(owner, sp.id(), null, txt()).id();
    long missing = id + 100_000L;
    // 파일 id 를 받아 비멤버로 읽기 경로를 부르는 호출들
    List<java.util.function.LongFunction<ThrowingCallable>> reads =
        List.of(
            f -> () -> fileService.download(outsider, f),
            f -> () -> fileService.fileSummary(outsider, f),
            f -> () -> fileService.readText(outsider, f, 0, 100),
            f -> () -> fileService.resolveViewFileId(outsider, f),
            f -> () -> fileService.viewableFileName(outsider, f),
            f -> () -> fileService.thumbnail(outsider, f),
            f -> () -> fileService.listVersions(outsider, f),
            f -> () -> fileService.downloadVersion(outsider, f, 1));
    for (var read : reads) {
      assertHiddenLikeMissing(read.apply(id), read.apply(missing));
    }
  }

  /** 멤버(VIEWER)는 그대로 읽는다 — 비멤버만 「파일 없음」으로 바뀌었는지 확인(WP-1422). */
  @Test
  void readPaths_byViewerMember_stillAllowed() throws Exception {
    long owner = seedUser();
    long viewer = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    spaceService.addMember(owner, sp.id(), viewer, "VIEWER");
    DriveFileResponse f = fileService.upload(owner, sp.id(), null, stagedPng());

    assertThat(fileService.thumbnail(viewer, f.id()).content()).isPresent();
    assertThat(fileService.listVersions(viewer, f.id())).hasSize(1);
    assertThat(fileService.downloadVersion(viewer, f.id(), 1)).isNotNull();
  }

  /** 255자 넘는 파일명(WP-561) — 409 대신 확장자를 살려 255자로 줄여 저장한다. */
  @Test
  void upload_withNameOver255_storesShortenedName() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    String longName = "q".repeat(300) + ".txt";
    DriveFileResponse f =
        fileService.upload(
            u,
            sp.id(),
            null,
            new MockMultipartFile("file", longName, "text/plain", "hi".getBytes()));
    assertThat(f.name()).hasSize(255).endsWith(".txt");
    assertThat(
            dsl.select(FILE.ORIGINAL_NAME)
                .from(FILE)
                .where(FILE.ID.eq(f.fileId()))
                .fetchOne(0, String.class))
        .hasSize(255)
        .endsWith(".txt");
  }

  @Test
  void upload_makesFilePermanent_andListable() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    assertThat(f.name()).isEqualTo("memo.txt");
    var exp =
        dsl.select(FILE.EXPIRES_AT)
            .from(FILE)
            .where(FILE.ID.eq(f.fileId()))
            .fetchOne(FILE.EXPIRES_AT);
    assertThat(exp).isNull();
  }

  @Test
  void download_returnsContent_forAnotherSpaceMember() throws Exception {
    long owner = seedUser();
    long viewer = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    spaceService.addMember(owner, sp.id(), viewer, "VIEWER");
    DriveFileResponse f = fileService.upload(owner, sp.id(), null, txt());
    FileUploadService.FileContentResult content = fileService.download(viewer, f.id());
    assertThat(content.originalName()).isEqualTo("memo.txt");
  }

  /** 삭제 = 휴지통으로(soft). drive_file 행 보존·trashed 표시, blob 은 보존(expires_at NULL 유지). */
  @Test
  void delete_movesToTrash_preservesBlob() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    fileService.delete(u, f.id());

    // 브라우즈/다운로드에서 사라짐
    assertThatThrownBy(() -> fileService.download(u, f.id()))
        .isInstanceOf(DriveFileNotFoundException.class);
    // 행은 보존(trashed_at 표시)
    var trashedAt =
        dsl.select(com.workplace.jooq.Tables.DRIVE_FILE.TRASHED_AT)
            .from(com.workplace.jooq.Tables.DRIVE_FILE)
            .where(com.workplace.jooq.Tables.DRIVE_FILE.ID.eq(f.id()))
            .fetchOne(com.workplace.jooq.Tables.DRIVE_FILE.TRASHED_AT);
    assertThat(trashedAt).isNotNull();
    // blob 은 보존 — expires_at 여전히 NULL
    var exp =
        dsl.select(FILE.EXPIRES_AT)
            .from(FILE)
            .where(FILE.ID.eq(f.fileId()))
            .fetchOne(FILE.EXPIRES_AT);
    assertThat(exp).isNull();
  }

  @Test
  void move_changesFolder() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    var folder = folderService.create(u, sp.id(), null, "대상");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    fileService.move(u, f.id(), folder.id());

    var moved =
        dsl.select(com.workplace.jooq.Tables.DRIVE_FILE.FOLDER_ID)
            .from(com.workplace.jooq.Tables.DRIVE_FILE)
            .where(com.workplace.jooq.Tables.DRIVE_FILE.ID.eq(f.id()))
            .fetchOne(com.workplace.jooq.Tables.DRIVE_FILE.FOLDER_ID);
    assertThat(moved).isEqualTo(folder.id());
  }

  /**
   * #799: 목록 3열(이름/크기/수정일) 노출용 updatedAt 회귀 — 업로드 직후 DriveFileResponse.updatedAt 이 createdAt 과
   * 같고(DEFAULT NOW()), 이동(move) 후에도 listInFolder 프로젝션이 drive_file.updated_at 을 정확히 반영하는지 확인 (#799
   * 이슈 코멘트 전제조건 — "거짓 수정일" 방지).
   */
  @Test
  void upload_thenMove_updatedAtReflectsDbColumn() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    var folder = folderService.create(u, sp.id(), null, "대상");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    assertThat(f.updatedAt()).isEqualTo(f.createdAt());

    fileService.move(u, f.id(), folder.id());

    var dbUpdatedAt =
        dsl.select(com.workplace.jooq.Tables.DRIVE_FILE.UPDATED_AT)
            .from(com.workplace.jooq.Tables.DRIVE_FILE)
            .where(com.workplace.jooq.Tables.DRIVE_FILE.ID.eq(f.id()))
            .fetchOne(com.workplace.jooq.Tables.DRIVE_FILE.UPDATED_AT);
    DriveFileResponse moved =
        folderService.listItems(u, sp.id(), folder.id()).files().stream()
            .filter(r -> r.id() == f.id())
            .findFirst()
            .orElseThrow();
    assertThat(moved.updatedAt()).isEqualTo(dbUpdatedAt);
    assertThat(moved.updatedAt()).isAfterOrEqualTo(moved.createdAt());
  }

  /** 복사 — 대상 폴더(서브폴더)에 blob 물리 복제 + 독립 스토리지 경로 검증. 동명이 없는 폴더로 복사하므로 충돌 없음(#79). */
  @Test
  void copy_physicallyDuplicatesBlob_independentStoragePath() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    // 대상: 루트가 아닌 서브폴더 — 동명 파일 없으므로 충돌 없이 복사
    DriveFolderResponse dest = folderService.create(u, sp.id(), null, "대상");

    DriveFileResponse copy = fileService.copy(u, f.id(), dest.id());

    assertThat(copy.id()).isNotEqualTo(f.id());
    assertThat(copy.fileId()).isNotEqualTo(f.fileId());
    String srcPath =
        dsl.select(FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(f.fileId()))
            .fetchOne(FILE.STORAGE_PATH);
    String copyPath =
        dsl.select(FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(copy.fileId()))
            .fetchOne(FILE.STORAGE_PATH);
    assertThat(copyPath).isNotEqualTo(srcPath);
    var exp =
        dsl.select(FILE.EXPIRES_AT)
            .from(FILE)
            .where(FILE.ID.eq(copy.fileId()))
            .fetchOne(FILE.EXPIRES_AT);
    assertThat(exp).isNull();
    fileService.delete(u, f.id());
    assertThat(fileService.download(u, copy.id()).originalName()).isEqualTo("memo.txt");
  }

  /** 대상 폴더에 동명 파일이 있으면 복사 시 DriveDuplicateNameException(#79). */
  @Test
  void copy_whenTargetHasSameName_conflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    // 루트에 memo.txt 업로드
    DriveFileResponse src = fileService.upload(u, sp.id(), null, txt());
    // 서브폴더에도 동명 파일 업로드
    DriveFolderResponse sub = folderService.create(u, sp.id(), null, "하위");
    fileService.upload(u, sp.id(), sub.id(), txt());

    // 루트 파일을 서브폴더로 복사 → 동명 충돌 → 409
    assertThatThrownBy(() -> fileService.copy(u, src.id(), sub.id()))
        .isInstanceOf(DriveDuplicateNameException.class);
  }

  /** 대상 폴더에 동명 파일이 있으면 이동 시 DriveDuplicateNameException(#79). */
  @Test
  void move_whenTargetHasSameName_conflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse src = fileService.upload(u, sp.id(), null, txt());
    DriveFolderResponse sub = folderService.create(u, sp.id(), null, "하위");
    fileService.upload(u, sp.id(), sub.id(), txt());

    // 루트 파일을 서브폴더로 이동 → 동명 충돌 → 409
    assertThatThrownBy(() -> fileService.move(u, src.id(), sub.id()))
        .isInstanceOf(DriveDuplicateNameException.class);
  }

  @Test
  void move_byViewer_isForbidden() throws Exception {
    long owner = seedUser();
    long viewer = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    spaceService.addMember(owner, sp.id(), viewer, "VIEWER");
    DriveFileResponse f = fileService.upload(owner, sp.id(), null, txt());
    var folder = folderService.create(owner, sp.id(), null, "대상");

    assertThatThrownBy(() -> fileService.move(viewer, f.id(), folder.id()))
        .isInstanceOf(com.workplace.drive.exception.DriveForbiddenException.class)
        // WP-602: 문구에 공간·사용자 id 를 싣지 않는다(화면 토스트에 그대로 뜬다).
        .hasMessage("이 드라이브 공간에서 이 작업을 할 권한이 없습니다");
  }

  @Test
  void move_toFolderInAnotherSpace_isRejected() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp1 = spaceService.createTeamSpace(u, "팀1");
    DriveSpaceResponse sp2 = spaceService.createTeamSpace(u, "팀2");
    DriveFileResponse f = fileService.upload(u, sp1.id(), null, txt());
    var otherFolder = folderService.create(u, sp2.id(), null, "남의공간");

    // WP-2644: 다른 공간의 실재 폴더는 없는 폴더와 같은 404 — 존재 여부를 구분할 수 없다.
    assertThatThrownBy(() -> fileService.move(u, f.id(), otherFolder.id()))
        .isInstanceOf(com.workplace.drive.exception.DriveFolderNotFoundException.class);
  }

  /** 휴지통에 있는 파일은 이동 대상이 아님 — findRow 의 trashed 필터로 NotFound(하드닝). */
  @Test
  void move_trashedFile_isNotFound() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    var folder = folderService.create(u, sp.id(), null, "대상");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    fileService.delete(u, f.id());

    assertThatThrownBy(() -> fileService.move(u, f.id(), folder.id()))
        .isInstanceOf(DriveFileNotFoundException.class);
  }

  /**
   * C1 회귀 테스트(#79): 복사된 파일이 quota 집계 대상에 포함되고 v1 버전 행이 생성된다.
   *
   * <p>이전에는 copy() 가 drive_file 만 삽입하고 drive_file_version 을 생성하지 않아 당시 드라이브 사용량 집계
   * (drive_file_version JOIN 기반)에서 복사본이 누락됐다(quota bypass). 지금 집계(WP-1391)는 file 전체 기준이다. 이 테스트는 원본
   * 업로드 후 복사했을 때 usedBytes 가 원본 크기만큼 증가하고 복사본에 정확히 1개의 버전 행이 존재함을 검증한다.
   */
  @Test
  void copy_countsTowardQuota_andHasOneVersionRow() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFolderResponse dest = folderService.create(u, sp.id(), null, "대상");

    // 업로드 후 기준 사용량 측정
    DriveFileResponse original = fileService.upload(u, sp.id(), null, txt());
    long usedAfterUpload = quotaService.usedBytes();

    // 복사 — copy 전후로 usedBytes 가 원본 크기만큼 증가해야 한다(#79 C1 버그: 이전엔 불변)
    DriveFileResponse copy = fileService.copy(u, original.id(), dest.id());
    long usedAfterCopy = quotaService.usedBytes();

    long copiedSize = original.sizeBytes();
    assertThat(usedAfterCopy).as("복사본도 quota 에 반영돼야 한다").isEqualTo(usedAfterUpload + copiedSize);

    // 복사본에 정확히 v1 버전 행 1개 존재 검증
    var versions = versionsRepo.listForDriveFile(copy.id());
    assertThat(versions).as("복사본은 v1 버전 행 1개를 가져야 한다").hasSize(1);
    assertThat(versions.get(0).versionNo()).isEqualTo(1);
    assertThat(versions.get(0).sizeBytes()).isEqualTo(copiedSize);
  }

  // ── WP-335: 파일 이름 변경 ──

  /** 이름을 바꾸면 목록·다운로드 파일명에 새 이름이 반영된다(앞뒤 공백 제거). 감사 로그 FILE_RENAME 기록. */
  @Test
  void rename_updatesListAndDownloadName() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    DriveFileResponse renamed = fileService.rename(u, f.id(), "  회의록.txt ");

    assertThat(renamed.name()).isEqualTo("회의록.txt");
    assertThat(fileService.download(u, f.id()).originalName()).isEqualTo("회의록.txt");
    assertThat(fileService.downloadViaShareLink(f.id()).originalName()).isEqualTo("회의록.txt");
    // 지난 버전은 올릴 때 이름 그대로(확장자를 바꿔도 옛 형식 버전이 새 확장자로 내려가지 않게).
    assertThat(fileService.downloadVersion(u, f.id(), 1).originalName()).isEqualTo("memo.txt");
    assertThat(
            dsl.fetchCount(
                com.workplace.jooq.Tables.AUDIT_LOG,
                com.workplace.jooq.Tables.AUDIT_LOG
                    .ACTION_TYPE
                    .eq("FILE_RENAME")
                    .and(
                        com.workplace.jooq.Tables.AUDIT_LOG.RESOURCE_ID.eq(
                            String.valueOf(f.id())))))
        .isEqualTo(1);
  }

  /** 같은 폴더에 같은 이름의 활성 파일이 있으면 409(DriveDuplicateNameException). */
  @Test
  void rename_toExistingNameInSameFolder_conflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse a = fileService.upload(u, sp.id(), null, txt());
    fileService.upload(u, sp.id(), null, png());

    assertThatThrownBy(() -> fileService.rename(u, a.id(), "pic.png"))
        .isInstanceOf(DriveDuplicateNameException.class);
  }

  /** 다른 폴더의 동명 파일·휴지통의 동명 파일은 충돌이 아니다. */
  @Test
  void rename_sameNameInOtherFolderOrTrash_isAllowed() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFolderResponse sub = folderService.create(u, sp.id(), null, "하위");
    fileService.upload(u, sp.id(), sub.id(), png());
    DriveFileResponse trashed =
        fileService.upload(
            u,
            sp.id(),
            null,
            new MockMultipartFile("file", "old.png", "image/png", "x".getBytes()));
    fileService.delete(u, trashed.id());
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    assertThat(fileService.rename(u, f.id(), "pic.png").name()).isEqualTo("pic.png");
    assertThat(fileService.rename(u, f.id(), "old.png").name()).isEqualTo("old.png");
  }

  /** 현재 이름 그대로면 자기 자신과의 충돌 없이 그대로 돌려준다. */
  @Test
  void rename_toSameName_isNoop() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    assertThat(fileService.rename(u, f.id(), "memo.txt").name()).isEqualTo("memo.txt");
  }

  /** 이름을 바꾼 뒤 새 이름으로 다시 올리면 같은 파일의 새 버전으로 흡수된다(#79 동명 자동 버전화와 일관). */
  @Test
  void rename_thenUploadWithNewName_becomesNewVersion() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    fileService.rename(u, f.id(), "report.txt");

    DriveFileResponse again =
        fileService.upload(
            u,
            sp.id(),
            null,
            new MockMultipartFile("file", "report.txt", "text/plain", "v2".getBytes()));

    assertThat(again.id()).isEqualTo(f.id());
    assertThat(again.versionCount()).isEqualTo(2);
  }

  /**
   * 앞뒤 공백(유니코드 공백 포함)을 지운 뒤 빈 이름·"."·".."·경로 구분자·제어 문자·줄 구분자·양방향 제어 문자는
   * 400(IllegalArgumentException).
   */
  @Test
  void rename_invalidNames_areRejected() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());

    for (String bad :
        new String[] {
          "\u3000",
          "\u3000..\u3000",
          " . ",
          "a/b.txt",
          "a\\b.txt",
          "a\u0000b.txt",
          "a\nb.txt",
          "a\u0085b.txt",
          "a\u2028b.txt",
          "invoice\u202Efdp.exe"
        }) {
      assertThatThrownBy(() -> fileService.rename(u, f.id(), bad))
          .as(bad)
          .isInstanceOf(IllegalArgumentException.class);
    }
    assertThat(fileService.rename(u, f.id(), "..a.b.txt").name()).isEqualTo("..a.b.txt");
  }

  /**
   * API·MCP 로 경로·양방향 문자가 든 파일명이 와도 막지 않고 "_" 로 바꿔 저장한다(WP-339). 잘라 내지 않으므로 같은 폴더의 다른 파일과 겹쳐 새 버전으로
   * 합쳐지지 않는다.
   */
  @Test
  void upload_pathLikeName_isSanitized() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    String[][] cases = {
      {"../../evil.txt", ".._.._evil.txt"},
      {"a\\b\\c.txt", "a_b_c.txt"},
      {"invoice\u202Efdp.exe", "invoice_fdp.exe"}
    };
    for (String[] c : cases) {
      MockMultipartFile mf = new MockMultipartFile("file", c[0], "text/plain", "x".getBytes());
      DriveFileResponse f = fileService.upload(u, sp.id(), null, mf);
      assertThat(f.name()).as(c[0]).isEqualTo(c[1]);
    }
  }

  /** 이름 "."·".." 는 업로드·텍스트 만들기 모두 400 으로 거절하고 같은 폴더의 기존 "file" 은 건드리지 않는다(WP-2704). */
  @Test
  void upload_dotOrDotDotName_isRejected_andKeepsExistingFile() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse orig =
        fileService.createTextFile(u, sp.id(), null, "file", "ORIGINAL-keep", null);
    for (String x : new String[] {".", ".."}) {
      assertThatThrownBy(
              () ->
                  fileService.upload(
                      u,
                      sp.id(),
                      null,
                      new MockMultipartFile("file", x, "text/plain", "HACKED".getBytes())))
          .as(x)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("파일 이름을 입력해주세요. \".\" 이나 \"..\" 만으로는 지을 수 없습니다.");
      assertThatThrownBy(() -> fileService.createTextFile(u, sp.id(), null, x, "HACKED", null))
          .as(x)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("파일 이름을 입력해주세요. \".\" 이나 \"..\" 만으로는 지을 수 없습니다.");
    }
    assertThat(fileService.listVersions(u, orig.id())).hasSize(1);
    assertThat(fileService.download(u, orig.id()).resource().getContentAsByteArray())
        .isEqualTo("ORIGINAL-keep".getBytes(java.nio.charset.StandardCharsets.UTF_8));
  }

  /** 파일명 없는 multipart 는 "file" 로 새로 만들되 기존 "file" 에 새 판으로 붙지 않고 409(WP-2704). */
  @Test
  void upload_nullName_fallsBackWithoutAbsorbing() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse orig = fileService.createTextFile(u, sp.id(), null, "file", "ORIG", null);
    assertThatThrownBy(
            () ->
                fileService.upload(
                    u,
                    sp.id(),
                    null,
                    new MockMultipartFile("file", null, "text/plain", "NEW".getBytes())))
        .isInstanceOf(DriveDuplicateNameException.class);
    assertThat(fileService.listVersions(u, orig.id())).hasSize(1);

    DriveSpaceResponse other = spaceService.createTeamSpace(u, "다른 팀");
    DriveFileResponse made =
        fileService.upload(
            u,
            other.id(),
            null,
            new MockMultipartFile("file", null, "text/plain", "NEW".getBytes()));
    assertThat(made.name()).isEqualTo("file");
  }

  /** 보이지 않는 글자뿐인 이름도 "file" 로 대체되며 기존 "file" 에 흡수되지 않는다(WP-2704). */
  @Test
  void upload_invisibleOnlyName_doesNotAbsorbExistingFile() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse orig = fileService.createTextFile(u, sp.id(), null, "file", "ORIG", null);
    assertThatThrownBy(
            () ->
                fileService.upload(
                    u,
                    sp.id(),
                    null,
                    new MockMultipartFile("file", "\u200B", "text/plain", "NEW".getBytes())))
        .isInstanceOf(DriveDuplicateNameException.class);
    assertThat(fileService.listVersions(u, orig.id())).hasSize(1);
  }

  /** 텍스트 만들기도 보이지 않는 글자뿐인 이름은 기존 "file" 에 흡수되지 않고 409(WP-2704). */
  @Test
  void createTextFile_invisibleOnlyName_doesNotAbsorbExistingFile() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse orig = fileService.createTextFile(u, sp.id(), null, "file", "ORIG", null);
    assertThatThrownBy(() -> fileService.createTextFile(u, sp.id(), null, "\u200B", "NEW", null))
        .isInstanceOf(DriveDuplicateNameException.class);
    assertThat(fileService.listVersions(u, orig.id())).hasSize(1);
  }

  /** uploadNew(새 파일 전용)는 이름 ".." 를 거절하지 않고 기존처럼 "file" 로 새 파일을 만든다(WP-2704 범위 밖). */
  @Test
  void uploadNew_dotDotName_stillSavesAsFile() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f =
        fileService.uploadNew(
            u,
            sp.id(),
            null,
            com.workplace.file.service.UploadSource.ofBytes("..", "text/plain", "x".getBytes()));
    assertThat(f.name()).isEqualTo("file");
  }

  /** 10MB 넘는 내용이어도 이름 ".." 거절이 크기 오류보다 먼저다(WP-2704). */
  @Test
  void createTextFile_tooLargeDotDot_reportsNameError() {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    String big = "a".repeat(10 * 1024 * 1024 + 1);
    assertThatThrownBy(() -> fileService.createTextFile(u, sp.id(), null, "..", big, null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("파일 이름을 입력해주세요. \".\" 이나 \"..\" 만으로는 지을 수 없습니다.");
  }

  /** 요약 문맥은 드라이브 이름을 쓴다 — 이름을 바꾼 뒤 재시도·재요약에도 새 이름이 AI 에 간다(WP-339). */
  @Test
  void summaryContext_usesRenamedDriveName() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    fileService.rename(u, f.id(), "보고서.txt");
    dsl.insertInto(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.FILE_ID, f.fileId())
        .set(FILE_EXTRACTION.TENANT_ID, 1L)
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, "본문")
        .onConflictDoNothing()
        .execute();

    assertThat(jobRepo.findSummaryContext(f.fileId()).fileName()).isEqualTo("보고서.txt");
  }

  /** VIEWER 는 이름을 바꿀 수 없다. */
  @Test
  void rename_byViewer_isForbidden() throws Exception {
    long owner = seedUser();
    long viewer = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    spaceService.addMember(owner, sp.id(), viewer, "VIEWER");
    DriveFileResponse f = fileService.upload(owner, sp.id(), null, txt());

    assertThatThrownBy(() -> fileService.rename(viewer, f.id(), "x.txt"))
        .isInstanceOf(com.workplace.drive.exception.DriveForbiddenException.class);
  }

  /** 휴지통에 있는 파일은 이름 변경 대상이 아니다(NotFound). */
  @Test
  void rename_trashedFile_isNotFound() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.upload(u, sp.id(), null, txt());
    fileService.delete(u, f.id());

    assertThatThrownBy(() -> fileService.rename(u, f.id(), "x.txt"))
        .isInstanceOf(DriveFileNotFoundException.class);
  }

  // ── WP-369: 업로드 폴더 검증 · 텍스트로 파일 만들기 ──────────────────────────────

  /** 멀티파트 업로드도 폴더가 그 공간 소속인지 본다 — 다른 공간 폴더 id 로는 올릴 수 없다. 없는 id 와 같은 404·같은 메시지(WP-2644). */
  @Test
  void upload_toFolderInAnotherSpace_isRejected() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp1 = spaceService.createTeamSpace(u, "팀1");
    DriveSpaceResponse sp2 = spaceService.createTeamSpace(u, "팀2");
    var otherFolder = folderService.create(u, sp2.id(), null, "남의공간");

    var missing = catchThrowable(() -> fileService.upload(u, sp1.id(), 999_999_999L, txt()));
    assertThatThrownBy(() -> fileService.upload(u, sp1.id(), otherFolder.id(), txt()))
        .isInstanceOf(com.workplace.drive.exception.DriveFolderNotFoundException.class)
        .hasMessage(missing.getMessage());
  }

  /** 휴지통 폴더·없는 폴더로는 올릴 수 없다(404). */
  @Test
  void upload_toTrashedOrMissingFolder_isNotFound() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    var folder = folderService.create(u, sp.id(), null, "지울폴더");
    folderService.delete(u, folder.id());

    assertThatThrownBy(() -> fileService.upload(u, sp.id(), folder.id(), txt()))
        .isInstanceOf(com.workplace.drive.exception.DriveFolderNotFoundException.class);
    assertThatThrownBy(() -> fileService.upload(u, sp.id(), Long.MAX_VALUE, txt()))
        .isInstanceOf(com.workplace.drive.exception.DriveFolderNotFoundException.class);
  }

  /** 같은 공간 폴더로는 그대로 올라간다. */
  @Test
  void upload_toFolderInSameSpace_succeeds() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    var folder = folderService.create(u, sp.id(), null, "내폴더");

    DriveFileResponse f = fileService.upload(u, sp.id(), folder.id(), txt());
    assertThat(f.folderId()).isEqualTo(folder.id());
  }

  /** 텍스트로 만들기 — UTF-8 로 저장되고 확장자로 MIME 이 정해지며, 업로드처럼 영구 파일·v1 이 된다. */
  @Test
  void createTextFile_storesUtf8_andPicksMimeByExtension() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    String content = "# 회의록\n- 결정: 출시 연기";

    DriveFileResponse f = fileService.createTextFile(u, sp.id(), null, "회의록.md", content, null);

    assertThat(f.name()).isEqualTo("회의록.md");
    assertThat(f.mimeType()).isEqualTo("text/markdown");
    assertThat(f.sizeBytes())
        .isEqualTo(content.getBytes(java.nio.charset.StandardCharsets.UTF_8).length);
    assertThat(f.versionCount()).isEqualTo(1);
    FileContentResult c = fileService.download(u, f.id());
    assertThat(c.resource().getContentAsByteArray())
        .isEqualTo(content.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    assertThat(
            dsl.select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(f.fileId()))
                .fetchOne(FILE.EXPIRES_AT))
        .isNull();
  }

  /** 텍스트로 만들기 MIME 규칙(R4·WP-1323) — 확장자 표대로(html·svg 포함), 표 밖은 text/plain. 명시값은 허용 목록만. */
  @Test
  void textMimeOf_followsExtensionTable() {
    assertThat(DriveFileService.textMimeOf("a.md", null)).isEqualTo("text/markdown");
    assertThat(DriveFileService.textMimeOf("a.TXT", null)).isEqualTo("text/plain");
    assertThat(DriveFileService.textMimeOf("a.csv", null)).isEqualTo("text/csv");
    assertThat(DriveFileService.textMimeOf("a.json", "")).isEqualTo("application/json");
    assertThat(DriveFileService.textMimeOf("a.html", null)).isEqualTo("text/html");
    assertThat(DriveFileService.textMimeOf("a.svg", null)).isEqualTo("image/svg+xml");
    assertThat(DriveFileService.textMimeOf("a.py", null)).isEqualTo("text/plain");
    assertThat(DriveFileService.textMimeOf("noext", null)).isEqualTo("text/plain");
    assertThat(DriveFileService.textMimeOf("a.txt", "Text/Markdown; charset=utf-8"))
        .isEqualTo("text/markdown");
    assertThat(DriveFileService.textMimeOf("a.txt", "text/html")).isEqualTo("text/html");
    assertThatThrownBy(() -> DriveFileService.textMimeOf("a.pdf", "application/pdf"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("text/html");
    assertThatThrownBy(() -> DriveFileService.textMimeOf("a.bin", "application/octet-stream"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /**
   * WP-1323: AI 가 내용으로 만든 html·svg 는 확장자 형식으로 저장된다 — 미리보기에서 웹페이지·그림으로 보이게. 원본 응답은 CSP sandbox 라 이
   * 출처로 실행되지 않는다(DriveFileControllerTest).
   */
  @Test
  void createTextFile_htmlAndSvgNames_areStoredWithTheirMime() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse html =
        fileService.createTextFile(u, sp.id(), null, "page.html", "<h1>보고</h1>", null);
    DriveFileResponse svg =
        fileService.createTextFile(
            u, sp.id(), null, "그림.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>", null);
    assertThat(html.mimeType()).isEqualTo("text/html");
    assertThat(svg.mimeType()).isEqualTo("image/svg+xml");
  }

  /**
   * WP-1323 재현: 예전 규칙으로 text/plain 이 된 .html 은 내용으로 다시 저장하면 text/html 로 바로잡힌다(이름 지정·파일 지정 둘 다).
   * text/html 이 된 뒤에도 내용으로 다시 고쳐 쓸 수 있다(WP-1338 — 읽기가 원본을 준다).
   */
  @Test
  void updateTextFile_plainTextHtml_isCorrectedToHtml() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse old = uploadAs(u, sp.id(), "보고.html", "text/plain", "<h1>a</h1>");
    DriveFileResponse old2 = uploadAs(u, sp.id(), "계획.html", "text/plain", "<h1>b</h1>");

    DriveFileResponse v2 = fileService.updateTextFile(u, old.id(), "<h1>a2</h1>", null);
    assertThat(v2.mimeType()).isEqualTo("text/html");
    assertThat(v2.versionCount()).isEqualTo(2);
    DriveFileResponse byName =
        fileService.createTextFile(u, sp.id(), null, "계획.html", "<h1>b2</h1>", null);
    assertThat(byName.id()).isEqualTo(old2.id());
    assertThat(byName.mimeType()).isEqualTo("text/html");

    DriveFileResponse v3 = fileService.updateTextFile(u, old.id(), "<h1>a3</h1>", null);
    assertThat(v3.mimeType()).isEqualTo("text/html");
    assertThat(v3.versionCount()).isEqualTo(3);
  }

  /** 같은 이름으로 다시 만들면 새 버전으로 흡수된다(업로드와 같은 의미). */
  @Test
  void createTextFile_sameName_becomesNewVersion() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse v1 = fileService.createTextFile(u, sp.id(), null, "노트.txt", "하나", null);
    DriveFileResponse v2 = fileService.createTextFile(u, sp.id(), null, "노트.txt", "둘", null);

    assertThat(v2.id()).isEqualTo(v1.id());
    assertThat(v2.versionCount()).isEqualTo(2);
  }

  /** 다른 공간 폴더·VIEWER 는 거부. */
  @Test
  void createTextFile_rejectsOtherSpaceFolderAndViewer() throws Exception {
    long owner = seedUser();
    long viewer = seedUser();
    DriveSpaceResponse sp1 = spaceService.createTeamSpace(owner, "팀1");
    DriveSpaceResponse sp2 = spaceService.createTeamSpace(owner, "팀2");
    spaceService.addMember(owner, sp1.id(), viewer, "VIEWER");
    var otherFolder = folderService.create(owner, sp2.id(), null, "남의공간");

    assertThatThrownBy(
            () -> fileService.createTextFile(owner, sp1.id(), otherFolder.id(), "a.md", "x", null))
        .isInstanceOf(com.workplace.drive.exception.DriveFolderNotFoundException.class);
    assertThatThrownBy(() -> fileService.createTextFile(viewer, sp1.id(), null, "a.md", "x", null))
        .isInstanceOf(com.workplace.drive.exception.DriveForbiddenException.class);
  }

  /** 크기 상한은 TEXT 상한(10MB) — csv(DATA 범주 100MB)도 10MB 를 넘으면 거부. */
  @Test
  void createTextFile_over10MB_isRejected_evenForCsv() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    String big = "a".repeat((int) DriveFileService.TEXT_FILE_MAX_BYTES + 1);

    assertThatThrownBy(() -> fileService.createTextFile(u, sp.id(), null, "big.csv", big, null))
        .isInstanceOf(com.workplace.file.exception.FileSizeLimitExceededException.class);
  }

  /** 할당량을 넘으면 거부(업로드와 같은 advisory lock + 할당량 검사). */
  @Test
  void createTextFile_overQuota_isRejected() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    dsl.update(com.workplace.jooq.Tables.TENANT)
        .set(com.workplace.jooq.Tables.TENANT.QUOTA_BYTES, 0L)
        .where(com.workplace.jooq.Tables.TENANT.ID.eq(1L))
        .execute();

    assertThatThrownBy(() -> fileService.createTextFile(u, sp.id(), null, "a.txt", "x", null))
        .isInstanceOf(com.workplace.drive.exception.DriveQuotaExceededException.class);
  }

  // ── WP-369 Task 3: 기존 파일을 ID 로 지정해 텍스트로 갱신 ─────────────────────────────

  /**
   * 텍스트 갱신 — 같은 파일에 새 버전(versionCount+1)이 생기고 이름·폴더는 그대로다. 감사 FILE_VERSION_CREATED 의 actor 는
   * 호출자(발행자가 아닌 EDITOR)다.
   */
  @Test
  void updateTextFile_addsVersion_keepsNameAndFolder_auditsCaller() throws Exception {
    long owner = seedUser();
    long editor = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    spaceService.addMember(owner, sp.id(), editor, "EDITOR");
    var folder = folderService.create(owner, sp.id(), null, "노트함");
    DriveFileResponse v1 =
        fileService.createTextFile(owner, sp.id(), folder.id(), "회의록.md", "# 처음", null);
    String content = "# 고친 회의록\n- 결정: 출시";

    DriveFileResponse v2 = fileService.updateTextFile(editor, v1.id(), content, null);

    assertThat(v2.id()).isEqualTo(v1.id());
    assertThat(v2.versionCount()).isEqualTo(2);
    assertThat(v2.name()).isEqualTo("회의록.md");
    assertThat(v2.folderId()).isEqualTo(folder.id());
    assertThat(v2.mimeType()).isEqualTo("text/markdown");
    assertThat(v2.fileId()).isNotEqualTo(v1.fileId());
    byte[] bytes = content.getBytes(java.nio.charset.StandardCharsets.UTF_8);
    assertThat(v2.sizeBytes()).isEqualTo(bytes.length);
    assertThat(fileService.download(owner, v1.id()).resource().getContentAsByteArray())
        .isEqualTo(bytes);
    // 공간에 그 이름의 파일은 하나뿐이다(새 파일이 생기지 않았다)
    assertThat(
            dsl.fetchCount(
                com.workplace.jooq.Tables.DRIVE_FILE,
                com.workplace.jooq.Tables.DRIVE_FILE
                    .SPACE_ID
                    .eq(sp.id())
                    .and(com.workplace.jooq.Tables.DRIVE_FILE.NAME.eq("회의록.md"))))
        .isEqualTo(1);
    var audit =
        dsl.selectFrom(com.workplace.jooq.Tables.AUDIT_LOG)
            .where(com.workplace.jooq.Tables.AUDIT_LOG.ACTION_TYPE.eq("FILE_VERSION_CREATED"))
            .and(com.workplace.jooq.Tables.AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(v1.id())))
            .fetchOne();
    assertThat(audit.getUserId()).isEqualTo(editor);
    // 새 버전도 업로드와 같이 영구 파일이고 추출 행이 생긴다
    assertThat(
            dsl.select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(v2.fileId()))
                .fetchOne(FILE.EXPIRES_AT))
        .isNull();
    assertThat(dsl.fetchExists(FILE_EXTRACTION, FILE_EXTRACTION.FILE_ID.eq(v2.fileId()))).isTrue();
  }

  /** mimeType 이 없으면 지금 MIME 을 유지한다(json), 명시값은 허용 목록만. csv(DATA 범주)도 텍스트 계열이라 갱신할 수 있다. */
  @Test
  void updateTextFile_keepsJsonMime_andCsvAllowed() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse json = fileService.createTextFile(u, sp.id(), null, "설정.json", "{}", null);
    DriveFileResponse csv = fileService.createTextFile(u, sp.id(), null, "표.csv", "a,b", null);

    assertThat(fileService.updateTextFile(u, json.id(), "{\"a\":1}", null).mimeType())
        .isEqualTo("application/json");
    assertThat(fileService.updateTextFile(u, csv.id(), "a,b\n1,2", "").mimeType())
        .isEqualTo("text/csv");
    assertThatThrownBy(() -> fileService.updateTextFile(u, json.id(), "x", "application/pdf"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 텍스트 계열이 아닌 파일(png·docx)은 409 — 문서를 텍스트로 덮어 서식을 잃지 않게. 버전은 늘지 않는다. */
  @Test
  void updateTextFile_nonTextFile_conflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse image = fileService.upload(u, sp.id(), null, png());
    DriveFileResponse doc =
        fileService.upload(
            u,
            sp.id(),
            null,
            new MockMultipartFile(
                "file",
                "보고서.docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                new byte[] {1, 2, 3}));

    assertThatThrownBy(() -> fileService.updateTextFile(u, image.id(), "x", null))
        .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class)
        .hasMessage("텍스트 파일만 내용으로 갱신할 수 있습니다");
    assertThatThrownBy(() -> fileService.updateTextFile(u, doc.id(), "x", "text/plain"))
        .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class);
    assertThat(versionsRepo.listForDriveFile(doc.id())).hasSize(1);
  }

  /** VIEWER 는 403, 비멤버는 404(존재 은닉) — 비텍스트 파일이어도 409 보다 권한 검사가 먼저라 형식이 새지 않는다. */
  @Test
  void updateTextFile_viewerForbidden_nonMemberSeesFileNotFound() throws Exception {
    long owner = seedUser();
    long viewer = seedUser();
    long outsider = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(owner, "팀");
    spaceService.addMember(owner, sp.id(), viewer, "VIEWER");
    DriveFileResponse text = fileService.createTextFile(owner, sp.id(), null, "a.md", "x", null);
    DriveFileResponse image = fileService.upload(owner, sp.id(), null, png());

    assertThatThrownBy(() -> fileService.updateTextFile(viewer, text.id(), "y", null))
        .isInstanceOf(com.workplace.drive.exception.DriveForbiddenException.class);
    assertThatThrownBy(() -> fileService.updateTextFile(viewer, image.id(), "y", null))
        .isInstanceOf(com.workplace.drive.exception.DriveForbiddenException.class);
    // WP-1424: 비멤버는 없는 파일 id 와 같은 「파일 없음」 404 — 공간 없음 문구로 파일 존재가 새지 않는다.
    assertThatThrownBy(() -> fileService.updateTextFile(outsider, image.id(), "y", null))
        .isInstanceOf(DriveFileNotFoundException.class);
  }

  /** 휴지통 파일은 404. */
  @Test
  void updateTextFile_trashedFile_isNotFound() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.createTextFile(u, sp.id(), null, "a.md", "x", null);
    fileService.delete(u, f.id());

    assertThatThrownBy(() -> fileService.updateTextFile(u, f.id(), "y", null))
        .isInstanceOf(DriveFileNotFoundException.class);
  }

  /**
   * 텍스트 계열 판정 — text/* 전부·텍스트 application 형식·*+json·*+xml 은 허용, octet-stream 은 알려진 텍스트 확장자일 때만.
   * pdf·docx·이미지(svg 포함 — 추출하지 않아 원문을 읽을 수 없다)·모름은 거부. 매개변수는 뗀다.
   */
  @Test
  void isTextLike_coversTextFamily_andOctetStreamByExtension() {
    for (String mime :
        new String[] {
          "text/markdown",
          "text/plain; charset=utf-8",
          "text/csv",
          "text/tab-separated-values",
          "text/javascript",
          "text/css",
          "text/x-python",
          "text/html",
          "application/json",
          "application/ld+json",
          "application/csv",
          "application/xml",
          "application/atom+xml",
          "application/x-yaml",
          "application/yaml",
          "application/javascript",
          "application/x-sh"
        }) {
      assertThat(DriveFileService.isTextLike(mime, "a.bin")).as(mime).isTrue();
    }
    for (String name : new String[] {"a.py", "a.js", "a.ts", "a.tsv", "A.SQL", "a.log"}) {
      assertThat(DriveFileService.isTextLike("application/octet-stream", name)).as(name).isTrue();
    }
    assertThat(DriveFileService.isTextLike("application/octet-stream", "a.bin")).isFalse();
    assertThat(DriveFileService.isTextLike("application/octet-stream", null)).isFalse();
    assertThat(DriveFileService.isTextLike("application/pdf", "a.txt")).isFalse();
    assertThat(
            DriveFileService.isTextLike(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "a.docx"))
        .isFalse();
    assertThat(DriveFileService.isTextLike("image/png", "a.png")).isFalse();
    assertThat(DriveFileService.isTextLike("image/svg+xml", "a.svg")).isFalse();
    assertThat(DriveFileService.isTextLike(null, "a.txt")).isFalse();
  }

  /** 명시 mimeType 이 ";x"(본체가 빈 값)여도 NPE 가 아니라 400(IAE). 정규화 자체는 RawUploadContentTypesTest 가 본다. */
  @Test
  void textMimeOf_handlesEmptyBody() {
    assertThatThrownBy(() -> DriveFileService.textMimeOf("a.md", "; charset=utf-8"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 멀티파트로 올린 파일(실제 Content-Type 유지) — 텍스트 갱신 MIME 판정용. */
  /**
   * WP-695: 복사본·폴더 복사 안 파일·버전 되돌리기로 생긴 file 도 업로드처럼 내용 추출(FULL)을 요청한다 — 추출 행이 없으면 드라이브에는 백필이 없어 내용
   * 검색·AI 요약·AI 읽기에서 영구히 빠졌다.
   */
  @Test
  void copy_folderCopy_rollback_requestFullExtraction() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFolderResponse src = folderService.create(u, sp.id(), null, "원본 폴더");
    DriveFileResponse f = fileService.upload(u, sp.id(), src.id(), txt());

    DriveFileResponse copied = fileService.copy(u, f.id(), null);
    DriveFolderResponse dest = folderService.create(u, sp.id(), null, "대상");
    DriveFolderResponse folderCopy = folderService.copy(u, src.id(), dest.id());
    long inFolderCopy =
        dsl.select(com.workplace.jooq.Tables.DRIVE_FILE.FILE_ID)
            .from(com.workplace.jooq.Tables.DRIVE_FILE)
            .where(com.workplace.jooq.Tables.DRIVE_FILE.FOLDER_ID.eq(folderCopy.id()))
            .fetchOne(com.workplace.jooq.Tables.DRIVE_FILE.FILE_ID);
    DriveFileResponse rolled = fileService.rollback(u, f.id(), 1);

    for (long fileId : new long[] {copied.fileId(), inFolderCopy, rolled.fileId()}) {
      assertThat(fileId).isNotEqualTo(f.fileId());
      assertThat(
              dsl.select(FILE_EXTRACTION.PROFILE)
                  .from(FILE_EXTRACTION)
                  .where(FILE_EXTRACTION.FILE_ID.eq(fileId))
                  .fetchOne(FILE_EXTRACTION.PROFILE))
          .as("file %d 추출 요청", fileId)
          .isEqualTo("FULL");
    }
  }

  private DriveFileResponse uploadAs(long u, long spaceId, String name, String mime, String body)
      throws Exception {
    return fileService.upload(
        u,
        spaceId,
        null,
        new MockMultipartFile(
            "file", name, mime, body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
  }

  /**
   * mimeType 없이 갱신하면 지금 MIME 을 유지한다 — yaml 은 application/x-yaml, md 는 text/markdown(매개변수는 뗀다),
   * text/javascript 도 그대로. xml 계열도 지금 MIME 그대로다(WP-1323 — 예전에는 text/plain, 원본 응답은 CSP sandbox).
   * text/plain 이던 .md 만 확장자 표로 바로잡힌다.
   */
  @Test
  void updateTextFile_keepsCurrentMime_includingXml() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse yaml = uploadAs(u, sp.id(), "설정.yaml", "application/x-yaml", "a: 1");
    DriveFileResponse md = uploadAs(u, sp.id(), "노트.md", "text/markdown; charset=utf-8", "# a");
    DriveFileResponse js = uploadAs(u, sp.id(), "app.js", "text/javascript", "let a");
    DriveFileResponse xml = uploadAs(u, sp.id(), "data.xml", "application/xml", "<a/>");
    DriveFileResponse textXml = uploadAs(u, sp.id(), "feed.xml", "text/xml", "<a/>");

    assertThat(fileService.updateTextFile(u, yaml.id(), "a: 2", null).mimeType())
        .isEqualTo("application/x-yaml");
    assertThat(fileService.updateTextFile(u, md.id(), "# b", null).mimeType())
        .isEqualTo("text/markdown");
    assertThat(fileService.updateTextFile(u, js.id(), "let b", null).mimeType())
        .isEqualTo("text/javascript");
    DriveFileResponse plainMd = uploadAs(u, sp.id(), "메모.md", "text/plain", "# a");
    assertThat(fileService.updateTextFile(u, plainMd.id(), "# b", null).mimeType())
        .isEqualTo("text/markdown");
    for (DriveFileResponse f : new DriveFileResponse[] {xml, textXml}) {
      DriveFileResponse v2 = fileService.updateTextFile(u, f.id(), "<script>x</script>", null);
      assertThat(v2.mimeType()).as(f.name()).isEqualTo(f.mimeType());
      assertThat(v2.versionCount()).isEqualTo(2);
    }
  }

  /**
   * WP-1338: html 계열(text/html·application/xhtml+xml)도 내용으로 고쳐 쓸 수 있다 — 드라이브 읽기가 원본(마크업 포함)을 주므로 AI
   * 가 읽은 전문으로 덮어도 마크업이 남는다. 지금 MIME 을 유지한다. 추출이 잘렸다고 표시돼도(추출은 원본이 아니다) 막지 않는다.
   */
  @Test
  void updateTextFile_htmlFamily_isRewritable_evenIfExtractionTruncated() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse html =
        uploadAs(u, sp.id(), "page.html", "text/html; charset=utf-8", "<p>a</p>");
    DriveFileResponse xhtml = uploadAs(u, sp.id(), "doc.xhtml", "application/xhtml+xml", "<a/>");
    dsl.update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, "a")
        .set(FILE_EXTRACTION.TRUNCATED, true)
        .where(FILE_EXTRACTION.FILE_ID.eq(html.fileId()))
        .execute();

    DriveFileResponse htmlV2 =
        fileService.updateTextFile(u, html.id(), "<p style=\"color:red\">b</p>", null);
    DriveFileResponse xhtmlV2 = fileService.updateTextFile(u, xhtml.id(), "<b/>", null);

    assertThat(htmlV2.versionCount()).isEqualTo(2);
    assertThat(htmlV2.mimeType()).isEqualTo("text/html");
    assertThat(xhtmlV2.versionCount()).isEqualTo(2);
    assertThat(xhtmlV2.mimeType()).isEqualTo("application/xhtml+xml");
  }

  /**
   * WP-1339: 원본 blob 을 잃은 텍스트 파일은 형식과 무관하게(html·md 모두) 내용으로 고쳐 쓰지 못한다(409 「원본」) — 읽기가 추출 텍스트(마크업이
   * 빠졌거나 잘렸을 수 있음)로 떨어져 「AI 가 읽은 것 = 덮어쓸 원본」이 깨지기 때문이다. 읽기는 추출 텍스트를 준다. 버전은 늘지 않는다.
   */
  @Test
  void updateTextFile_missingBlob_conflictsForAllFormats_readFallsBackToExtraction()
      throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse html = uploadAs(u, sp.id(), "잃음.html", "text/html", "<p>a</p>");
    DriveFileResponse md = uploadAs(u, sp.id(), "잃음.md", "text/markdown", "# a");
    dsl.update(FILE)
        .set(FILE.STORAGE_PATH, "missing/blob-" + UUID.randomUUID())
        .where(FILE.ID.in(html.fileId(), md.fileId()))
        .execute();
    markExtracted(html, "추출본");
    markExtracted(md, "추출본");

    for (DriveFileResponse f : new DriveFileResponse[] {html, md}) {
      assertThatThrownBy(() -> fileService.updateTextFile(u, f.id(), "a", null))
          .as(f.name())
          .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class)
          .hasMessageContaining("원본")
          .hasMessageEndingWith("업로드 링크로 파일을 올리세요");
      assertThat(versionsRepo.listForDriveFile(f.id())).hasSize(1);
      assertThat(fileService.readText(u, f.id(), 0, 100).text()).as(f.name()).isEqualTo("추출본");
    }
  }

  /**
   * WP-1338: 드라이브 텍스트 읽기는 html 원본을 마크업째 준다(추출 텍스트가 아니라). 구간은 코드포인트 기준이라 이모지에서 어긋나지 않고, 끝까지 읽으면
   * nextOffset 이 없다. 잘림은 늘 false 다.
   */
  @Test
  void readText_html_returnsRawMarkupInCodePointSlices() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    String source = "<style>h1{color:#111}</style><h1>😀보고</h1>";
    DriveFileResponse html = uploadAs(u, sp.id(), "보고.html", "text/html", source);
    dsl.update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, "😀보고")
        .where(FILE_EXTRACTION.FILE_ID.eq(html.fileId()))
        .execute();
    int total = source.codePointCount(0, source.length());

    var whole = fileService.readText(u, html.id(), 0, 32000);
    assertThat(whole.status()).isEqualTo("READY");
    assertThat(whole.text()).isEqualTo(source);
    assertThat(whole.totalChars()).isEqualTo(total);
    assertThat(whole.truncated()).isFalse();
    assertThat(whole.nextOffset()).isNull();

    // "<style>h1{color:#111}</style><h1>" 는 33자 — 그다음 한 글자는 이모지 하나다.
    var emoji = fileService.readText(u, html.id(), 33, 1);
    assertThat(emoji.text()).isEqualTo("😀");
    assertThat(emoji.nextOffset()).isEqualTo(34);
    var rest = fileService.readText(u, html.id(), 34, 32000);
    assertThat(rest.text()).isEqualTo("보고</h1>");
    assertThat(rest.nextOffset()).isNull();
    assertThat(fileService.readText(u, html.id(), total + 5, 10).text()).isEmpty();
  }

  /**
   * WP-1339: 텍스트 파일이 아닌 파일(pdf)은 지금처럼 추출 텍스트를 읽는다. 원본으로 읽을 수 없는 텍스트 파일(UTF-8 아님·10MB 초과·원본 없음)의 추출
   * 텍스트 읽기는 각 409 테스트가 함께 본다 — 읽기와 고쳐 쓰기가 같은 판정이라서다.
   */
  @Test
  void readText_nonTextFile_readsExtractedText() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse pdf = uploadAs(u, sp.id(), "문서.pdf", "application/pdf", "%PDF-1.4 원문");
    markExtracted(pdf, "추출본");

    assertThat(fileService.readText(u, pdf.id(), 0, 100).text()).isEqualTo("추출본");
  }

  /** 추출을 끝난 것(DONE)으로 표시하고 추출 텍스트를 넣는다 — 원본으로 읽지 못한 파일이 무엇을 읽는지 보려고. */
  private void markExtracted(DriveFileResponse f, String text) {
    dsl.update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, text)
        .where(FILE_EXTRACTION.FILE_ID.eq(f.fileId()))
        .execute();
  }

  /**
   * 명시 mimeType 은 R4 허용 목록 안이면 지금 MIME 과 달라도 받는다(md 파일에 text/csv), 목록 밖(application/x-yaml)은 400.
   */
  @Test
  void updateTextFile_explicitMime_usesAllowList() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse md = fileService.createTextFile(u, sp.id(), null, "표.md", "x", null);
    DriveFileResponse yaml = uploadAs(u, sp.id(), "설정.yaml", "application/x-yaml", "a: 1");

    assertThat(fileService.updateTextFile(u, md.id(), "a,b", "text/csv").mimeType())
        .isEqualTo("text/csv");
    assertThatThrownBy(() -> fileService.updateTextFile(u, yaml.id(), "a: 2", "application/pdf"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /**
   * 브라우저가 octet-stream 으로 올린 .js·.py 도 텍스트 파일로 보고 갱신한다 — 새 버전은 이름 확장자로(js 는 text/javascript, 표 밖 py
   * 는 text/plain). 모르는 확장자의 octet-stream·pdf 는 계속 409.
   */
  @Test
  void updateTextFile_octetStreamCodeFiles_allowed_binaryStillConflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse js = uploadAs(u, sp.id(), "app.js", "application/octet-stream", "let a");
    DriveFileResponse py = uploadAs(u, sp.id(), "run.py", "application/octet-stream", "print(1)");
    DriveFileResponse bin = uploadAs(u, sp.id(), "blob.bin", "application/octet-stream", "x");
    DriveFileResponse pdf = uploadAs(u, sp.id(), "문서.pdf", "application/pdf", "%PDF-1.4");
    assertThat(js.mimeType()).isEqualTo("application/octet-stream");

    DriveFileResponse jsV2 = fileService.updateTextFile(u, js.id(), "let b", null);
    assertThat(jsV2.versionCount()).isEqualTo(2);
    assertThat(jsV2.mimeType()).isEqualTo("text/javascript");
    assertThat(fileService.updateTextFile(u, py.id(), "print(2)", null).mimeType())
        .isEqualTo("text/plain");
    assertThatThrownBy(() -> fileService.updateTextFile(u, bin.id(), "x", null))
        .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class);
    assertThatThrownBy(() -> fileService.updateTextFile(u, pdf.id(), "x", null))
        .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class);
    assertThat(versionsRepo.listForDriveFile(pdf.id())).hasSize(1);
  }

  /** 갱신 경로의 크기 상한은 UTF-8 바이트 기준 10MB — 글자 수는 상한 아래여도 3바이트 한글이면 거부한다. 버전은 늘지 않는다. */
  @Test
  void updateTextFile_over10MBInUtf8_isRejected() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.createTextFile(u, sp.id(), null, "긴글.md", "x", null);
    String big = "가".repeat((int) (DriveFileService.TEXT_FILE_MAX_BYTES / 3) + 1);
    assertThat((long) big.length()).isLessThan(DriveFileService.TEXT_FILE_MAX_BYTES);

    assertThatThrownBy(() -> fileService.updateTextFile(u, f.id(), big, null))
        .isInstanceOf(com.workplace.file.exception.FileSizeLimitExceededException.class);
    assertThat(versionsRepo.listForDriveFile(f.id())).hasSize(1);
  }

  /** 갱신 경로도 할당량을 넘으면 409(DriveQuotaExceededException) — 버전은 늘지 않는다. */
  @Test
  void updateTextFile_overQuota_isRejected() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.createTextFile(u, sp.id(), null, "a.md", "x", null);
    dsl.update(com.workplace.jooq.Tables.TENANT)
        .set(com.workplace.jooq.Tables.TENANT.QUOTA_BYTES, 0L)
        .where(com.workplace.jooq.Tables.TENANT.ID.eq(1L))
        .execute();

    assertThatThrownBy(() -> fileService.updateTextFile(u, f.id(), "y", null))
        .isInstanceOf(com.workplace.drive.exception.DriveQuotaExceededException.class);
    assertThat(versionsRepo.listForDriveFile(f.id())).hasSize(1);
  }

  /** ID 지정 새 버전 — 이름으로 찾지 않아 소스 이름이 달라도 그 파일에 들어가고, 저장 이름은 파일의 지금 이름이다. */
  @Test
  void addVersion_bindsById_usesCurrentName() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse f = fileService.createTextFile(u, sp.id(), null, "원래.md", "x", null);
    fileService.rename(u, f.id(), "바뀐.md");

    DriveFileResponse v2 =
        fileService.addVersion(
            u,
            f.id(),
            com.workplace.file.service.UploadSource.ofBytes(
                "원래.md", null, "y".getBytes(java.nio.charset.StandardCharsets.UTF_8)));

    assertThat(v2.id()).isEqualTo(f.id());
    assertThat(v2.name()).isEqualTo("바뀐.md");
    assertThat(v2.versionCount()).isEqualTo(2);
    assertThat(
            dsl.select(FILE.ORIGINAL_NAME)
                .from(FILE)
                .where(FILE.ID.eq(v2.fileId()))
                .fetchOne(FILE.ORIGINAL_NAME))
        .isEqualTo("바뀐.md");
    // 옛 이름으로 새 파일이 생기지 않았다
    assertThat(
            dsl.fetchExists(
                com.workplace.jooq.Tables.DRIVE_FILE,
                com.workplace.jooq.Tables.DRIVE_FILE
                    .SPACE_ID
                    .eq(sp.id())
                    .and(com.workplace.jooq.Tables.DRIVE_FILE.NAME.eq("원래.md"))))
        .isFalse();
  }

  // ── 최종 리뷰 I3·I4·M2: 추출 텍스트가 원문과 다른 파일은 내용으로 고쳐 쓰지 않는다 ──────────────

  /** 원시 바이트 그대로 올린 파일(멀티파트) — UTF-8 이 아닌 원문 시험용. */
  private DriveFileResponse uploadBytes(long u, long spaceId, String name, String mime, byte[] body)
      throws Exception {
    return fileService.upload(u, spaceId, null, new MockMultipartFile("file", name, mime, body));
  }

  /**
   * UTF-8 이 아닌 원문(CP949 "가나")은 409 — 워커가 대체 문자로 읽어 한글이 깨진 채 굳는다. 끝이 잘린 UTF-8 바이트열("가"의 앞 두 바이트)도
   * 같고, html 도 다르지 않다(WP-1339). 버전은 늘지 않고, 읽기는 원본 대신 추출 텍스트를 준다.
   */
  @Test
  void updateTextFile_nonUtf8Original_conflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    byte[] cp949 = {(byte) 0xB0, (byte) 0xA1, (byte) 0xB3, (byte) 0xAA, '\n'};
    byte[] cutUtf8 = {'a', ',', 'b', '\n', (byte) 0xEA, (byte) 0xB0};
    DriveFileResponse csv = uploadBytes(u, sp.id(), "표.csv", "text/csv", cp949);
    DriveFileResponse txt = uploadBytes(u, sp.id(), "끝.txt", "text/plain", cutUtf8);
    byte[] cp949Html = {'<', 'p', '>', (byte) 0xB0, (byte) 0xA1, '<', '/', 'p', '>'};
    DriveFileResponse html = uploadBytes(u, sp.id(), "옛.html", "text/html", cp949Html);

    for (DriveFileResponse f : new DriveFileResponse[] {csv, txt, html}) {
      assertThatThrownBy(() -> fileService.updateTextFile(u, f.id(), "a,b", null))
          .as(f.name())
          .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class)
          .hasMessageContaining("UTF-8")
          .hasMessageEndingWith("업로드 링크로 파일을 올리세요");
      assertThat(versionsRepo.listForDriveFile(f.id())).hasSize(1);
      markExtracted(f, "추출본");
      assertThat(fileService.readText(u, f.id(), 0, 100).text()).as(f.name()).isEqualTo("추출본");
    }
    // 올바른 UTF-8(한글·이모지·BOM 없음)은 그대로 고쳐 쓸 수 있다.
    DriveFileResponse ok =
        uploadBytes(
            u,
            sp.id(),
            "좋음.csv",
            "text/csv",
            "가,😀\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
    assertThat(fileService.updateTextFile(u, ok.id(), "나,😀", null).versionCount()).isEqualTo(2);
  }

  /**
   * WP-1339: 추출이 잘린 텍스트 파일(워커 MAX_CHARS 초과, file_extraction.truncated)도 읽기가 원본 전문을 주므로(잘림 false)
   * 내용으로 고쳐 쓸 수 있다 — AI 가 읽은 것이 덮어쓸 원본과 같다. 추출이 아직 PENDING 이어도 같다.
   */
  @Test
  void readAndUpdate_truncatedExtraction_readsRawSource_andIsRewritable() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse big = fileService.createTextFile(u, sp.id(), null, "큰.md", "앞부분\n뒷부분", null);
    DriveFileResponse pending = fileService.createTextFile(u, sp.id(), null, "대기.md", "x", null);
    dsl.update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, "앞부분")
        .set(FILE_EXTRACTION.TRUNCATED, true)
        .where(FILE_EXTRACTION.FILE_ID.eq(big.fileId()))
        .execute();

    var read = fileService.readText(u, big.id(), 0, 32000);
    assertThat(read.status()).isEqualTo("READY");
    assertThat(read.text()).isEqualTo("앞부분\n뒷부분");
    assertThat(read.truncated()).isFalse();
    assertThat(read.nextOffset()).isNull();
    assertThat(fileService.updateTextFile(u, big.id(), "앞부분\n뒷부분 고침", null).versionCount())
        .isEqualTo(2);
    assertThat(
            dsl.select(FILE_EXTRACTION.STATUS)
                .from(FILE_EXTRACTION)
                .where(FILE_EXTRACTION.FILE_ID.eq(pending.fileId()))
                .fetchOne(FILE_EXTRACTION.STATUS))
        .isEqualTo("PENDING");
    assertThat(fileService.readText(u, pending.id(), 0, 100).text()).isEqualTo("x");
    assertThat(fileService.updateTextFile(u, pending.id(), "y", null).versionCount()).isEqualTo(2);
  }

  /**
   * WP-1339: 브라우저가 octet-stream 으로 올린 .py(추출하지 않는 형식)도 이름 확장자로 텍스트 파일로 보아 원본을 READY 로 준다 — 추출 상태와
   * 무관하다. 빈 파일은 빈 글자(전체 0자, 다음 구간 없음)다.
   */
  @Test
  void readText_octetStreamCodeFile_andEmptyFile_readRawSource() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse py =
        uploadAs(u, sp.id(), "run.py", "application/octet-stream", "print('가')\n");
    DriveFileResponse empty = uploadBytes(u, sp.id(), "빈.txt", "text/plain", new byte[0]);

    var read = fileService.readText(u, py.id(), 0, 32000);
    assertThat(read.status()).isEqualTo("READY");
    assertThat(read.text()).isEqualTo("print('가')\n");
    assertThat(read.truncated()).isFalse();
    var none = fileService.readText(u, empty.id(), 0, 100);
    assertThat(none.status()).isEqualTo("READY");
    assertThat(none.text()).isEmpty();
    assertThat(none.totalChars()).isZero();
    assertThat(none.nextOffset()).isNull();
  }

  /**
   * 현재 버전이 10MB 를 넘으면 409 — 잘림 표시가 없어도(추출 상한 초과 SKIPPED·추출하지 않는 형식) 테넌트 잠금을 쥔 채 큰 blob 을 끝까지 읽지
   * 않는다. csv 는 DATA 범주라 10MB 를 넘게 올릴 수 있다. 버전은 늘지 않는다.
   */
  @Test
  void updateTextFile_originalOver10MB_conflicts() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    byte[] big = new byte[(int) DriveFileService.TEXT_FILE_MAX_BYTES + 1];
    java.util.Arrays.fill(big, (byte) 'a');
    DriveFileResponse csv = uploadBytes(u, sp.id(), "큰표.csv", "text/csv", big);

    assertThatThrownBy(() -> fileService.updateTextFile(u, csv.id(), "a", null))
        .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class)
        .hasMessageContaining("10MB")
        .hasMessageEndingWith("업로드 링크로 파일을 올리세요");
    assertThat(versionsRepo.listForDriveFile(csv.id())).hasSize(1);
    // 읽기도 같은 판정이라 원본을 통째로 올리지 않고 추출 텍스트를 준다(WP-1339).
    markExtracted(csv, "추출본");
    assertThat(fileService.readText(u, csv.id(), 0, 100).text()).isEqualTo("추출본");
  }

  /**
   * 이름으로 만든 텍스트가 같은 이름의 기존 파일에 흡수될 때도 갱신과 같은 규칙(최종 리뷰 M2) — docx 는 409 이고 버전·FILE 행이 늘지 않는다(blob 저장
   * 전에 거절), html 은 새 버전이 된다(WP-1338), yaml 은 지금 MIME(application/x-yaml)을 유지한다.
   */
  @Test
  void createTextFile_sameNameExisting_followsUpdateRules() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    DriveFileResponse doc =
        uploadBytes(
            u,
            sp.id(),
            "보고서.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            new byte[] {1, 2, 3});
    DriveFileResponse html = uploadAs(u, sp.id(), "page.html", "text/html", "<p>a</p>");
    DriveFileResponse yaml = uploadAs(u, sp.id(), "설정.yaml", "application/x-yaml", "a: 1");
    int filesBefore = dsl.fetchCount(FILE, FILE.UPLOADED_BY.eq(u));

    // 같은 이름 경로 문구는 "같은 이름의 파일(사유)이 있어" 다른 이름을 권한다(최종 리뷰 m2) — 호출자는 그 파일이 있는 줄 모를 수 있다.
    assertThatThrownBy(() -> fileService.createTextFile(u, sp.id(), null, "보고서.docx", "본문", null))
        .isInstanceOf(com.workplace.drive.exception.DriveNotTextFileException.class)
        .hasMessage("같은 이름의 파일(텍스트 아님)이 있어 내용으로 새 버전을 만들 수 없습니다. 다른 이름을 쓰거나 업로드 링크로 올리세요");
    // 파일 지정 갱신은 그 파일을 고칠 수 없다는 문구 그대로다.
    assertThatThrownBy(() -> fileService.updateTextFile(u, doc.id(), "a", null))
        .hasMessageStartingWith("텍스트 파일만");
    assertThat(versionsRepo.listForDriveFile(doc.id())).hasSize(1);
    assertThat(dsl.fetchCount(FILE, FILE.UPLOADED_BY.eq(u))).isEqualTo(filesBefore);

    DriveFileResponse htmlV2 =
        fileService.createTextFile(u, sp.id(), null, "page.html", "<p>b</p>", null);
    assertThat(htmlV2.id()).isEqualTo(html.id());
    assertThat(htmlV2.versionCount()).isEqualTo(2);

    DriveFileResponse yamlV2 =
        fileService.createTextFile(u, sp.id(), null, "설정.yaml", "a: 2", null);
    assertThat(yamlV2.id()).isEqualTo(yaml.id());
    assertThat(yamlV2.versionCount()).isEqualTo(2);
    assertThat(yamlV2.mimeType()).isEqualTo("application/x-yaml");
  }

  /** WP-3449: 파일을 쪽 크기 1·3 으로 이어 받아도 한 번에 받은 한글 먼저 차례와 같다. */
  @Test
  void listInFolder_pagedKeepsKoreanFirstOrder() throws Exception {
    long u = seedUser();
    DriveSpaceResponse sp = spaceService.createTeamSpace(u, "팀");
    for (String n : NameOrderSamples.INPUT) {
      fileService.upload(
          u, sp.id(), null, new MockMultipartFile("file", n, "text/plain", n.getBytes()));
    }
    for (int size : new int[] {1, 3}) {
      List<String> names = new java.util.ArrayList<>();
      for (int off = 0; off < NameOrderSamples.SORTED.size(); off += size) {
        folderService
            .listItems(u, sp.id(), null, size, off)
            .files()
            .forEach(f -> names.add(f.name()));
      }
      assertThat(names).as("쪽 크기 %d", size).containsExactlyElementsOf(NameOrderSamples.SORTED);
    }
  }
}
