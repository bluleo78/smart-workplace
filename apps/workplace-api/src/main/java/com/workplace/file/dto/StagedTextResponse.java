package com.workplace.file.dto;

/**
 * 스테이징 텍스트 파일 읽기 응답(WP-2228) — MCP 도구가 올려 둔 큰 텍스트(워크플로우 YAML 등)를 인자로 다시 싣지 않고 fileId 로 넘길 때, 서버가 그
 * 내용을 돌려준다.
 *
 * @param name 저장된(정리된) 파일 이름
 * @param content UTF-8 로 읽은 파일 내용(앞의 BOM 은 뗀다)
 */
public record StagedTextResponse(String name, String content) {}
