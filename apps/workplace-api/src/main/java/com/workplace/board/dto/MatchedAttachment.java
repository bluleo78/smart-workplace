package com.workplace.board.dto;

/** 검색어가 첨부로만 맞은 글의 맞은 첨부 하나(WP-3451). excerpt 는 추출 글자에서 맞은 곳 둘레이며, 파일 이름이 맞았으면 null 이다. */
public record MatchedAttachment(String fileName, String excerpt) {}
