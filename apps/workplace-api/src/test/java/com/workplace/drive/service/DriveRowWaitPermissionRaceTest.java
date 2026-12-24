package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.drive.api.AttachmentSourceProvider;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileVersionRepository;
import com.workplace.file.service.FileUploadService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 파일 삭제·이름 변경·이동, 폴더 만들기, 첨부 가져오기, 업로드·복사가 행 잠금(이름 유일 인덱스·대상 폴더 행·첨부 file 행 포함)을 기다리는 사이 편집 권한을 잃으면
 * 아무것도 남기지 않는다(WP-3405). 겹침은 그 잠금을 쥔 채 변경하고 요청이 기다리는 것을 확인해 강제한다.
 */
class DriveRowWaitPermissionRaceTest extends DrivePermissionRaceTestSupport {

  @Autowired DriveBulkService bulkService;
  @Autowired DrivePermissions perms;
  @Autowired FileUploadService fileUpload;
  @Autowired DriveChangeNotifier notifier;
  @Autowired DriveFileVersionRepository versionRepository;

  /** 원본 공간 루트의 파일 a.txt 와 b.txt. */
  private long file;

  private long other;

  /** 원본 공간의 폴더(안에 파일 하나). */
  private long origin;

  /** 원본 공간의 빈 폴더(이동 대상). */
  private long destination;

  /** 가져올 첨부의 core file id — 만료 예정 상태로 둔다. */
  private long attachment;

  /** 첨부 접근을 늘 허용하는 출처로 만든 서비스. */
  private DriveLinkService linkService;

  @BeforeEach
  void seedItems() throws Exception {
    file = file(source, null, "a.txt");
    other = file(source, null, "b.txt");
    origin = folder(source, null, "원본");
    file(source, origin, "in.txt");
    destination = folder(source, null, "대상");
    seedAttachment();
  }

