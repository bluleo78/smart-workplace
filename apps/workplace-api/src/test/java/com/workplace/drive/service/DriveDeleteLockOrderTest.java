package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 삭제 경로(폴더 삭제·일괄 삭제)의 잠금 순서 — 폴더 행 먼저, 그다음 파일 행 id 오름차순(WP-2532).
 *
 * <p>벌크 이동·되돌리기는 파일 행을 id 오름차순으로 잠근다. 삭제가 파일을 스캔 순서대로 잠그면 서로 반대 순서로 기다려 교착한다 — 스레드 A 가 f1 을 쥔 채 멈추고
 * B(삭제)가 잠금 대기에 들어선 뒤 A 가 f2 를 잡을 수 있어야 한다. f1 을 갱신해 새 튜플이 뒤로 가게 해 스캔 순서가 f2 → f1 이 되도록 한다. 또 일반
 * 이동·동명 새 버전 업로드는 「대상 폴더 공유 잠금 → 파일 행」이라, 삭제가 파일을 폴더보다 먼저 잠그면 그 둘과 교착한다 — 폴더를 쥔 A 가 삭제 대기 중 파일을 잡을
 * 수 있어야 한다.
 */
class DriveDeleteLockOrderTest extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveFileService fileService;
  @Autowired DriveBulkService bulkService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileRepository files;

  private long ownerId;
  private long spaceId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "dl_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Dl" + s)
            .set(USER.EMAIL, "dr_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "삭제잠금순서_" + s).id();
  }

  @AfterEach
  void cleanup() {
    baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
    baseDsl
        .update(DRIVE_FOLDER)
        .setNull(DRIVE_FOLDER.PARENT_ID)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .execute();
    baseDsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(DRIVE_SPACE_MEMBER).where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
    baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(ownerId)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
    TenantContext.clear();
  }

  private long folder(Long parentId, String name) {
    return folderService.create(ownerId, spaceId, parentId, name).id();
  }

  private long upload(Long folderId, String name) throws Exception {
    return fileService
        .upload(
            ownerId,
            spaceId,
            folderId,
            new MockMultipartFile("file", name, "text/plain", "x".getBytes()))
        .id();
  }

  private boolean fileTrashed(long id) {
    return baseDsl.fetchExists(
        DRIVE_FILE, DRIVE_FILE.ID.eq(id).and(DRIVE_FILE.TRASHED_AT.isNotNull()));
  }

  private boolean folderTrashed(long id) {
    return baseDsl.fetchExists(
        DRIVE_FOLDER, DRIVE_FOLDER.ID.eq(id).and(DRIVE_FOLDER.TRASHED_AT.isNotNull()));
  }

  /**
   * A 가 hold 로 행을 쥔 채 멈추고, B 가 bAction(삭제)을 실행해 잠금 대기에 들어선 뒤 A 가 같은 트랜잭션에서 inA 를 실행(lock_timeout
   * 2초)한다. 일반화한 본체(WP-2532) — 파일 행을 쥐는 경우와 폴더를 공유 잠금으로 쥐는 경우(업로드·이동 흉내)를 같이 쓴다.
   */
  private void holdThenRunAndProbe(Runnable hold, Runnable inA, Runnable bAction) throws Exception {
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch bWaiting = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> a =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          st -> {
                            hold.run();
                            locked.countDown();
                            RowLockWaits.awaitQuietly(bWaiting);
                            baseDsl.execute("SET LOCAL lock_timeout = '2s'");
                            inA.run();
                          });
                } finally {
                  TenantContext.clear();
                }
              });
      if (!locked.await(30, TimeUnit.SECONDS)) {
        if (a.isDone()) a.get();
        throw new AssertionError("A 가 잠금을 잡지 못했다");
      }
      Future<Object> bf =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  bAction.run();
                  return "deleted";
                } catch (Exception e) {
                  return e;
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(bf);
      bWaiting.countDown();
      a.get(30, TimeUnit.SECONDS); // 잠금 타임아웃·교착이면 여기서 예외로 실패
      assertThat(bf.get(30, TimeUnit.SECONDS)).isEqualTo("deleted");
    } finally {
      bWaiting.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /**
   * 폴더 b 안에 f1<f2 를 만들고, 힙 물리 순서(ctid)가 f2 → f1 이 될 때까지 f1 행을 갱신한다(갱신된 새 튜플이 뒤로 감). 이름 유니크 인덱스(이름
   * 순)로 스캔하면 id 순과 겹치므로 f1 이 이름도 뒤(z.txt)이게 한다. 한 번의 갱신으로는 빈 공간 재사용 등으로 순서가 안 바뀔 수 있어 확인하며 반복한다 —
   * 그래야 id 순 잠금이 없으면 스캔 순서(f2 먼저)대로 잠가 이 테스트가 실패한다.
   */
  private long[] prepare(long b) throws Exception {
    long f1 = upload(b, "z.txt");
    long f2 = upload(b, "b.txt");
    assertThat(f1).isLessThan(f2);
    for (int i = 0; i < 50 && !physicallyAfter(f1, f2); i++) {
      baseDsl.execute("UPDATE drive_file SET updated_at = now() WHERE id = " + f1);
    }
    assertThat(physicallyAfter(f1, f2)).as("f1 튜플이 f2 뒤에 있어야 스캔 순서가 id 역순이다").isTrue();
    return new long[] {f1, f2};
  }

  /** a 행의 힙 위치(ctid)가 b 보다 뒤인지. */
  private boolean physicallyAfter(long a, long b) {
    return pos(a) > pos(b);
  }

  /** ctid "(page,offset)" 를 정렬 가능한 수로 바꾼다. */
  private long pos(long driveFileId) {
    String c =
        baseDsl
            .fetchOne("SELECT ctid::text FROM drive_file WHERE id = ?", driveFileId)
            .get(0, String.class);
    String[] p = c.replaceAll("[()]", "").split(",");
    return Long.parseLong(p[0]) * 100000L + Long.parseLong(p[1]);
  }

  @Test
  void 폴더_삭제는_파일을_id_순으로_잠근다() throws Exception {
    long b = folder(null, "B");
    long[] f = prepare(b);
    holdThenRunAndProbe(
        () -> lockFile(f[0]), () -> lockFile(f[1]), () -> folderService.delete(ownerId, b));
    assertThat(fileTrashed(f[0])).isTrue();
    assertThat(fileTrashed(f[1])).isTrue();
    assertThat(folderTrashed(b)).isTrue();
  }

  /**
   * 폴더 F 를 공유 잠금으로 쥔 A(일반 이동·동명 새 버전 업로드 흉내: 대상 폴더 FOR SHARE → 파일 행)가, F 삭제(B)가 폴더 행에서 기다리는 동안 F 안
   * 파일 X 를 잡을 수 있어야 한다 — 삭제 경로가 파일을 폴더보다 먼저 잠그도록 바뀌면(회귀) 일반 이동·동명 업로드와 교착한다. 그 회귀를 막는 가드다(WP-2532).
   */
  @Test
  void 폴더_삭제는_폴더를_먼저_잠가_업로드_이동과_교착하지_않는다() throws Exception {
    long f = folder(null, "F");
    long x = upload(f, "x.txt");
    holdThenRunAndProbe(
        () -> holdFolderShared(f), () -> lockFile(x), () -> folderService.delete(ownerId, f));
    assertThat(folderTrashed(f)).isTrue();
    assertThat(fileTrashed(x)).isTrue();
  }

  /** 위와 같은 가드를 일괄 삭제(폴더 F 고름)로 — 일괄 삭제가 파일을 먼저 잠그도록 바뀌면(회귀) 교착한다(WP-2532). */
  @Test
  void 일괄_삭제는_폴더를_먼저_잠가_업로드_이동과_교착하지_않는다() throws Exception {
    long f = folder(null, "F");
    long x = upload(f, "x.txt");
    holdThenRunAndProbe(
        () -> holdFolderShared(f),
        () -> lockFile(x),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(), List.of(f)));
    assertThat(folderTrashed(f)).isTrue();
    assertThat(fileTrashed(x)).isTrue();
  }

  /** 폴더 행을 공유 잠금으로 쥔다 — 이동·업로드의 대상 폴더 잠금(lockLiveSpaceId)과 같은 FOR SHARE. */
  private void holdFolderShared(long folderId) {
    baseDsl
        .select(DRIVE_FOLDER.ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .forShare()
        .fetch();
  }

  /** 파일 행을 배타 잠금으로 쥔다 — 이동의 파일 UPDATE·업로드의 lockActiveRow 흉내. */
  private void lockFile(long driveFileId) {
    baseDsl
        .select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .forUpdate()
        .fetch();
  }

  /** 일괄 삭제는 요청 순서(f2, f1)와 무관하게 파일을 id 순으로 잠가야 한다 — 아니면 A 의 f2 잠금이 B 와 교착한다(WP-2532). */
  @Test
  void 일괄_삭제는_요청_순서와_상관없이_파일을_id_순으로_잠근다() throws Exception {
    long b = folder(null, "B");
    long[] f = prepare(b);
    holdThenRunAndProbe(
        () -> lockFile(f[0]),
        () -> lockFile(f[1]),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(f[1], f[0]), List.of()));
    assertThat(fileTrashed(f[0])).isTrue();
    assertThat(fileTrashed(f[1])).isTrue();
  }

  /**
   * 고른 폴더 서브트리의 파일과 고른 파일을 합쳐 한 번의 id 순으로 잠가야 한다 — 폴더 쪽 큰 id 를 먼저 쥐면 교착한다(WP-2532). 고치기 전 코드는 서브트리
   * 파일(large)을 폴더 표시와 함께 먼저 잠그고 고른 파일(small)을 나중에 잠가, A(small 쥠 → large 요청)와 반대 순서가 되어 교착(40P01)한다
   * — 그래서 고른 파일이 작은 id, 폴더 안 파일이 큰 id 여야 이 테스트가 고치기 전 코드에서 RED 가 된다(리뷰 후속에서 확인).
   */
  @Test
  void 일괄_삭제는_고른_폴더의_파일과_고른_파일을_함께_id_순으로_잠근다() throws Exception {
    long c = folder(null, "C");
    long small = upload(null, "root.txt"); // 고른 루트 파일 — 작은 id
    long large = upload(c, "inner.txt"); // 고른 폴더 안 파일 — 큰 id
    assertThat(small).isLessThan(large);
    holdThenRunAndProbe(
        () -> lockFile(small),
        () -> lockFile(large),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(small), List.of(c)));
    assertThat(fileTrashed(small)).isTrue();
    assertThat(fileTrashed(large)).isTrue();
    assertThat(folderTrashed(c)).isTrue();
  }

  /**
   * 일괄 이동은 요청 순서(f2, f1)와 무관하게 파일을 id 오름차순으로 옮겨야 한다(WP-2532). 요청 순서대로 옮기면 B 가 f2 를 쥔 채 f1 을 기다려,
   * 삭제(폴더 표시 → 파일 id 순 잠금)와 같은 순서가 되지 못해 교착한다. A 가 f1 을 쥐고 B(bulkMove [f2, f1])가 기다리는 동안 A 가 f2 를
   * 잡을 수 있어야 한다 — 정렬돼 있으면 B 는 f1 에서만 기다리고 f2 를 쥐지 않는다.
   */
  @Test
  void 일괄_이동은_요청_순서와_상관없이_파일을_id_순으로_옮긴다() throws Exception {
    long target = folder(null, "T");
    long f1 = upload(null, "a.txt");
    long f2 = upload(null, "b.txt");
    assertThat(f1).isLessThan(f2);
    holdThenRunAndProbe(
        () -> lockFile(f1),
        () -> lockFile(f2),
        () -> bulkService.bulkMove(ownerId, spaceId, List.of(f2, f1), List.of(), target));
    assertThat(
            baseDsl.fetchCount(
                DRIVE_FILE, DRIVE_FILE.ID.in(f1, f2).and(DRIVE_FILE.FOLDER_ID.eq(target))))
        .isEqualTo(2);
  }

  @Test
  void 빈_목록이면_아무것도_잠그지_않는다() throws Exception {
    long b = folder(null, "B");
    long f1 = upload(b, "z.txt");
    long f2 = upload(b, "b.txt");
    assertThat(files.lockLiveRowsByIdsOrFolders(List.of(), List.of())).isEmpty();
    assertThat(files.lockLiveRowsByIdsOrFolders(null, null)).isEmpty();
    // 휴지통 파일은 결과에서 빠지고, 나머지는 id 오름차순.
    baseDsl
        .update(DRIVE_FILE)
        .set(DRIVE_FILE.TRASHED_AT, OffsetDateTime.now())
        .where(DRIVE_FILE.ID.eq(f1))
        .execute();
    assertThat(files.lockLiveRowsByIdsOrFolders(List.of(f2, f1), List.of())).containsExactly(f2);
    assertThat(files.lockLiveRowsByIdsOrFolders(List.of(), List.of(b))).containsExactly(f2);
    // 고른 파일과 폴더 아래 파일이 겹쳐도 한 번씩, id 오름차순.
    long f3 = upload(null, "root.txt");
    assertThat(files.lockLiveRowsByIdsOrFolders(List.of(f3, f2), List.of(b)))
        .containsExactly(f2, f3);
  }
}
