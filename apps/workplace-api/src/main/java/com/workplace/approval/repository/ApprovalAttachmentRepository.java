package com.workplace.approval.repository;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT_ATTACHMENT;
import static com.workplace.jooq.Tables.FILE;

import com.workplace.global.share.AttachmentFilePort.Attachment;
import java.util.Collection;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 결재 문서 첨부 정션(approval_document_attachment) 접근(WP-3193). 파일 수명(만료)은 여기서 다루지 않는다 — 서비스가 파일 포트로 건다.
 * RLS 가 테넌트를 거른다.
 */
@Repository
@RequiredArgsConstructor
public class ApprovalAttachmentRepository {

  private final DSLContext dsl;

  /** 문서의 첨부 file id(보여 주는 순서). */
  @Transactional(readOnly = true)
  public List<Long> fileIds(long documentId) {
    return dsl.select(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID)
        .from(APPROVAL_DOCUMENT_ATTACHMENT)
        .where(APPROVAL_DOCUMENT_ATTACHMENT.DOCUMENT_ID.eq(documentId))
        .orderBy(APPROVAL_DOCUMENT_ATTACHMENT.POSITION)
        .fetch(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID);
  }

  /** 문서의 첨부(보여 주는 순서) — 이름·형식·크기와 함께. */
  @Transactional(readOnly = true)
  public List<Attachment> attachments(long documentId) {
    return dsl.select(FILE.ID, FILE.ORIGINAL_NAME, FILE.MIME_TYPE, FILE.SIZE_BYTES)
        .from(APPROVAL_DOCUMENT_ATTACHMENT)
        .join(FILE)
        .on(FILE.ID.eq(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID))
        .where(APPROVAL_DOCUMENT_ATTACHMENT.DOCUMENT_ID.eq(documentId))
        .orderBy(APPROVAL_DOCUMENT_ATTACHMENT.POSITION)
        .fetch(r -> new Attachment(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 그 문서에 붙은 파일인가. */
  @Transactional(readOnly = true)
  public boolean exists(long documentId, long fileId) {
    return dsl.fetchExists(
        APPROVAL_DOCUMENT_ATTACHMENT,
        APPROVAL_DOCUMENT_ATTACHMENT
            .DOCUMENT_ID
            .eq(documentId)
            .and(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID.eq(fileId)));
  }

  /** 첨부를 이 순서로 붙인다 — 이미 붙어 있던 것은 순서만 바꿔 붙인 사람·시각을 지킨다. */
  @Transactional
  public void save(long documentId, List<Long> fileIds, long attachedBy) {
    for (int position = 0; position < fileIds.size(); position++) {
      dsl.insertInto(APPROVAL_DOCUMENT_ATTACHMENT)
          .set(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID, fileIds.get(position))
          .set(APPROVAL_DOCUMENT_ATTACHMENT.DOCUMENT_ID, documentId)
          .set(APPROVAL_DOCUMENT_ATTACHMENT.POSITION, position)
          .set(APPROVAL_DOCUMENT_ATTACHMENT.ATTACHED_BY, attachedBy)
          .onConflict(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID)
          .doUpdate()
          .set(APPROVAL_DOCUMENT_ATTACHMENT.POSITION, position)
          .execute();
    }
  }

  /** 첨부 정션 행을 지운다. */
  @Transactional
  public void remove(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) {
      return;
    }
    dsl.deleteFrom(APPROVAL_DOCUMENT_ATTACHMENT)
        .where(APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID.in(fileIds))
        .execute();
  }
}
