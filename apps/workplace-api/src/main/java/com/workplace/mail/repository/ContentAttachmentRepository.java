package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;

import com.workplace.mail.dto.ParsedAttachment;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Record2;
import org.jooq.SelectConditionStep;
import org.springframework.stereotype.Repository;

/** content_attachment(per-content 공유 첨부 manifest) 리포지토리. */
@Repository
@RequiredArgsConstructor
public class ContentAttachmentRepository {

  private final DSLContext dsl;

  /**
   * (content_id, ordinal) 기준 find-or-create. 같은 메일을 받은 다른 envelope 의 sync 가 같은 위치 첨부에 대해 같은
   * manifest 행을 공유하도록 보장한다. ON CONFLICT DO NOTHING 후 id 를 다시 조회한다(동시 sync 경쟁 흡수).
   *
   * @return content_attachment id
   */
  public long findOrCreate(
      long contentId,
      int ordinal,
      String filename,
      String contentType,
      Long sizeBytes,
      String mimeContentId) {
    return findOrCreate(contentId, ordinal, filename, contentType, sizeBytes, mimeContentId, null);
  }

  /** content_hash 를 새 행에 바로 넣는 형태(WP-574 보낸 메일 첨부). 기존 행이면 해시는 건드리지 않는다. */
  public long findOrCreate(
      long contentId,
      int ordinal,
      String filename,
      String contentType,
      Long sizeBytes,
      String mimeContentId,
      String contentHash) {
    dsl.insertInto(CONTENT_ATTACHMENT)
        .set(CONTENT_ATTACHMENT.CONTENT_ID, contentId)
        .set(CONTENT_ATTACHMENT.ORDINAL, ordinal)
        .set(CONTENT_ATTACHMENT.FILENAME, filename)
        .set(CONTENT_ATTACHMENT.CONTENT_TYPE, contentType)
        .set(CONTENT_ATTACHMENT.SIZE_BYTES, sizeBytes)
        .set(CONTENT_ATTACHMENT.MIME_CONTENT_ID, mimeContentId)
        .set(CONTENT_ATTACHMENT.CONTENT_HASH, contentHash)
        .onConflict(CONTENT_ATTACHMENT.CONTENT_ID, CONTENT_ATTACHMENT.ORDINAL)
        .doNothing()
        .execute();
    var row =
        dsl.select(
                CONTENT_ATTACHMENT.ID,
                CONTENT_ATTACHMENT.FILENAME,
                CONTENT_ATTACHMENT.CONTENT_TYPE,
                CONTENT_ATTACHMENT.SIZE_BYTES)
            .from(CONTENT_ATTACHMENT)
            .where(CONTENT_ATTACHMENT.CONTENT_ID.eq(contentId))
            .and(CONTENT_ATTACHMENT.ORDINAL.eq(ordinal))
            .fetchSingle();
    // WP-130: 기존 manifest 행이 다른 첨부면 채택하지 않는다(fail-closed) — 채택하면 그 행의 content_hash(첨부 캐시 키)로 다른 사람
    // 첨부
    // 바이트를 받게 된다. 공유 게이트가 사전 검증하므로 정상 흐름에선 발생하지 않고, 검증 없는 새 쓰기 경로를 막는 최종 방어선이다.
    if (!sameMeta(row.value2(), row.value3(), row.value4(), filename, contentType, sizeBytes)) {
      throw new ManifestMismatchException(contentId, ordinal);
    }
    return row.value1();
  }

  /** 공유 manifest 행과 파싱한 첨부의 메타(파일명·타입·크기) 일치 여부. */
  private static boolean sameMeta(
      String filename, String contentType, Long sizeBytes, String f2, String t2, Long s2) {
    return Objects.equals(filename, f2)
        && Objects.equals(contentType, t2)
        && Objects.equals(sizeBytes, s2);
  }

  /**
   * 공유 manifest 의 같은 ordinal 에 다른 첨부가 이미 있음(WP-130). 본문 로더는 예외를 삼키므로 부분 적재가 커밋될 수 있으나, envelope 가
   * 미적재로 남아 재시도되고 재시도는 게이트 사전 검증으로 분리된 뒤 교체 삽입된다. 예외를 전파하는 경로(인라인 첨부 백필)는 롤백된다.
   */
  public static class ManifestMismatchException extends IllegalStateException {
    public ManifestMismatchException(long contentId, int ordinal) {
      super("공유 첨부 manifest 불일치 (contentId=" + contentId + ", ordinal=" + ordinal + ")");
    }
  }

