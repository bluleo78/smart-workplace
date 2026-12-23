package com.workplace.approval.dto;

import java.util.List;
import java.util.Map;

/**
 * 결재 문서 임시 저장 요청(WP-3190) — 만들기(POST)와 고치기(PUT)가 같은 모양을 쓴다. 고치기에서 null 인 항목은 지금 값을 유지한다.
 *
 * @param formId 기안에 쓸 양식(만들기 필수)
 * @param title 제목(임시 저장은 빈 값 허용)
 * @param body 본문
 * @param fieldValues 양식 칸 값 {칸 key: 값}
 * @param urgent 긴급 여부
 * @param draftDeptId 기안 부서(내 직접 부서만, 안 주면 첫 소속)
 * @param line 결재선 — 위치가 단계 순서
 * @param attachmentFileIds 첨부 file id(순서대로, 최대 20개). null 이면 그대로, 빈 목록이면 모두 뺀다
 * @param version 고치기·삭제·처리 때 읽은 문서 version(낙관적 잠금, 만들기에는 쓰지 않는다)
 */
public record ApprovalDocumentRequest(
    Long formId,
    String title,
    String body,
    Map<String, Object> fieldValues,
    Boolean urgent,
    Long draftDeptId,
    List<LineStepInput> line,
    List<Long> attachmentFileIds,
    Integer version) {}
