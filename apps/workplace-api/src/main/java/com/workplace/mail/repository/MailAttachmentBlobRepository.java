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
   * <p>충돌 때 갱신하는 이유(WP-2209): 호출자는 곧 이 해시를 새로 참조한다. 아무것도 안 하면 행을 잠그지 않아, 이 blob 을 참조 0 으로 고른 GC 삭제
   * 문장이 다시 판정하지 않고(NOT EXISTS 는 문장 스냅숏이라 새 참조가 안 보인다) 지운다. 갱신하면 {@link #touch} 처럼 행을 잠가 삭제 문장이 커밋을
   * 기다렸다가 바뀐 행으로 다시 판정하고, 최근 접근 유예에 걸려 남는다.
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
   * <p>최근 {@value #PURGE_RECENT_ACCESS_GRACE_SECONDS}초 안에 접근(last_accessed_at)된 blob 은 고아여도 지우지
   * 않는다. 동시에 touch 하고 같은 해시 content_attachment 를 넣는 트랜잭션이 있으면 DELETE 는 행 잠금을 기다렸다 갱신된 행을 다시 평가하는데,
   * 이때 참조 존재 서브쿼리는 옛 스냅샷이라 못 보지만 갱신된 last_accessed_at 은 보이므로 이 조건이 경합을 막는다. 시계는 DB(now())를 쓴다.
   *
   * @param candidateHashes purge 대상 계정이 참조하던 content_hash 후보 집합
   * @return 삭제된 blob 의 file_ref 목록(디스크 삭제 대상)
   */
  public List<String> deleteOrphanBlobsByHash(Collection<String> candidateHashes) {
    if (candidateHashes == null || candidateHashes.isEmpty()) return List.of();
    return dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(candidateHashes))
        .and(
            MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT.lt(
                DSL.field(
                    "now() - (? * interval '1 second')",
                    OffsetDateTime.class,
                    PURGE_RECENT_ACCESS_GRACE_SECONDS)))
        .andNotExists(
            dsl.selectOne()
                .from(CONTENT_ATTACHMENT)
                .where(CONTENT_ATTACHMENT.CONTENT_HASH.eq(MAIL_ATTACHMENT_BLOB.CONTENT_HASH)))
        .returning(MAIL_ATTACHMENT_BLOB.FILE_REF)
        .fetch(MAIL_ATTACHMENT_BLOB.FILE_REF);
  }
}
