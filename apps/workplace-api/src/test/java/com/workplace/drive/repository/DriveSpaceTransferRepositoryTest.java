package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_REF;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SHARE_LINK;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_TRANSFER_LINK;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.dto.LinkCount;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.LongStream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 공간을 넘는 이동·복사가 쓰는 저장소 기본 동작(WP-3316). */
@Transactional
class DriveSpaceTransferRepositoryTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired DriveSpaceRepository spaces;
  @Autowired DriveFolderRepository folders;
  @Autowired DriveFileRepository files;
  @Autowired DriveShareLinkRepository links;
  @Autowired DriveFileRefRepository refs;
  @Autowired DriveTransferLinkRepository transfers;
  @Autowired DriveUploadSessionRepository sessions;

  private long userId;
  private long source;
  private long target;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = suffix();
    userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "st_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "St" + s)
            .set(USER.EMAIL, "st_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    source = seedSpace();
    target = seedSpace();
  }

  @AfterEach
  void clearCtx() {
    TenantContext.clear();
  }

  @Test
  void spaceLocks_reportExistence() {
    assertThat(spaces.lockForShare(source)).isTrue();
    assertThat(spaces.lockForUpdate(source)).isTrue();
    assertThat(spaces.lockForShare(-1)).isFalse();
    assertThat(spaces.lockForUpdate(-1)).isFalse();
  }

  @Test
  void lockLiveSubtree_skipsTrashedFolders() {
    long root = folders.insert(source, null, "root");
    long child = folders.insert(source, root, "child");
    long grandChild = folders.insert(source, child, "grand");
    long trashed = folders.insert(source, root, "trashed");
    trashFolder(trashed);

    assertThat(folders.lockLiveSubtree(root)).containsExactlyInAnyOrder(root, child, grandChild);
    assertThat(folders.lockLiveSubtree(trashed)).isEmpty();
  }

  @Test
  void folderAndFileMove_leaveTrashedItemsInSource() {
    long root = folders.insert(source, null, "root");
    long child = folders.insert(source, root, "child");
    long trashedFolder = folders.insert(source, root, "trashed");
    trashFolder(trashedFolder);
    long live = seedFile(source, child, "live.txt");
    long trashedFile = seedFile(source, root, "gone.txt");
    trashFile(trashedFile);

    List<Long> moved = folders.lockLiveSubtree(root);
    folders.moveToSpace(moved, target);
    folders.detachTrashedChildren(moved, source);
    assertThat(files.moveFolderFilesToSpace(moved, source, target)).containsExactly(live);
    files.detachTrashedFiles(moved, source);

    assertThat(folders.findSpaceId(root)).contains(target);
    assertThat(folders.findSpaceId(child)).contains(target);
    assertThat(folderParent(child)).isEqualTo(root);
    assertThat(folderSpace(trashedFolder)).isEqualTo(source);
    assertThat(folderParent(trashedFolder)).isNull();
    assertThat(files.findRow(live).orElseThrow().spaceId()).isEqualTo(target);
    assertThat(files.findRow(live).orElseThrow().folderId()).isEqualTo(child);
    var gone =
        dsl.select(DRIVE_FILE.SPACE_ID, DRIVE_FILE.FOLDER_ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(trashedFile))
            .fetchOne();
    assertThat(gone.value1()).isEqualTo(source);
    assertThat(gone.value2()).isNull();
  }

  @Test
  void fileMoveToSpace_onlyLiveSourceRow() {
    long folder = folders.insert(target, null, "dest");
    long file = seedFile(source, null, "a.txt");
    assertThat(files.moveToSpace(file, target, source, null)).isZero();
    assertThat(files.moveToSpace(file, source, target, folder)).isEqualTo(1);
    assertThat(files.findRow(file).orElseThrow().spaceId()).isEqualTo(target);
    assertThat(files.findRow(file).orElseThrow().folderId()).isEqualTo(folder);
    trashFile(file);
    assertThat(files.moveToSpace(file, target, source, null)).isZero();
  }

  @Test
  void updateFolder_ignoresOtherSpace() {
    long folder = folders.insert(source, null, "f");
    long file = seedFile(source, null, "a.txt");
    assertThat(files.updateFolder(file, target, folder)).isZero();
    assertThat(files.updateFolder(file, source, folder)).isEqualTo(1);
  }

  @Test
  void countActive_excludesRevokedAndExpired() {
    long folder = folders.insert(source, null, "f");
    long file = seedFile(source, folder, "a.txt");
    link(file, null, "EXTERNAL", null);
    link(file, null, "INTERNAL", OffsetDateTime.now().plusDays(1));
    link(null, folder, "INTERNAL", null);
    link(file, null, "EXTERNAL", OffsetDateTime.now().minusDays(1));
    links.revoke(link(file, null, "EXTERNAL", null));

    assertThat(links.countActive(List.of(file), List.of(folder))).isEqualTo(new LinkCount(1, 2));
    assertThat(links.countActive(List.of(file), List.of())).isEqualTo(new LinkCount(1, 1));
    assertThat(links.countActive(List.of(), List.of())).isEqualTo(new LinkCount(0, 0));
  }

  @Test
  void revokeAndRebind_revokesAllAndMovesEveryRow() {
    long folder = folders.insert(source, null, "f");
    long file = seedFile(source, folder, "a.txt");
    long active = link(file, null, "EXTERNAL", null);
    long internal = link(null, folder, "INTERNAL", null);
    long expired = link(file, null, "EXTERNAL", OffsetDateTime.now().minusDays(1));
    long revoked = link(file, null, "EXTERNAL", null);
    OffsetDateTime past = OffsetDateTime.now().minusDays(3).withNano(0);
    dsl.update(DRIVE_SHARE_LINK)
        .set(DRIVE_SHARE_LINK.REVOKED_AT, past)
        .where(DRIVE_SHARE_LINK.ID.eq(revoked))
        .execute();

    assertThat(links.revokeAndRebind(List.of(file), List.of(folder), target))
        .isEqualTo(new LinkCount(1, 1));

    var rows =
        dsl.select(DRIVE_SHARE_LINK.ID, DRIVE_SHARE_LINK.SPACE_ID, DRIVE_SHARE_LINK.REVOKED_AT)
            .from(DRIVE_SHARE_LINK)
            .where(DRIVE_SHARE_LINK.ID.in(active, internal, expired, revoked))
            .fetch();
    assertThat(rows).hasSize(4);
    assertThat(rows).allSatisfy(r -> assertThat(r.value2()).isEqualTo(target));
    assertThat(rows).allSatisfy(r -> assertThat(r.value3()).isNotNull());
    assertThat(rows)
        .filteredOn(r -> r.value1() == revoked)
        .allSatisfy(r -> assertThat(r.value3().isEqual(past)).isTrue());
    assertThat(links.revokeAndRebind(List.of(), List.of(), target)).isEqualTo(new LinkCount(0, 0));
  }

  @Test
  void stampLinkedSpace_keepsFirstValue() {
    long file = seedFile(source, null, "a.txt");
    refs.insertIgnore(file, "ISSUE", 1L, userId);
    refs.stampLinkedSpace(List.of(file), source);
    refs.insertIgnore(file, "ISSUE", 2L, userId);
    refs.stampLinkedSpace(List.of(file), target);
    refs.stampLinkedSpace(List.of(), target);

    assertThat(
            dsl.select(DRIVE_FILE_REF.LINKED_SPACE_ID)
                .from(DRIVE_FILE_REF)
                .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(file))
                .orderBy(DRIVE_FILE_REF.SOURCE_ID)
                .fetch(DRIVE_FILE_REF.LINKED_SPACE_ID))
        .containsExactly(source, target);
  }

  @Test
  void transferLinksAndUploadSessions_followMovedItems() {
    long folder = folders.insert(source, null, "f");
    long file = seedFile(source, folder, "a.txt");
    OffsetDateTime later = OffsetDateTime.now().plusHours(1);
    long download = transfers.insert("DOWNLOAD", suffix(), userId, source, null, file, null, later);
    long upload = transfers.insert("UPLOAD", suffix(), userId, source, folder, null, "n", later);
    long rootUpload = transfers.insert("UPLOAD", suffix(), userId, source, null, null, "n", later);
    UUID inFolder = UUID.randomUUID();
    UUID atRoot = UUID.randomUUID();
    sessions.insert(inFolder, userId, source, folder, "n", "text/plain", 1, later);
    sessions.insert(atRoot, userId, source, null, "n", "text/plain", 1, later);

    transfers.moveToSpace(List.of(file), List.of(folder), target);
    sessions.moveToSpace(List.of(folder), target);
    transfers.moveToSpace(List.of(), List.of(), source);
    sessions.moveToSpace(List.of(), source);

    assertThat(transferSpace(download)).isEqualTo(target);
    assertThat(transferSpace(upload)).isEqualTo(target);
    assertThat(transferSpace(rootUpload)).isEqualTo(source);
    assertThat(sessions.findActive(inFolder, userId).orElseThrow().spaceId()).isEqualTo(target);
    assertThat(sessions.findActive(atRoot, userId).orElseThrow().spaceId()).isEqualTo(source);
  }

  /** 아주 큰 폴더를 옮겨도 PostgreSQL 바인드 값 상한(32767)에 걸려 실패하지 않는다. */
  @Test
  void hugeSelections_doNotHitBindLimit() {
    long folder = folders.insert(source, null, "f");
    long file = seedFile(source, folder, "a.txt");
    link(file, null, "EXTERNAL", null);
    refs.insertIgnore(file, "ISSUE", 1L, userId);
    // 없는 id 로 채워 시드 없이 크기만 키운다.
    List<Long> ids =
        new ArrayList<>(LongStream.rangeClosed(1, 40_000).map(i -> -i).boxed().toList());
    ids.add(file);
    List<Long> folderIds =
        new ArrayList<>(LongStream.rangeClosed(1, 40_000).map(i -> -i).boxed().toList());
    folderIds.add(folder);

    assertThat(links.countActive(ids, folderIds)).isEqualTo(new LinkCount(1, 0));
    assertThat(files.findLiveIdsInFolders(folderIds)).containsExactly(file);
    assertThat(files.lockLiveRowsByIdsOrFolders(ids, folderIds)).containsExactly(file);
    assertThat(files.findAnyOutsideSpace(ids, source)).isEmpty();
    assertThat(files.moveFolderFilesToSpace(folderIds, source, target)).containsExactly(file);
    assertThat(links.revokeAndRebind(ids, folderIds, target)).isEqualTo(new LinkCount(1, 0));
    refs.stampLinkedSpace(ids, source);
    transfers.moveToSpace(ids, folderIds, target);
    assertThat(
            dsl.fetchValue(DRIVE_FILE_REF.LINKED_SPACE_ID, DRIVE_FILE_REF.DRIVE_FILE_ID.eq(file)))
        .isEqualTo(source);
  }

  /** 파일 수만 건이 든 폴더도 한 번에 옮긴다 — 잠근 id 를 그대로 UPDATE 에 넘기는 자리까지 본다. */
  @Test
  void hugeFolder_movesAllFiles() {
    long folder = folders.insert(source, null, "big");
    long core = files.findRow(seedFile(source, null, "seed.txt")).orElseThrow().fileId();
    int count = 33_000;
    dsl.execute(
        "INSERT INTO drive_file (space_id, folder_id, file_id, name)"
            + " SELECT ?, ?, ?, 'n' || g FROM generate_series(1, ?) g",
        source,
        folder,
        core,
        count);
    assertThat(files.moveFolderFilesToSpace(List.of(folder), source, target)).hasSize(count);
    assertThat(dsl.fetchCount(DRIVE_FILE, DRIVE_FILE.SPACE_ID.eq(target))).isEqualTo(count);
  }

  // --- 시드·확인 도우미 ---

  private static String suffix() {
    return UUID.randomUUID().toString().replace("-", "");
  }

  private long seedSpace() {
    return dsl.insertInto(DRIVE_SPACE)
        .set(DRIVE_SPACE.TYPE, "TEAM")
        .set(DRIVE_SPACE.NAME, "sp_" + suffix())
        .set(DRIVE_SPACE.OWNER_ID, userId)
        .returning(DRIVE_SPACE.ID)
        .fetchOne()
        .getId();
  }

  private long seedFile(long spaceId, Long folderId, String name) {
    long coreFileId =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, name)
            .set(FILE.STORED_NAME, "stored-" + suffix())
            .set(FILE.STORAGE_PATH, "/tmp/" + suffix())
            .set(FILE.MIME_TYPE, "text/plain")
            .set(FILE.SIZE_BYTES, 3L)
            .set(FILE.UPLOADED_BY, userId)
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    return files.insert(spaceId, folderId, coreFileId, name);
  }

  private long link(Long fileId, Long folderId, String audience, OffsetDateTime expiresAt) {
    return links.insert(
        fileId, folderId, source, suffix(), "enc", audience, null, expiresAt, userId);
  }

  private void trashFolder(long id) {
    dsl.update(DRIVE_FOLDER)
        .set(DRIVE_FOLDER.TRASHED_AT, OffsetDateTime.now())
        .where(DRIVE_FOLDER.ID.eq(id))
        .execute();
  }

  private void trashFile(long id) {
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.TRASHED_AT, OffsetDateTime.now())
        .where(DRIVE_FILE.ID.eq(id))
        .execute();
  }

  private Long folderParent(long id) {
    return dsl.select(DRIVE_FOLDER.PARENT_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(id))
        .fetchOne(DRIVE_FOLDER.PARENT_ID);
  }

  private Long folderSpace(long id) {
    return dsl.select(DRIVE_FOLDER.SPACE_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(id))
        .fetchOne(DRIVE_FOLDER.SPACE_ID);
  }

  private Long transferSpace(long id) {
    return dsl.select(DRIVE_TRANSFER_LINK.SPACE_ID)
        .from(DRIVE_TRANSFER_LINK)
        .where(DRIVE_TRANSFER_LINK.ID.eq(id))
        .fetchOne(DRIVE_TRANSFER_LINK.SPACE_ID);
  }
}
