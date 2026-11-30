package com.workplace.mail.service;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_BLOB;

import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.api.MailBlobConditions;
import com.workplace.mail.repository.MailAttachmentPreviewRepository;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 첨부 캐시 blob 의 정기 GC(Garbage Collection) 스윕.
 *
 * <p>삭제 트리거:
 *
 * <ol>
 *   <li><b>TTL 만료</b>: {@code now - last_accessed_at > ttl-days} — 장기 미사용 blob 퇴거. 단 로컬 보낸
 *       메일(imap_uid· provider_message_id 모두 NULL)의 첨부가 참조하는 blob 은 제외한다(WP-574) — 원본 서버에서 다시 받을 좌표가
 *       없어 blob 이 유일한 사본이다. 그 메일이 지워지면 아래 refcount-0 으로 지운다.
 *   <li><b>refcount-0</b>: 해당 hash 를 참조하는 content_attachment 가 없고 마지막 접근에서 1시간이 지난 경우 — content GC
 *       후 남은 고아 blob(최근 접근 유예는 WP-2209 — 접근과 함께 새로 참조되는 경합 방지).
 * </ol>
 *
 * <p>삭제 순서: 한 트랜잭션에서 대상 행을 {@code SELECT ... FOR UPDATE SKIP LOCKED} 로 잠그고(남이 쥔 행은 건너뜀, WP-2211)
 * {@code DELETE ... RETURNING} 으로 조건을 다시 확인하며 DB 행 삭제 → 지운 행의 디스크 파일 삭제(커밋 후 best-effort). 파일 삭제
 * 실패는 경고 로그만(고아 파일은 orphan-file 백스톱이 재정리).
 *
 * <p>추가로 {@code baseDir/tenant-{id}/mail} 디렉터리를 walk 하여 DB 행 없이 남은 고아 파일을 정리하는 백스톱 스윕을 수행한다(mtime
 * 1시간 이상 경과한 파일만 — in-flight store 와의 레이스 방지). baseDir 는 통합 스토리지 루트라 반드시 mail 세그먼트로 한정해야 한다 — 다른 모듈
 * 파일까지 지운다.
 *
 * <p>{@link MailContentGcSweeper} 와 동일한 {@code @Scheduled fixedDelay/initialDelay}, sweepAllTenants
 * TenantContext 루프, TransactionTemplate-per-tenant 패턴.
 */
@Slf4j
@Component
public class MailAttachmentBlobGcSweeper {

  /** 1시간 이상 경과한 고아 파일만 백스톱 삭제(in-flight store 레이스 방지). */
  private static final long ORPHAN_FILE_MIN_AGE_SECONDS = 3600L;

  /**
   * 참조 0 blob 도 마지막 접근에서 이만큼 지나야 지운다(WP-2209). 보낸 메일 기록·첫 다운로드는 blob 을 touch·등록한 뒤 같은 트랜잭션에서 그 해시를
   * 새로 참조한다. GC 가 잠그기 전에 그 트랜잭션이 커밋했다면 바뀐 마지막 접근이 이 유예에 걸려 판정에서 빠진다 — 선택 전 커밋된 접근이 참조 커밋과 어긋나게 보이는
   * 틈(예: 잠금 시점 재확인은 행을 새로 보되 NOT EXISTS 는 앞선 스냅숏으로 보는 경우)을 막는다. 잠긴 행은 GC 가 건너뛴다(WP-2211). 트랜잭션 하나보다
   * 넉넉히 길게 둔다.
   */
  private static final long UNREFERENCED_GRACE_SECONDS = 3600L;

  /** 미리보기·고아 파일 정리가 묶음으로 읽는 blob 행(id·file_ref) — WP-2205 의 fetchKnownRefs 가 쓴다. */
  record BlobRow(long id, String fileRef) {}

  private final TenantScopedRunner tenantRunner;
  private final DSLContext dsl;
  private final TransactionTemplate txTemplate;
  private final MailAttachmentBlobStore blobStore;
  private final MailAttachmentPreviewRepository previewRepo;
  private final long ttlDays;

  public MailAttachmentBlobGcSweeper(
      TenantScopedRunner tenantRunner,
      DSLContext dsl,
      PlatformTransactionManager txManager,
      MailAttachmentBlobStore blobStore,
      MailAttachmentPreviewRepository previewRepo,
      @Value("${workplace.storage.mail.ttl-days:7}") long ttlDays) {
    this.tenantRunner = tenantRunner;
    this.dsl = dsl;
    // @Primary TenantAwareTransactionManager 사용 — 트랜잭션 진입 시 GUC 주입
    this.txTemplate = new TransactionTemplate(txManager);
    this.blobStore = blobStore;
    this.previewRepo = previewRepo;
    this.ttlDays = ttlDays;
  }

