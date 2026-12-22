package com.workplace.board.dto;

/** 올린 본문 그림 — url 을 본문에 그대로 적는다. */
public record BoardImageResponse(long fileId, String url, String name) {}
