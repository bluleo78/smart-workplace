package com.workplace.board.dto;

import com.workplace.global.dto.MentionResponse;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * 글 상세 — {@link PostRow} 의 필드에 본문·멘션·첨부·버전과 요청한 사람 기준의 canEdit, 게시판 정보를 더한다. mentions 는 본문 멘션 토큰 중
 * 이 워크스페이스 사람만이다.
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
    BoardRef board) {

  /** 글에 붙은 파일. */
  public record Attachment(long fileId, String name, String mimeType, long sizeBytes) {}

  /** 글이 속한 게시판. */
  public record BoardRef(long id, String name, String scope, String departmentName) {}
}
