package com.workplace.board.dto;

import com.workplace.global.dto.MentionResponse;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * 글 상세 — {@link PostRow} 의 필드에 본문·멘션·첨부·버전과 요청한 사람 기준의 canEdit, 게시판 정보를 더한다. mentions 는 본문 멘션 토큰 중
 * 이 워크스페이스 사람만이다. mustReadUntil·pinnedUntil 은 지났거나 기능이 꺼져도 저장한 값을 그대로 돌려준다(수정 화면용). canConfirm·
 * confirmedAt·canViewReadStatus 는 요청한 사람 기준이다(WP-3167). aiDrafted 는 AI 초안에서 게시한 글(WP-3169).
 */
public record PostDetail(
    long id,
    long boardId,
    String boardName,
    int postNo,
    String title,
    PersonRef author,
    OffsetDateTime createdAt,
    int viewCount,
    int commentCount,
    boolean hasAttachment,
    boolean bookmarked,
    String body,
    List<MentionResponse> mentions,
    List<Attachment> attachments,
    long version,
    OffsetDateTime updatedAt,
    boolean edited,
    boolean canEdit,
    boolean commentsEnabled,
    BoardRef board,
    boolean mustRead,
    boolean pinned,
    Integer readCount,
    Integer targetCount,
    LocalDate mustReadUntil,
    LocalDate pinnedUntil,
    boolean canConfirm,
    OffsetDateTime confirmedAt,
    boolean canViewReadStatus,
    boolean aiDrafted) {

  /** 글에 붙은 파일. */
  public record Attachment(long fileId, String name, String mimeType, long sizeBytes) {}

  /** 글이 속한 게시판. */
  public record BoardRef(long id, String name, String scope, String departmentName) {}
}