  /** 스케줄 진입점 — 이전 사이클 완료 후 1시간 뒤 재실행. 기동 후 2분 뒤 첫 실행으로 초기화를 기다린다. */
  @Scheduled(fixedDelay = 3_600_000, initialDelay = 120_000)
  @SchedulerLock(name = "MailAttachmentBlobGcSweeper.scheduled")
  public void scheduled() {
    sweepAllTenants();
  }

  /**
   * 모든 활성 테넌트를 순회하며 TTL 만료·refcount-0 blob 을 퇴거한다.
   *
   * <p>테스트에서 직접 호출하는 진입점. 각 테넌트마다 {@link TenantScopedRunner} 가 {@link TenantContext} 와 문장 제한 범위를 세워
   * 트랜잭션 시작 시 {@code TenantAwareTransactionManager} 가 GUC 를 주입하도록 한다.
   */
  public void sweepAllTenants() {
    log.debug("첨부 blob GC 스윕 시작");

    // 테넌트 컨텍스트·문장 제한 범위·실패 격리는 러너가 맡는다(WP-2205). 테넌트마다 트랜잭션은 sweepTenant 가 연다.
    tenantRunner.forEachActiveTenantWithoutTx(tenantId -> sweepTenant());

    log.debug("첨부 blob GC 스윕 완료");
  }

  /**
   * 현재 테넌트(TenantContext 기준)의 TTL 만료·refcount-0 blob 을 퇴거한다.
   *
   * <p>순서:
   *
   * <ol>
   *   <li>TTL 초과 OR refcount-0 인 행을 묶음 크기만큼 잠그고(남이 잠근 행은 건너뜀, WP-2211) 지운 뒤 지운 file_ref 를 돌려받는다 (한
   *       트랜잭션 — 조건을 지우는 문장에서 다시 확인).
   *   <li>디스크 파일 삭제 (커밋 후 best-effort, 지운 행의 파일만). 1~2 를 지운 수가 0 이 될 때까지 되풀이한다(WP-2205·2209).
   *   <li>orphan-file 백스톱 스윕.
   *   <li>참조가 0 인 미리보기(WP-432) 행 삭제와 파일 삭제(묶음마다 같은 트랜잭션 — 행 잠금을 쥔 채).
   * </ol>
   */
  public void sweepTenant() {
    sweepTenant(tenantRunner.retentionBatchSize());
  }

  /**
   * {@link #sweepTenant()} 의 묶음 크기 지정판(테스트용). 1·2 단계를 묶음 크기만큼씩, 지운 수가 0 이 될 때까지 되풀이한다 — 대상이 밀려도 한
   * 문장이 스케줄러 문장 제한(30초)에 걸리지 않게(WP-2205). 묶음마다 짧은 트랜잭션·커밋 뒤 파일 삭제 규칙은 그대로다.
   *
   * <p>삭제 문장이 조건을 다시 봐서 고른 행 일부를 건너뛰거나 남이 잠근 행을 고르지 않으면(WP-2211) 묶음이 덜 차므로, 묶음 크기 미만에서 멈추는 {@link
   * TenantScopedRunner#drain} 대신 {@link TenantScopedRunner#drainUntilEmpty} 를 쓴다 — 멈추면 남은 대상이 다음
   * 회차(1시간 뒤)로 밀린다(WP-2209).
   */
  void sweepTenant(int batchSize) {
    Long tenantId = TenantContext.get();
    // 기준 시각은 DB 시계로 잡는다(묶음 트랜잭션의 now()) — touch·등록이 마지막 접근을 DB 시계로 쓰므로, 앱 서버 시계가 앞서면 유예가 줄어
    // 방금 접근된 행이 다시 대상이 된다(WP-2209 리뷰).
    Field<OffsetDateTime> ttlCutoff =
        DSL.field("now() - (? * interval '1 day')", OffsetDateTime.class, ttlDays);
    Field<OffsetDateTime> unreferencedCutoff =
        DSL.field(
            "now() - (? * interval '1 second')", OffsetDateTime.class, UNREFERENCED_GRACE_SECONDS);

    // 묶음 크기 검증(1 미만 거부)·반복은 러너 도우미가 한다.
    int total =
        TenantScopedRunner.drainUntilEmpty(
            batchSize, size -> evictBatch(ttlCutoff, unreferencedCutoff, size));

    if (total > 0) {
      log.info("테넌트 {} 첨부 blob {} 건 evict(TTL/refcount-0)", tenantId, total);
    }

    // 4) orphan-file 백스톱: 디스크 파일 중 DB 행 없는 것 정리.
    sweepOrphanFiles(tenantId, batchSize);

    // 5) 미리보기 refcount-0 정리.
    sweepUnreferencedPreviews(tenantId, batchSize);
  }

