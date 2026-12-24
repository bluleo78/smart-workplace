package com.workplace.file.api;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT_ATTACHMENT;
import static com.workplace.jooq.Tables.BOARD_POST_ATTACHMENT;
import static com.workplace.jooq.Tables.BOARD_POST_IMAGE;
import static com.workplace.jooq.Tables.CHAT_MESSAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.HOME_MESSAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.ISSUE_ATTACHMENT;
import static com.workplace.jooq.Tables.ISSUE_BODY_IMAGE;
import static com.workplace.jooq.Tables.MAIL_DRAFT;
import static com.workplace.jooq.Tables.MAIL_DRAFT_ATTACHMENT;
import static com.workplace.jooq.Tables.MESSAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SEGMENT;

import java.util.Collection;
import java.util.Set;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 첨부 정션 바인딩 조회 빈({@link StagedFileClaimer}, WP-421) — 정션마다 "file_id 행이 있으면 묶인 것" 이라는 같은 규칙이라 한곳에
 * 둔다. 도메인 패키지는 import 하지 않고 생성된 jOOQ 표 열만 쓴다. <b>새 첨부 정션이 생기면 여기에 더해야 한다</b> — 빠지면 그 정션에 묶인 파일이 다른
 * 곳에 다시 묶인다.
 *
 * <p>이슈·메시지·이슈 채팅·홈은 묶을 때 영구로 만들어 대개 "임시" 조건이 먼저 거르지만, 묶인 채 만료가 다시 서는 경로(홈 세션 삭제 등)가 있어 정션을 직접 본다.
 * 노트는 묶고도 임시로 두고 강등(demoted_at) 행도 그 페이지의 파일이라, 행 존재만 보는 {@link JunctionBindingLookup} 이 강등과 무관하게
 * 묶인 것으로 본다(클레임 판정).
 *
 * <p>「보이는 첨부」(WP-1399, {@link AttachmentBindingLookup#visibleAttachment()}) — 드라이브 영구 삭제가 같은 file 에
 * 만료를 걸지 못하게 막는 정션들. 이슈·이슈 채팅·메시지·홈은 행이 있으면 곧 보이는 첨부다. 노트 첨부·이슈 본문 이미지(WP-1392, 드라이브로 가져갈 수 있다)는 강등
 * 안 된 행만 보이는 첨부다 — 강등된 행의 file 은 원래 도메인이 이미 회수(만료)로 넘겼으므로 막지 않는다. 다만 그 만료는 강등 유예가 끝나는 시각으로
 * 건다(WP-3460, {@link JunctionBindingLookup#demotable}) — 유예 시간은 각 도메인의 설정을 그대로 읽는다.
 */
@Configuration
public class AttachmentBindingConfig {

  @Bean
  AttachmentBindingLookup issueAttachmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, ISSUE_ATTACHMENT.FILE_ID);
  }

  @Bean
  AttachmentBindingLookup chatAttachmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, CHAT_MESSAGE_ATTACHMENT.FILE_ID);
  }

  @Bean
  AttachmentBindingLookup messageAttachmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, MESSAGE_ATTACHMENT.FILE_ID);
  }

  @Bean
  AttachmentBindingLookup homeAttachmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, HOME_MESSAGE_ATTACHMENT.FILE_ID);
  }

  /** 노트 첨부 — 강등(demoted_at) 안 된 행만 보이는 첨부(WP-1392). 클레임 판정은 강등과 무관하게 행 존재로 본다. */
  @Bean
  AttachmentBindingLookup wikiAttachmentBindingLookup(
      DSLContext dsl, @Value("${workplace.storage.wiki.demote-grace-hours:168}") int graceHours) {
    return JunctionBindingLookup.demotable(
        dsl,
        WIKI_PAGE_ATTACHMENT.FILE_ID,
        DSL.noCondition(),
        WIKI_PAGE_ATTACHMENT.DEMOTED_AT,
        graceHours);
  }

  /** 노트 녹음의 소리 조각(WP-3231) — 녹음이 쓰는 동안 드라이브 영구 삭제가 만료를 걸지 못한다. */
  @Bean
  AttachmentBindingLookup wikiRecordingSegmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, WIKI_RECORDING_SEGMENT.FILE_ID);
  }

  /** 노트 녹음의 올린 원본(WP-3231) — 변환 전까지 녹음에 묶인 파일이다. */
  @Bean
  AttachmentBindingLookup wikiRecordingSourceBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, WIKI_RECORDING.SOURCE_FILE_ID);
  }

  /**
   * 이슈 본문 이미지(WP-1392) — 이슈에 연결됐고(issue_id) 강등 안 된 행만 보이는 첨부. 저장 전 임시 업로드(issue_id NULL)는 아직 어디에도
   * 보이지 않는다. 범주가 IMAGE 라 ATTACHMENT 만 받는 클레임 판정에는 영향이 없다.
   */
  @Bean
  AttachmentBindingLookup issueBodyImageBindingLookup(
      DSLContext dsl,
      @Value("${workplace.storage.issue-image.demote-grace-hours:168}") int graceHours) {
    return JunctionBindingLookup.demotable(
        dsl,
        ISSUE_BODY_IMAGE.FILE_ID,
        ISSUE_BODY_IMAGE.ISSUE_ID.isNotNull(),
        ISSUE_BODY_IMAGE.DEMOTED_AT,
        graceHours);
  }

  /** 결재 문서 첨부(WP-3193). */
  @Bean
  AttachmentBindingLookup approvalDocumentAttachmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, APPROVAL_DOCUMENT_ATTACHMENT.FILE_ID);
  }

  /** 게시글 첨부(WP-3158). */
  @Bean
  AttachmentBindingLookup boardPostAttachmentBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(dsl, BOARD_POST_ATTACHMENT.FILE_ID);
  }

  /** 게시글 본문 그림(WP-3158) — 글에 묶인 행만 보이는 첨부. 범주가 IMAGE 라 클레임 판정에는 영향이 없다. */
  @Bean
  AttachmentBindingLookup boardPostImageBindingLookup(DSLContext dsl) {
    return JunctionBindingLookup.visible(
        dsl, BOARD_POST_IMAGE.FILE_ID, BOARD_POST_IMAGE.POST_ID.isNotNull());
  }

  /**
   * 메일 임시저장(WP-577) — 묶는 동안 영구지만, 저장에서 빠지거나 발송 실패로 되돌릴 때 다시 임시가 되므로 정션을 직접 본다. 이 바인딩을 지목한 호출자(발송)는
   * 본인 임시저장에 묶인 업로드를 다시 가져올 수 있다 — 어느 임시저장에서 보내든(다른 탭에서 옮겨 갔어도) 내 파일이면 보낸다.
   */
  @Bean
  AttachmentBindingLookup mailDraftAttachmentBindingLookup(DSLContext dsl) {
    JunctionBindingLookup junction = new JunctionBindingLookup(dsl, MAIL_DRAFT_ATTACHMENT.FILE_ID);
    return new AttachmentBindingLookup() {
      @Override
      public String bindingKey() {
        return junction.bindingKey();
      }

      @Override
      public Set<Long> boundAmong(Collection<Long> fileIds) {
        return junction.boundAmong(fileIds);
      }

      @Override
      public Set<Long> reclaimableBy(long callerId, Collection<Long> fileIds) {
        if (fileIds.isEmpty()) {
          return Set.of();
        }
        return dsl.select(MAIL_DRAFT_ATTACHMENT.FILE_ID)
            .from(MAIL_DRAFT_ATTACHMENT)
            .join(MAIL_DRAFT)
            .on(MAIL_DRAFT.ID.eq(MAIL_DRAFT_ATTACHMENT.DRAFT_ID))
            .where(MAIL_DRAFT.USER_ID.eq(callerId))
            .and(MAIL_DRAFT_ATTACHMENT.FILE_ID.in(fileIds))
            .fetchSet(MAIL_DRAFT_ATTACHMENT.FILE_ID);
      }
    };
  }
}