  /**
   * 이 envelope 가 파싱한 첨부 목록이 공유 manifest 와 겹치는 ordinal 에서 모두 일치하는지(WP-130). 파일명·타입·크기 중 하나라도 다르면 다른
   * 메일로 보고 content 를 분리해야 한다 — 그대로 공유하면 manifest 의 content_hash(첨부 캐시 키)로 다른 사람 첨부 바이트를 받게 된다.
   * manifest 에 없는 ordinal 은 비교하지 않는다(각 envelope 는 자기 email_attachment 가 가리키는 행만 본다).
   */
  public boolean matchesManifest(long contentId, List<ParsedAttachment> attachments) {
    if (attachments.isEmpty()) {
      return true; // 비교할 ordinal 없음 — 조회 생략(대부분의 메일)
    }
    var rows =
        dsl.select(
                CONTENT_ATTACHMENT.ORDINAL,
                CONTENT_ATTACHMENT.FILENAME,
                CONTENT_ATTACHMENT.CONTENT_TYPE,
                CONTENT_ATTACHMENT.SIZE_BYTES)
            .from(CONTENT_ATTACHMENT)
            .where(CONTENT_ATTACHMENT.CONTENT_ID.eq(contentId))
            .and(CONTENT_ATTACHMENT.ORDINAL.lt(attachments.size()))
            .fetch();
    for (var r : rows) {
      ParsedAttachment a = attachments.get(r.value1());
      if (!sameMeta(
          r.value2(), r.value3(), r.value4(), a.filename(), a.contentType(), a.sizeBytes())) {
        return false;
      }
    }
    return true;
  }

  /**
   * 기록된 content_hash 를 읽는다(없으면 null). {@link #setContentHashIfNull} 이 NO-OP 일 때 실제로 기록된 값(먼저 채운 동시
   * 요청의 것)을 알아내 자기가 계산한 해시와 맞춰 보는 데 쓴다(WP-2221).
   */
  public String findContentHash(long contentAttachmentId) {
    return dsl.select(CONTENT_ATTACHMENT.CONTENT_HASH)
        .from(CONTENT_ATTACHMENT)
        .where(CONTENT_ATTACHMENT.ID.eq(contentAttachmentId))
        .fetchOne(CONTENT_ATTACHMENT.CONTENT_HASH);
  }

  /** content_hash 가 NULL 일 때만 기록(첫 다운로드 시 1회 — 불변 식별자). 기록한 행 수(0 또는 1)를 돌려준다. */
  public int setContentHashIfNull(long contentAttachmentId, String hash) {
    return dsl.update(CONTENT_ATTACHMENT)
        .set(CONTENT_ATTACHMENT.CONTENT_HASH, hash)
        .where(CONTENT_ATTACHMENT.ID.eq(contentAttachmentId))
        .and(CONTENT_ATTACHMENT.CONTENT_HASH.isNull())
        .execute();
  }

  /**
   * content_hash 가 NULL 일 때만 기록한 뒤, 기록된 값을 같은 트랜잭션에서 읽어 돌려준다(WP-2222). 동시 첫 열람에서 진 쪽은 반환값이 자기 해시와
   * 달라 자기가 만든 캐시 blob 등록을 되돌릴 수 있다. 기록에 성공하면 다시 읽지 않는다 — 다시 읽기는 이미 기록돼 있던(드문) 경우에만 한다.
   */
  public String recordContentHashIfNull(long contentAttachmentId, String hash) {
    if (setContentHashIfNull(contentAttachmentId, hash) == 1) {
      return hash;
    }
    return findContentHash(contentAttachmentId);
  }