  /**
   * 한 묶음(최대 {@code limit} 건)의 TTL 만료·refcount-0 blob 을 퇴거한다 — 한 트랜잭션에서 대상 행을 잠근 뒤 지우고, 커밋 뒤 <b>지운
   * 행의</b> 디스크 파일만 지운다(best-effort).
   *
   * <p>두 문장으로 나눈다({@code FileCleanupService} 와 같은 꼴, WP-2211):
   *
   * <ol>
   *   <li>{@code SELECT id ... WHERE <대상 조건> LIMIT n FOR UPDATE SKIP LOCKED} — 대상을 잠근다. 다른 트랜잭션이 쥔
   *       행은 기다리지 않고 건너뛰어 다음 회차로 미룬다.
   *   <li>{@code DELETE ... WHERE id IN (ids) AND <대상 조건> RETURNING file_ref} — 잠근 행만 지운다.
   * </ol>
   *
   * <p>왜 기다리지 않는가: 보낸 메일 기록({@code MailSentAttachmentRecorder.record})은 한 트랜잭션에서 첨부 blob 여럿을 차례로
   * 잠근다(touch·등록). 예전 한 문장 DELETE 는 대상 행을 읽는 순서대로 잠그며 남의 잠금을 기다려, 기록과 반대 순서로 잡으면 교착(40P01)이 나 발송
   * 기록이 실패했다. GC 는 남이 쥔 행을 건너뛰어 아무것도 기다리지 않으므로 교착 고리에 들 수 없다.
   *
   * <p>바깥 DELETE 에 같은 조건을 또 두는 이유: 잠근 뒤 시작하는 새 문장이라 새 스냅숏을 쓴다. 그래서 바깥 재확인의 NOT EXISTS 도 그 전에 커밋된
   * 참조를 본다 — 잠금 문장의 재확인은 행을 새로 보지만 NOT EXISTS 는 앞선 스냅숏으로 볼 수 있어 그것만으로는 모자란다.
   *
   * <p>GC 가 먼저 잠근 행을 touch·등록하려는 쪽은 GC 커밋을 기다렸다가 0 행을 보고({@code touch} 가 false) 파일을 다시 저장·등록한다 — 쓰는
   * 쪽은 행을 하나씩만 기다리고 GC 는 아무것도 기다리지 않으므로 교착이 없다. 최근 접근 유예({@code last_accessed_at <
   * unreferencedCutoff})는 그대로 둔다 — 선택과 삭제 사이가 아니라, 선택 전에 커밋된 접근(곧 그 해시를 참조할 쪽)을 보호한다. 새 참조를 만드는 경로는
   * 모두 그 전에 blob 행을 갱신한다(캐시 적중·보낸 메일 재사용은 {@code touch}, 같은 바이트의 새 저장은 {@code insertIfAbsent} — 충돌
   * 시 마지막 접근 갱신). blob 행을 건드리지 않고 참조만 만드는 경로를 새로 더하면 이 보장이 깨지므로, 그런 경로는 먼저 touch·등록을 거쳐야 한다.
   *
   * @return 이 묶음에서 지운 행 수 — 0 이면 남은 대상이 없다(잠겨 건너뛴 행만 남았어도 0 — 다음 회차에 다시 본다)
   */
  private int evictBatch(
      Field<OffsetDateTime> ttlCutoff, Field<OffsetDateTime> unreferencedCutoff, int limit) {
    // 묶음 크기로 잘라 문장마다 문장 제한 안에 끝나게 한다(WP-2205).
    List<String> deletedRefs =
        txTemplate.execute(
            status -> {
              // 1) 대상 잠금 — 남이 쥔 행은 건너뛰어 기다리지 않는다(교착 방지, WP-2211).
              List<Long> ids =
                  dsl.select(MAIL_ATTACHMENT_BLOB.ID)
                      .from(MAIL_ATTACHMENT_BLOB)
                      .where(doomed(ttlCutoff, unreferencedCutoff))
                      .limit(limit)
                      .forUpdate()
                      .skipLocked()
                      .fetch(MAIL_ATTACHMENT_BLOB.ID);
              if (ids.isEmpty()) {
                return List.of();
              }
              // 2) 잠근 행만, 새 스냅숏으로 조건을 다시 보며 지운다 — 그 사이 커밋된 새 참조도 보인다.
              return dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
                  .where(MAIL_ATTACHMENT_BLOB.ID.in(ids))
                  .and(doomed(ttlCutoff, unreferencedCutoff))
                  .returning(MAIL_ATTACHMENT_BLOB.FILE_REF)
                  .fetch(MAIL_ATTACHMENT_BLOB.FILE_REF);
            });

    if (deletedRefs == null || deletedRefs.isEmpty()) {
      return 0;
    }

    // 커밋 뒤 지운 행의 디스크 파일만 삭제(best-effort).
    for (String fileRef : deletedRefs) {
      try {
        blobStore.delete(fileRef);
      } catch (Exception e) {
        log.warn("첨부 blob 파일 삭제 실패(best-effort) — fileRef={}", fileRef, e);
      }
    }
    return deletedRefs.size();
  }

