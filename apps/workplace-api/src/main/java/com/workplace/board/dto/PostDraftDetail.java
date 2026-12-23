package com.workplace.board.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.workplace.global.dto.MentionResponse;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * 초안 상세(WP-3169) — {@link PostDraftRow} 의 필드에 본문·멘션·확인할 사람을 더한다. canPublish 는 확인할 사람이 지금 그 게시판에 쓸 수
 * 있는가, url 은 글쓰기 화면의 절대 주소다(공개 웹 주소가 비면 키를 뺀다).
 */
public record PostDraftDetail(
    long id,
    long boardId,
    String boardName,
    String title,
    PersonRef createdBy,
    OffsetDateTime createdAt,
    String body,
    List<MentionResponse> mentions,
    boolean canPublish,
    PersonRef reviewer,
    @JsonInclude(JsonInclude.Include.NON_NULL) String url) {}
