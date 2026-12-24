package com.workplace.board.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.OffsetDateTime;

/**
 * 게시판·최근·북마크·필독 목록의 한 줄. hasAttachment 는 첨부 파일이 있는가다(본문 그림은 세지 않는다). summary 는 본문 앞부분의 평문(최대 120자,
 * 없으면 빈 문자열), coverImageUrl 은 본문의 첫 그림(없으면 null). mustRead·pinned 는 지금 필독·고정 중인가이고,
 * readCount·targetCount 는 필독 중이며 게시판이 읽음 현황을 켰을 때만 있다(WP-3167). url 은 글 화면의 절대 주소(공개 웹 주소가 비면 키를
 * 뺀다, WP-3169) — AI 도구가 주소를 짓지 않게. matchedAttachment 는 검색어가 첨부로만 맞은 글의 맞은 첨부이며 그 밖(검색이 아닌 목록 포함)은
 * null(WP-3451).
 */
public record PostRow(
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
    String summary,
    String coverImageUrl,
    boolean mustRead,
    boolean pinned,
    Integer readCount,
    Integer targetCount,
    MatchedAttachment matchedAttachment,
    @JsonInclude(JsonInclude.Include.NON_NULL) String url) {}
