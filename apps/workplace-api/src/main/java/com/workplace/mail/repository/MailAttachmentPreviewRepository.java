package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_PREVIEW;

import com.workplace.filepreview.repository.AbstractPreviewStateRepository;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * mail_attachment_preview 테이블 접근 — 메일 첨부({@code (tenant_id, content_hash)} 키)의 문서 미리보기 상태(WP-432).
 *
 * <p>선점·리스 CAS·결과 기록 SQL 은 {@link AbstractPreviewStateRepository} 가 드라이브와 공유한다. 이 클래스는 키 매핑과
 * refcount-0 정리만 둔다. RLS 대상 테이블이라 키 조건에는 해시만 쓰고 테넌트는 GUC 가 거른다 — 호출자는 테넌트 GUC 가 심긴 트랜잭션 안에서 불러야 한다.
 */
@Repository
public class MailAttachmentPreviewRepository
    extends AbstractPreviewStateRepository<MailPreviewKey> {

  public MailAttachmentPreviewRepository(DSLContext dsl) {
    super(dsl);
  }

  @Override
  protected Table<?> table() {
    return MAIL_ATTACHMENT_PREVIEW;
  }

  @Override
  protected Condition keyIs(MailPreviewKey key) {
    return MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH.eq(key.contentHash());
  }

  @Override
  protected List<Field<?>> conflictKeys() {
    return List.of(MAIL_ATTACHMENT_PREVIEW.TENANT_ID, MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH);
  }

  @Override
  protected Map<Field<?>, Object> keyValues(MailPreviewKey key, long tenantId) {
    return Map.of(
        MAIL_ATTACHMENT_PREVIEW.TENANT_ID,
        tenantId,
        MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH,
        key.contentHash());
  }

  /** READY 때 결정적 경로를 blob_path 에 함께 기록한다. */
  @Override
  protected Map<Field<?>, Object> readyExtras(MailPreviewKey key) {
    return Map.of(MAIL_ATTACHMENT_PREVIEW.BLOB_PATH, key.previewRef());
  }

  /**
   * 후보 해시 중 어떤 {@code content_attachment} 도 더는 참조하지 않는 미리보기 행을 지운다(계정 purge 의 refcount-0 정리).
   *
   * <p>후보 해시는 배열 바인드 하나({@code = ANY(?)})로 넘긴다 — 후보가 많아도 드라이버 바인드 한도(65535)·jOOQ 인라인에 기대지
   * 않는다(WP-2218).
   *
   * @return 지운 행의 blob_path(null 제외) — 호출자가 파일을 지운다
   */
  public List<String> deleteUnreferenced(Collection<String> candidateHashes) {
    if (candidateHashes == null || candidateHashes.isEmpty()) {
      return List.of();
    }
    return deleteWhere(
        MAIL_ATTACHMENT_PREVIEW
            .CONTENT_HASH
            .eq(DSL.any(candidateHashes.toArray(String[]::new)))
            .and(unreferenced()));
  }

  /**
   * 한 묶음의 미리보기 정리 결과 — 고른 수(다음 묶음 여부 판단용)와 실제로 지운 행의 blob_path(null 제외).
   *
   * @param picked 지울 대상으로 고른 행 수 — 바깥 DELETE 재확인에서 남은 행이 있어도 고른 수로 drain 이 판단한다
   * @param paths 실제로 지운 행의 blob_path
   */
  public record UnreferencedBatch(int picked, List<String> paths) {}

  /**
   * 참조가 0 인 미리보기 행을 최대 {@code batch} 건 지운다(시간별 GC 용, WP-2205 리뷰 후속 — 한 문장 DELETE 가 밀린 양 때문에 스케줄러 문장
   * 제한(30초)에 걸려 매 회차 취소되지 않게 묶음으로 나눈다). 유효 리스를 가진 CONVERTING 행은 진행 중인 변환이라 남긴다.
   *
   * <p>(1) 조건에 맞는 content_hash 를 LIMIT 으로 고르고 (2) 고른 해시 AND 같은 조건 재확인으로 DELETE … RETURNING
   * blob_path 한다. 고른 뒤 다시 참조되거나 리스가 잡힌 행은 재확인에서 남는다. 호출자의 묶음 트랜잭션 안에서 돈다.
   *
   * @param batch 한 번에 지울 최대 건수(1 이상)
   * @return 고른 수와 지운 경로 — 고른 수가 {@code batch} 미만이면 남은 대상이 없다
   */
  public UnreferencedBatch deleteUnreferencedBatch(int batch) {
    Condition activeLease =
        MAIL_ATTACHMENT_PREVIEW
            .STATUS
            .eq("CONVERTING")
            .and(MAIL_ATTACHMENT_PREVIEW.LEASED_UNTIL.gt(DSL.currentOffsetDateTime()));
    Condition target = unreferenced().andNot(activeLease);
    List<String> hashes =
        dsl.select(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH)
            .from(MAIL_ATTACHMENT_PREVIEW)
            .where(target)
            .limit(batch)
            .fetch(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH);
    if (hashes.isEmpty()) {
      return new UnreferencedBatch(0, List.of());
    }
    return new UnreferencedBatch(
        hashes.size(), deleteWhere(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH.in(hashes).and(target)));
  }

  /** 같은 테넌트·같은 해시를 참조하는 content_attachment 가 하나도 없다(RLS 를 우회하는 소유자 연결에서도 맞도록 테넌트까지 맞춘다). */
  private static Condition unreferenced() {
    return DSL.notExists(
        DSL.selectOne()
            .from(CONTENT_ATTACHMENT)
            .where(CONTENT_ATTACHMENT.TENANT_ID.eq(MAIL_ATTACHMENT_PREVIEW.TENANT_ID))
            .and(CONTENT_ATTACHMENT.CONTENT_HASH.eq(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH)));
  }

  private List<String> deleteWhere(Condition condition) {
    return dsl
        .deleteFrom(MAIL_ATTACHMENT_PREVIEW)
        .where(condition)
        .returningResult(MAIL_ATTACHMENT_PREVIEW.BLOB_PATH)
        .fetch(MAIL_ATTACHMENT_PREVIEW.BLOB_PATH)
        .stream()
        .filter(Objects::nonNull)
        .toList();
  }
}
