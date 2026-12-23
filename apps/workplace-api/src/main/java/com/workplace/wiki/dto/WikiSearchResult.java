package com.workplace.wiki.dto;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * 위키 검색 결과 한 건. snippet 은 본문 앞부분 미리보기(전체 본문은 get_wiki_page 로 열람). updatedByName 은 마지막으로 고친 사람
 * 이름(없으면 null, WP-1701). ancestorTitles 는 같은 제목 노트를 구분하기 위한 상위 노트 제목 목록(공간 루트 → 부모 순, 루트 직속이면 빈 목록,
 * WP-3385).
 */
public record WikiSearchResult(
    long id,
    long spaceId,
    String spaceName,
    String title,
    String snippet,
    OffsetDateTime updatedAt,
    String updatedByName,
    List<String> ancestorTitles) {

  /** 상위 제목만 채운 사본 — 저장소는 빈 목록으로 만들고 서비스가 결과 한 쪽을 모아 한 번에 읽어 넣는다(WP-3385). */
  public WikiSearchResult withAncestorTitles(List<String> titles) {
    return new WikiSearchResult(
        id, spaceId, spaceName, title, snippet, updatedAt, updatedByName, titles);
  }
}