  /**
   * 퇴거 대상 조건 — TTL 초과(로컬 보낸 메일 사본 제외, WP-574) OR (refcount-0 AND 최근 접근 유예 지남, WP-2209). 로컬 보낸 메일
   * 판별은 사용량 집계(drive 쿼터)와 같은 {@link MailBlobConditions#localSent()} 를 쓴다. 안쪽 선택과 바깥 삭제 조건이 같은 판정을
   * 쓰도록 한 곳에 둔다.
   */
  private Condition doomed(
      Field<OffsetDateTime> ttlCutoff, Field<OffsetDateTime> unreferencedCutoff) {
    return MAIL_ATTACHMENT_BLOB
        .LAST_ACCESSED_AT
        .lt(ttlCutoff)
        .and(MailBlobConditions.localSent().not())
        .or(
            MAIL_ATTACHMENT_BLOB
                .LAST_ACCESSED_AT
                .lt(unreferencedCutoff)
                .and(
                    DSL.notExists(
                        dsl.selectOne()
                            .from(CONTENT_ATTACHMENT)
                            .where(
                                CONTENT_ATTACHMENT.CONTENT_HASH.eq(
                                    MAIL_ATTACHMENT_BLOB.CONTENT_HASH)))));
  }

  /**
   * 어떤 content_attachment 도 해시를 참조하지 않는 미리보기 행을 지우고, <b>같은 트랜잭션 안에서</b> 파일도 지운다(WP-432).
   *
   * <p>커밋 뒤에 지우면, 그 사이 같은 해시를 새로 선점·변환한 작업의 결과 파일(결정적 경로라 같은 위치)을 지울 수 있다. DELETE 로 잡은 행 잠금을 쥔 채
   * 파일을 지우면 같은 키의 선점 업서트는 커밋까지 기다린다. 행을 먼저 지우므로 진행 중이던 변환 작업은 READY 기록(CAS)에 실패해 스스로 결과를 지운다. 유효
   * 리스의 CONVERTING 행은 저장소가 남긴다. 파일 삭제 실패는 건별로 삼킨다 — 행 삭제까지 롤백되지 않게.
   */
  private void sweepUnreferencedPreviews(Long tenantId, int batchSize) {
    AtomicInteger deleted = new AtomicInteger();
    // 묶음마다 새 트랜잭션 — 한 문장이 스케줄러 문장 제한(30초)에 걸리지 않게(WP-2205 리뷰 후속). 반복 판단은 고른 수로 한다.
    TenantScopedRunner.drain(
        batchSize,
        size -> {
          Integer picked =
              txTemplate.execute(
                  status -> {
                    var batch = previewRepo.deleteUnreferencedBatch(size);
                    batch.paths().forEach(blobStore::deleteQuietly);
                    deleted.addAndGet(batch.paths().size());
                    return batch.picked();
                  });
          return picked == null ? 0 : picked;
        });
    if (deleted.get() > 0) {
      log.info("테넌트 {} 참조 없는 미리보기 {} 건 정리", tenantId, deleted.get());
    }
  }

  /**
   * 디스크 {@code baseDir/tenant-{tenantId}/mail} 디렉터리를 walk 하여 DB 에 대응 blob 행이 없고 mtime 1시간 이상 경과한
   * 파일을 삭제한다.
   *
   * <p>walk 루트는 mail 세그먼트로 좁히되, {@code relRef} 계산 기준은 {@code baseDir()} 를 유지해야 한다 — {@code
   * file_ref} 가 {@code tenant-{id}/mail/...} 형태라 기준을 바꾸면 살아 있는 blob 이 전부 고아로 뒤집힌다.
   *
   * <p>in-flight store(파일 기록 완료·DB 미커밋) 와의 레이스를 방지하기 위해 mtime 이 {@code ORPHAN_FILE_MIN_AGE_SECONDS}
   * 이상 경과한 파일만 대상으로 한다.
   */
  void sweepOrphanFiles(Long tenantId) {
    sweepOrphanFiles(tenantId, tenantRunner.retentionBatchSize());
  }