  /**
   * mime_content_id 가 비어 있을 때만 기록(WP-68). 공유 manifest 행은 find-or-create 로 재사용되므로, 규칙 도입 전 적재된 행이나
   * 지연 백필로 알아낸 Content-ID 를 기존 실제 값 덮어쓰기 없이 채운다.
   *
   * <p>빈 문자열은 지연 백필의 "확인했지만 없음" 표시다. 실제 값은 NULL 뿐 아니라 이 표시도 덮어쓴다(다른 경로가 나중에 진짜 Content-ID 를 알게 된
   * 경우). 표시값 자체는 NULL 에만 기록한다.
   */
  public void setMimeContentIdIfNull(long contentAttachmentId, String mimeContentId) {
    Condition empty =
        mimeContentId.isEmpty()
            ? CONTENT_ATTACHMENT.MIME_CONTENT_ID.isNull()
            : CONTENT_ATTACHMENT
                .MIME_CONTENT_ID
                .isNull()
                .or(CONTENT_ATTACHMENT.MIME_CONTENT_ID.eq(""));
    dsl.update(CONTENT_ATTACHMENT)
        .set(CONTENT_ATTACHMENT.MIME_CONTENT_ID, mimeContentId)
        .where(CONTENT_ATTACHMENT.ID.eq(contentAttachmentId))
        .and(empty)
        .execute();
  }

  /**
   * 메일 첨부 텍스트 추출 잠금 전용 classId(WP-358) — 2-인자 pg_advisory_xact_lock(classId, contentAttachmentId).
   * 1-인자 잠금과 네임스페이스가 분리된다(IssueAttachmentRepository 와 같은 패턴, 이슈 번호를 classId 로 사용).
   */
  private static final int EXTRACT_LOCK_CLASS = 358;

  /** 추출 사본 생성 판단에 필요한 manifest 값 — 현재 링크된 추출 file id(없으면 null)와 원본 크기(모르면 null). */
  public record ExtractTarget(Long extractFileId, Long sizeBytes) {}

  /** manifest 의 추출 사본 링크·크기 조회(WP-358). 행이 없으면 empty. */
  public Optional<ExtractTarget> findExtractTarget(long contentAttachmentId) {
    return selectExtractTarget(contentAttachmentId).fetchOptional(this::toExtractTarget);
  }

  /**
   * {@link #findExtractTarget} 과 같되 행을 키 공유 잠금(FOR KEY SHARE)으로 읽는다 — 호출 트랜잭션이 끝날 때까지 그 행의
   * 삭제(purge·content GC)가 기다린다. 사본을 저장·링크하기 직전에 manifest 가 살아 있음을 붙잡아 두려고 쓴다(WP-2213 리뷰 후속). 행이 없으면
   * empty.
   */
  public Optional<ExtractTarget> findExtractTargetForKeyShare(long contentAttachmentId) {
    return selectExtractTarget(contentAttachmentId)
        .forKeyShare()
        .fetchOptional(this::toExtractTarget);
  }

  /**
   * 추출 대상 조회 쿼리 — {@link #findExtractTarget}·{@link #findExtractTargetForKeyShare} 가 함께 쓴다(잠금 여부만
   * 다르다).
   */
  private SelectConditionStep<Record2<Long, Long>> selectExtractTarget(long contentAttachmentId) {
    return dsl.select(CONTENT_ATTACHMENT.EXTRACT_FILE_ID, CONTENT_ATTACHMENT.SIZE_BYTES)
        .from(CONTENT_ATTACHMENT)
        .where(CONTENT_ATTACHMENT.ID.eq(contentAttachmentId));
  }

  /** 조회 행을 {@link ExtractTarget} 으로 바꾼다. */
  private ExtractTarget toExtractTarget(Record2<Long, Long> r) {
    return new ExtractTarget(r.value1(), r.value2());
  }

  /**
   * 같은 첨부의 추출 사본 생성을 직렬화한다(트랜잭션 종료 시 자동 해제, WP-358). 동시에 첫 /text 요청이 두 번 와도 사본 저장·추출 요청이 한 번만 일어나게
   * "잠금 → 링크 재확인 → 생성" 순서로 쓴다. provider 원본 받기는 잠금 밖(트랜잭션 밖)이라 동시 첫 요청은 둘 다 받을 수 있다(WP-2213).
   */
  public void lockForExtract(long contentAttachmentId) {
    dsl.execute(
        "SELECT pg_advisory_xact_lock(?, ?)", EXTRACT_LOCK_CLASS, (int) contentAttachmentId);
  }

  /** manifest 에 추출 사본 file id 를 기록한다(WP-358). 사본 file 이 지워지면 FK ON DELETE SET NULL 로 링크가 풀린다. */
  public void linkExtractFile(long contentAttachmentId, long fileId) {
    dsl.update(CONTENT_ATTACHMENT)
        .set(CONTENT_ATTACHMENT.EXTRACT_FILE_ID, fileId)
        .where(CONTENT_ATTACHMENT.ID.eq(contentAttachmentId))
        .execute();
  }
}
