package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_BLOB;

import com.workplace.mail.dto.AttachmentCacheUsage;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** mail_attachment_blob(per-tenant-hash dedup 된 암호화 바이너리) 리포지토리. */
@Repository
@RequiredArgsConstructor
public class MailAttachmentBlobRepository {

  private final DSLContext dsl;

  /**
   * 계정 purge 의 blob 정리가 건드리지 않는 "최근 접근" 유예(초). 방금 touch(캐시 hit·발송 재사용)된 blob 은 곧 새
   * content_attachment 가 붙을 수 있어, 참조 없음 판정과 삭제 사이 경합으로 파일만 지워지는 것을 막는다. 유예로 남은 고아 blob 은 정기 GC 가
   * 정리한다(WP-2212).
   */
  static final long PURGE_RECENT_ACCESS_GRACE_SECONDS = 3600L;

  /** blob 참조(id + 디스크 file_ref + 평문 크기 — WP-574 발송이 받기 전에 합계 상한을 본다). */
  public record BlobRef(long id, String fileRef, long sizeBytes) {}

  /** 테넌트 GUC 스코프에서 hash 로 blob 조회. evict 됐으면 empty. */
  public Optional<BlobRef> findByHash(String contentHash) {
    return dsl.select(
            MAIL_ATTACHMENT_BLOB.ID, MAIL_ATTACHMENT_BLOB.FILE_REF, MAIL_ATTACHMENT_BLOB.SIZE_BYTES)
        .from(MAIL_ATTACHMENT_BLOB)
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(contentHash))
        .fetchOptional(r -> new BlobRef(r.value1(), r.value2(), r.value3()));
  }

  /** 이 해시들 중 blob 행이 있는 것(WP-574 보낸 메일 첨부 — 없는 것만 트랜잭션 밖에서 파일을 쓴다). */
  public Set<String> existingHashes(Collection<String> contentHashes) {
    if (contentHashes.isEmpty()) {
      return Set.of();
    }
    return dsl.select(MAIL_ATTACHMENT_BLOB.CONTENT_HASH)
        .from(MAIL_ATTACHMENT_BLOB)
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(contentHashes))
        .fetchSet(MAIL_ATTACHMENT_BLOB.CONTENT_HASH);
  }

  /** 캐시 hit 시 슬라이딩 TTL 갱신. */
  public boolean touch(String contentHash) {
    // 갱신 행 수로 존재 여부를 함께 돌려준다(WP-574) — 존재 확인과 TTL 갱신을 한 문장으로 해 그 사이 GC 퇴거 경합을 줄인다.
    return dsl.update(MAIL_ATTACHMENT_BLOB)
            .set(MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT, DSL.currentOffsetDateTime())
            .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(contentHash))
            .execute()
        > 0;
  }

  /**
   * blob 등록. 같은 (tenant_id, content_hash) 가 이미 있으면 file_ref 는 그대로 두고 마지막 접근 시각만 갱신한다 — 동시 재fetch 가
   * 같은 hash 를 동시에 쓰는 경쟁을 흡수(본문 dedup 과 동일 패턴)하고, 패배한 호출자는 이후 findByHash 로 승자 file_ref 를 쓴다.
   *
   * <p>충돌 때 갱신하는 이유(WP-2209, WP-2211): GC 삭제는 잠긴 행을 기다리지 않고 SKIP LOCKED 로 건너뛴다. 갱신하면 {@link #touch}
   * 처럼 행을 잠그고 마지막 접근 시각을 올려, 이 커밋 뒤 다음 GC 선정에서도 최근 접근 유예에 걸려 행이 남는다. 반대로 GC 가 먼저 행을 잠갔으면 이쪽이 그 커밋까지
   * 기다렸다가 행이 사라진 뒤 새로 넣는다(충돌 없음).
   */
  public void insertIfAbsent(String contentHash, String fileRef, long sizeBytes) {
    dsl.insertInto(MAIL_ATTACHMENT_BLOB)
        .set(MAIL_ATTACHMENT_BLOB.CONTENT_HASH, contentHash)
        .set(MAIL_ATTACHMENT_BLOB.FILE_REF, fileRef)
        .set(MAIL_ATTACHMENT_BLOB.SIZE_BYTES, sizeBytes)
        .onConflict(MAIL_ATTACHMENT_BLOB.TENANT_ID, MAIL_ATTACHMENT_BLOB.CONTENT_HASH)
        .doUpdate()
        .set(MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT, DSL.currentOffsetDateTime())
        .execute();
  }

  /**
   * 파일이 사라진 blob 행을 지운다(WP-2210) — 행이 남으면 touch 가 TTL 을 계속 늘려 GC 도 지우지 않고, 열 때마다 원본을 다시 받는다. 그 사이
   * 다른 요청이 다른 file_ref 로 다시 등록했으면 건드리지 않도록 file_ref 까지 맞을 때만 지운다.
   */
  public void deleteIfFileRef(String contentHash, String fileRef) {
    dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(contentHash))
        .and(MAIL_ATTACHMENT_BLOB.FILE_REF.eq(fileRef))
        .execute();
  }

  /** 테넌트 물리 사용량(distinct blob size 합) + blob 수. dedup 절감률은 메터링 서비스가 논리합과 비교. */
  public AttachmentCacheUsage usage() {
    var rec =
        dsl.select(
                DSL.coalesce(DSL.sum(MAIL_ATTACHMENT_BLOB.SIZE_BYTES), DSL.inline(0)).as("phys"),
                DSL.count().as("cnt"))
            .from(MAIL_ATTACHMENT_BLOB)
            .fetchOne();
    long physical = rec.get("phys", Long.class);
    long count = rec.get("cnt", Integer.class).longValue();
    // logicalBytes 는 의도적으로 0L 로 두고, 호출자(MailAttachmentMeteringService.currentTenantUsage())에서
    // 계산·덮어씀
    return new AttachmentCacheUsage(physical, 0L, count);
  }

  /**
   * 후보 해시 중 content_attachment 가 더 이상 참조하지 않는 고아 blob 의 DB 행을 삭제하고, 삭제된 file_ref 목록을 반환한다.
   *
   * <p>blob 은 content_hash 로 메시지·계정 간 dedup 공유되므로, 계정 purge 로 일부 content_attachment 가 사라진 뒤 "아무
   * content_attachment 도 안 쓰는" 해시만 안전하게 정리한다. 디스크 파일 삭제는 호출측이 커밋 이후 수행한다.
   *
   * <p>두 문장으로 나눈다(WP-2216, {@code MailAttachmentBlobGcSweeper.evictBatch} 와 같은 꼴). 호출자 트랜잭션 안에서
   * 실행되므로 두 문장은 같은 트랜잭션이다.
   *
   * <ol>
   *   <li>{@code SELECT id ... WHERE <조건> FOR UPDATE SKIP LOCKED} — 지울 행을 잠근다. 다른 트랜잭션이 쥔 행은 기다리지
   *       않고 건너뛴다.
   *   <li>{@code DELETE ... WHERE id IN (ids) AND <조건> RETURNING file_ref} — 잠근 행만 지운다.
   * </ol>
   *
   * <p>왜 기다리지 않는가: 한 문장 DELETE 는 대상 행을 읽는 순서대로 잠그며 남의 잠금을 기다린다. 보낸 메일 기록처럼 blob 여럿을 차례로 잠그는 트랜잭션과
   * 반대 순서로 잡으면 서로 기다려 교착(40P01)이 난다. SKIP LOCKED 는 아무것도 기다리지 않으므로 교착 고리에 들 수 없다. 건너뛴 고아 blob 은 정기
   * GC 가 지운다.
   *
   * <p>바깥 DELETE 에 같은 조건을 또 두는 이유: 잠근 뒤 시작하는 새 문장이라 새 스냅숏을 쓰므로, 그 사이 커밋된 새 참조(NOT EXISTS)와 접근 갱신을
   * 다시 확인한다. 최근 {@value #PURGE_RECENT_ACCESS_GRACE_SECONDS}초 안에 접근(last_accessed_at)된 blob 은 고아여도
   * 지우지 않는다 (WP-2212) — 시계는 DB(now())를 쓴다.
   *
   * @param candidateHashes purge 대상 계정이 참조하던 content_hash 후보 집합
   * @return 삭제된 blob 의 file_ref 목록(디스크 삭제 대상)
   */
  public List<String> deleteOrphanBlobsByHash(Collection<String> candidateHashes) {
    if (candidateHashes == null || candidateHashes.isEmpty()) return List.of();
    List<Long> ids = lockPurgeableBlobIds(candidateHashes);
    return deleteLockedBlobsIfStillPurgeable(ids);
  }

  /**
   * 1단계 — purge 가 지울 수 있는 후보 blob 행을 잠그고 id 를 돌려준다. 남이 쥔 행은 기다리지 않고 건너뛴다(교착 불가). 두 문장 사이에 새 참조가
   * 커밋되는 경합을 테스트로 고정하려고 분리했다(호출자 트랜잭션 안에서만 쓴다). 후보 해시는 배열 바인드 하나로 보내 후보 수와 상관없이 바인드 한도에 닿지
   * 않는다(WP-2218).
   */
  public List<Long> lockPurgeableBlobIds(Collection<String> candidateHashes) {
    if (candidateHashes == null || candidateHashes.isEmpty()) return List.of();
    return dsl.select(MAIL_ATTACHMENT_BLOB.ID)
        .from(MAIL_ATTACHMENT_BLOB)
        .where(
            MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(DSL.any(candidateHashes.toArray(String[]::new))))
        .and(purgeable())
        .forUpdate()
        .skipLocked()
        .fetch(MAIL_ATTACHMENT_BLOB.ID);
  }

  /** 2단계 — 잠근 행만, 새 스냅숏으로 같은 조건을 다시 보며 지운다. 잠근 뒤 커밋된 새 참조·접근 갱신이 있으면 그 행은 지우지 않는다. */
  public List<String> deleteLockedBlobsIfStillPurgeable(List<Long> ids) {
    if (ids.isEmpty()) return List.of();
    // 2) 잠근 행만, 새 스냅숏으로 같은 조건을 다시 보며 지운다. 두 문장 모두 목록을 배열 바인드 하나로 보내 후보 수와 상관없이 바인드 한도에 닿지
    //    않는다(WP-2218). 잠근 id 가 이미 후보 행이고 content_hash 는 바뀌지 않아 해시 조건을 다시 걸지 않는다 — 잠근 집합만 지워야
    //    SKIP LOCKED 로 건너뛴 행을 건드리지 않는다.
    return dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
        .where(MAIL_ATTACHMENT_BLOB.ID.eq(DSL.any(ids.toArray(Long[]::new))))
        .and(purgeable())
        .returning(MAIL_ATTACHMENT_BLOB.FILE_REF)
        .fetch(MAIL_ATTACHMENT_BLOB.FILE_REF);
  }

  /**
   * purge 가 지울 수 있는 blob 조건 — 최근 접근 유예가 지났고, 참조하는 content_attachment 가 없다. 선택·삭제가 같은 판정을 쓴다(후보 해시
   * 한정은 선택 문장이 따로 건다).
   */
  private Condition purgeable() {
    return MAIL_ATTACHMENT_BLOB
        .LAST_ACCESSED_AT
        .lt(
            DSL.field(
                "now() - (? * interval '1 second')",
                OffsetDateTime.class,
                PURGE_RECENT_ACCESS_GRACE_SECONDS))
        .andNotExists(
            dsl.selectOne()
                .from(CONTENT_ATTACHMENT)
                .where(CONTENT_ATTACHMENT.CONTENT_HASH.eq(MAIL_ATTACHMENT_BLOB.CONTENT_HASH)));
  }
}