  /**
   * {@link #sweepOrphanFiles(Long)} 의 묶음 크기 지정판 — DB file_ref 수집을 PK(id) 키셋 페이징으로 나눈다(WP-2205 리뷰
   * 후속). file_ref 에는 인덱스가 없어 테넌트 전체를 한 문장으로 읽으면 blob 이 많을 때 스케줄러 문장 제한(30초)에 걸린다.
   */
  void sweepOrphanFiles(Long tenantId, int batchSize) {
    if (tenantId == null) return;
    // baseDir 는 통합 스토리지 루트다. "tenant-{id}" 까지만 잡으면 Drive·메시징·위키 첨부까지 walk 대상이 되고,
    // 그것들은 mail_attachment_blob 에 없으므로 전부 고아로 판정돼 삭제된다(운영 파일 전량 소실 회귀).
    // store() 의 저장 레이아웃(tenant-{id}/mail/...)과 맞춰 메일 세그먼트 안만 훑는다.
    Path tenantDir = blobStore.baseDir().resolve("tenant-" + tenantId).resolve("mail");
    if (!Files.exists(tenantDir)) return;

    // 현재 테넌트의 DB file_ref 전체 수집 — id 키셋 페이징, 묶음마다 짧은 트랜잭션(GUC 필요).
    Set<String> knownRefs = fetchKnownRefs(batchSize);

    Instant cutoffMtime = Instant.now().minusSeconds(ORPHAN_FILE_MIN_AGE_SECONDS);
    int orphanCount = 0;

    try (var stream = Files.walk(tenantDir)) {
      List<Path> candidates = stream.filter(Files::isRegularFile).collect(Collectors.toList());

      for (Path file : candidates) {
        // 상대 경로를 baseDir 기준 file_ref 로 변환
        String relRef = blobStore.baseDir().relativize(file).toString();
        if (knownRefs.contains(relRef)) continue; // DB 에 존재 → 보존

        // mtime 유예: in-flight 파일 보호
        try {
          Instant mtime = Files.getLastModifiedTime(file).toInstant();
          if (mtime.isAfter(cutoffMtime)) continue; // 신규 파일 — 아직 DB 커밋 전일 수 있음
        } catch (IOException e) {
          log.warn("orphan-file mtime 조회 실패 — 건너뜀: {}", file, e);
          continue;
        }

        try {
          Files.deleteIfExists(file);
          orphanCount++;
          log.debug("orphan 첨부 blob 파일 삭제: {}", relRef);
        } catch (IOException e) {
          log.warn("orphan 첨부 blob 파일 삭제 실패 — 건너뜀: {}", file, e);
        }
      }
    } catch (UncheckedIOException | IOException e) {
      log.warn("테넌트 {} orphan-file 스윕 실패 — 건너뜀", tenantId, e);
    }

    if (orphanCount > 0) {
      log.info("테넌트 {} orphan 첨부 blob 파일 {} 건 삭제", tenantId, orphanCount);
    }
  }

  /**
   * 현재 테넌트의 blob file_ref 를 PK(id) 키셋 페이징으로 모두 모은다(WP-2205 리뷰 후속) — 묶음마다 짧은 트랜잭션이라 한 문장이 스케줄러 문장
   * 제한(30초)에 걸리지 않는다. file_ref 에는 인덱스가 없어 IN 조회 대신 PK 순서로 훑는다.
   */
  private Set<String> fetchKnownRefs(int batchSize) {
    Set<String> refs = new HashSet<>();
    long lastId = 0L;
    while (true) {
      final long after = lastId;
      List<BlobRow> page =
          txTemplate.execute(
              status ->
                  dsl.select(MAIL_ATTACHMENT_BLOB.ID, MAIL_ATTACHMENT_BLOB.FILE_REF)
                      .from(MAIL_ATTACHMENT_BLOB)
                      .where(MAIL_ATTACHMENT_BLOB.ID.gt(after))
                      .orderBy(MAIL_ATTACHMENT_BLOB.ID)
                      .limit(batchSize)
                      .fetch(r -> new BlobRow(r.value1(), r.value2())));
      if (page == null || page.isEmpty()) return refs;
      for (BlobRow b : page) refs.add(b.fileRef());
      if (page.size() < batchSize) return refs;
      lastId = page.get(page.size() - 1).id();
    }
  }
}