  /** 대상 공간에 올린 파일의 file 을 만료 예정 첨부로 쓴다. 프록시가 없는 서비스라 요청 쪽에서 트랜잭션을 연다. */
  private void seedAttachment() throws Exception {
    long uploaded = file(target, null, "att.txt");
    attachment = callInTenant(1L, () -> fileRepository.findRow(uploaded).orElseThrow()).fileId();
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(FILE)
                .set(FILE.EXPIRES_AT, OffsetDateTime.now().plusDays(1))
                .where(FILE.ID.eq(attachment))
                .execute());
    AttachmentSourceProvider provider = mock(AttachmentSourceProvider.class);
    when(provider.sourceType()).thenReturn("TEST");
    when(provider.canAccessFile(anyLong(), anyLong())).thenReturn(true);
    linkService =
        new DriveLinkService(
            refs,
            fileRepository,
            versionRepository,
            folderRepository,
            spaces,
            perms,
            fileUpload,
            notifier,
            List.of(),
            List.of(provider));
  }

  @Test
  void fileDeleteRejectedWhenMemberRemoved() throws Exception {
    assertRejected(lockFile(file), removeFrom(source), delete(), DriveFileNotFoundException.class);
    assertThat(editorAuditLogs()).isZero();
  }

  @Test
  void fileDeleteRejectedWhenDowngraded() throws Exception {
    assertRejected(lockFile(file), downgradeIn(source), delete(), DriveForbiddenException.class);
  }

  @Test
  void fileDeleteRejectedWhenArchived() throws Exception {
    assertRejected(lockFile(file), archiveSource(), delete(), DriveForbiddenException.class);
  }

  @Test
  void fileRenameRejectedWhenMemberRemoved() throws Exception {
    assertRejected(lockFile(file), removeFrom(source), rename(), DriveFileNotFoundException.class);
    assertThat(editorAuditLogs()).isZero();
  }

  @Test
  void fileRenameRejectedWhenArchived() throws Exception {
    assertRejected(lockFile(file), archiveSource(), rename(), DriveForbiddenException.class);
  }

  @Test
  void fileRenameRejectedWhenRemovedWhileWaitingForNameIndex() throws Exception {
    assertRejected(
        takeFileName(other, "새.txt"),
        removeFrom(source),
        rename(),
        DriveFileNotFoundException.class);
  }

  @Test
  void fileMoveRejectedWhenMemberRemoved() throws Exception {
    assertRejected(lockFile(file), removeFrom(source), move(), DriveFileNotFoundException.class);
  }

  @Test
  void fileMoveRejectedWhenArchived() throws Exception {
    assertRejected(lockFile(file), archiveSource(), move(), DriveForbiddenException.class);
  }

  @Test
  void fileMoveRejectedWhenRemovedWhileWaitingForTargetFolderRow() throws Exception {
    assertRejected(
        lockFolder(destination), removeFrom(source), move(), DriveFileNotFoundException.class);
  }

  @Test
  void bulkFileMoveRolledBackWhenRemovedWhileWaitingForLastFileRow() throws Exception {
    // 일괄 이동은 id 오름차순으로 옮긴다 — 뒤의 파일을 쥐면 앞 파일을 옮긴 뒤에 기다린다.
    assertThat(other).isGreaterThan(file);
    assertRejected(
        lockFile(other),
        removeFrom(source),
        done(
            () ->
                bulkService.bulkMove(editor, source, List.of(file, other), List.of(), destination)),
        DriveFileNotFoundException.class);
  }

  @Test
  void bulkFileMoveRolledBackWhenRemovedFromEarlierSpaceWhileWaitingInAnother() throws Exception {
    // 원본 공간 파일을 루트로 옮긴 뒤 대상 공간 파일을 기다린다 — 그사이 원본 공간의 권한만 잃는다.
    long inSource = file(source, origin, "앞.txt");
    long inTarget = file(target, folder(target, null, "폴더"), "뒤.txt");
    assertRejected(
        lockFile(inTarget),
        removeFrom(source),
        done(
            () ->
                bulkService.bulkMove(editor, target, List.of(inSource, inTarget), List.of(), null)),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void fileWritesSucceedWhenNothingChanged() throws Exception {
    assertThat(whileRequestWaits(lockFile(file), () -> {}, rename())).isEqualTo("done");
    assertThat(whileRequestWaits(lockFile(file), () -> {}, move())).isEqualTo("done");
    assertThat(filePlace(file)).isEqualTo(new Place(source, destination));
    assertThat(whileRequestWaits(lockFile(file), () -> {}, delete())).isEqualTo("done");
    assertThat(liveFiles(source)).isEqualTo(2);
    // 거절 테스트의 isZero 가 감사 로그를 제대로 세는지 보는 대조군(WP-3405).
    assertThat(editorAuditLogs()).isNotZero();
  }

  @Test
  void folderCreateRejectedWhenMemberRemoved() throws Exception {
    assertRejected(
        lockSpace(), removeFrom(source), create(null), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderCreateRejectedWhenArchived() throws Exception {
    assertRejected(lockSpace(), archiveSource(), create(null), DriveForbiddenException.class);
  }

  @Test
  void folderCreateRejectedWhenRemovedWhileWaitingForParentRow() throws Exception {
    assertRejected(
        lockFolder(origin), removeFrom(source), create(origin), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderCreateRejectedWhenRemovedWhileWaitingForNameIndex() throws Exception {
    assertRejected(
        takeFolderName(null, "새 폴더"),
        removeFrom(source),
        create(null),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void folderResolveRejectedWhenMemberRemoved() throws Exception {
    assertRejected(
        lockSpace(), removeFrom(source), resolve(null, "새 폴더"), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderResolveRejectedWhenDowngradedWhileWaitingForParentRow() throws Exception {
    assertRejected(
        lockFolder(origin),
        downgradeIn(source),
        resolve(origin, "새 폴더"),
        DriveForbiddenException.class);
  }

  @Test
  void importRejectedWhenMemberRemoved() throws Exception {
    assertImportRejected(lockSpace(), removeFrom(source), null, DriveSpaceNotFoundException.class);
  }

  @Test
  void importRejectedWhenArchived() throws Exception {
    assertImportRejected(lockSpace(), archiveSource(), null, DriveForbiddenException.class);
  }

  @Test
  void importRejectedWhenRemovedWhileWaitingForFolderRow() throws Exception {
    assertImportRejected(
        lockFolder(destination),
        removeFrom(source),
        destination,
        DriveSpaceNotFoundException.class);
  }

  @Test
  void importRejectedWhenRemovedWhileWaitingForAttachmentRow() throws Exception {
    assertImportRejected(
        lockAttachment(), removeFrom(source), null, DriveSpaceNotFoundException.class);
  }

  @Test
  void folderCreateAndImportSucceedWhenNothingChanged() throws Exception {
    int folders = liveFolders(source);
    int files = liveFiles(source);
    assertThat(whileRequestWaits(lockSpace(), () -> {}, create(null))).isEqualTo("done");
    assertThat(whileRequestWaits(lockSpace(), () -> {}, resolve(null, "다른 폴더"))).isEqualTo("done");
    assertThat(whileRequestWaits(lockSpace(), () -> {}, importInto(null))).isEqualTo("done");
    assertThat(liveFolders(source)).isEqualTo(folders + 2);
    assertThat(liveFiles(source)).isEqualTo(files + 1);
    assertThat(attachmentExpiresAt()).isNull();
  }

  @Test
  void uploadRejectedWhenRemovedWhileWaitingForNameIndex() throws Exception {
    assertRejected(
        takeFileName(other, "새.txt"),
        removeFrom(source),
        () ->
            fileService.upload(
                editor,
                source,
                null,
                new MockMultipartFile("file", "새.txt", "text/plain", "x".getBytes())),
        DriveSpaceNotFoundException.class);
    assertThat(editorFiles()).isZero();
  }

  @Test
  void fileCopyRejectedWhenRemovedWhileWaitingForNameIndex() throws Exception {
    long holder = file(source, destination, "x.txt");
    assertRejected(
        takeFileName(holder, "a.txt"),
        removeFrom(source),
        () -> fileService.copy(editor, file, destination),
        DriveFileNotFoundException.class);
  }

  @Test
  void fileTransferCopyRejectedWhenRemovedWhileWaitingForNameIndex() throws Exception {
    long holder = file(target, null, "x.txt");
    assertRejected(
        takeFileName(holder, "a.txt"),
        removeFrom(target),
        () -> transfers.copyFile(editor, file, target, null),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void folderCopyRejectedWhenRemovedWhileWaitingForNameIndex() throws Exception {
    assertRejected(
        takeFolderName(destination, "원본"),
        removeFrom(source),
        () -> folderService.copy(editor, origin, destination),
        DriveFolderNotFoundException.class);
  }

  /** 가져오기 거절 — 새 행이 없고 첨부의 만료 예정도 그대로다. */
  private void assertImportRejected(
      Runnable lock, Runnable change, Long folderId, Class<?> expected) throws Exception {
    assertRejected(lock, change, importInto(folderId), expected);
    assertThat(attachmentExpiresAt()).isNotNull();
  }

  /** 원본 공간 행을 쥔다. */
  private Runnable lockSpace() {
    return () -> spaces.lockForUpdate(source);
  }

  /** 폴더 행을 쥔다 — 그 폴더를 부모·대상으로 공유 잠금하는 요청이 기다린다. */
  private Runnable lockFolder(long folderId) {
    return () -> folderRepository.lockLiveSubtree(folderId);
  }

  /** 원본 공간의 parent(null=루트) 밑에 그 이름 폴더를 넣었다 지워, 커밋 전까지 이름 유일 인덱스만 쥔다. */
  private Runnable takeFolderName(Long parentId, String name) {
    return () -> folderRepository.delete(folderRepository.insert(source, parentId, name));
  }

  /** 첨부의 file 행을 쥔다 — drive_file 의 FK 확인은 지나가고 영구화 UPDATE 만 기다린다. */
  private Runnable lockAttachment() {
    return () ->
        baseDsl.select(FILE.ID).from(FILE).where(FILE.ID.eq(attachment)).forNoKeyUpdate().fetch();
  }

  private Callable<Object> create(Long parentId) {
    return done(() -> folderService.create(editor, source, parentId, "새 폴더"));
  }

  private Callable<Object> resolve(Long parentId, String name) {
    return done(() -> folderService.resolveOrCreate(editor, source, parentId, name));
  }

  private Callable<Object> importInto(Long folderId) {
    return done(
        () ->
            new TransactionTemplate(txManager)
                .executeWithoutResult(
                    st -> linkService.importAttachment(editor, source, folderId, attachment)));
  }

  private OffsetDateTime attachmentExpiresAt() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(attachment))
                .fetchOne(FILE.EXPIRES_AT));
  }

  /** 다른 파일이 그 이름을 잠깐 가졌다 돌려놓아, 커밋 전까지 이름 유일 인덱스만 쥔다 — 요청이 다루는 파일 행은 잠기지 않는다. */
  private Runnable takeFileName(long otherFileId, String name) {
    return () -> {
      String original = fileRepository.findRow(otherFileId).orElseThrow().name();
      fileRepository.rename(otherFileId, name);
      fileRepository.rename(otherFileId, original);
    };
  }

  /** editor 가 올린 file 행 수. */
  private int editorFiles() {
    return callInTenant(1L, () -> baseDsl.fetchCount(FILE, FILE.UPLOADED_BY.eq(editor)));
  }

  private Callable<Object> delete() {
    return done(() -> fileService.delete(editor, file));
  }

  private Callable<Object> rename() {
    return done(() -> fileService.rename(editor, file, "새.txt"));
  }

  private Callable<Object> move() {
    return done(() -> fileService.move(editor, file, destination));
  }

  /** editor 가 남긴 감사 로그 수. */
  private int editorAuditLogs() {
    return callInTenant(1L, () -> baseDsl.fetchCount(AUDIT_LOG, AUDIT_LOG.USER_ID.eq(editor)));
  }
}
