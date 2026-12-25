// VirtualAttachmentPage.java
package com.workplace.drive.dto;

import java.util.List;

/**
 * 커서 페이지네이션. nextCursor=null 이면 마지막 페이지이고, 값이 있으면 이어 부른다. 한 출처가 훑기 상한에 걸리면 items 가 limit 보다 적거나 비어
 * 있어도 nextCursor 가 있을 수 있다. nextCursor 의 형식은 {@code AttachmentSourceProvider.Cursor} 가 정한다.
 */
public record VirtualAttachmentPage(List<VirtualAttachmentResponse> items, String nextCursor) {}
