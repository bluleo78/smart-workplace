package com.workplace.drive.m365.dto;

import java.time.OffsetDateTime;

/**
 * SharePoint 폴더·파일 한 개(WP-2991). 폴더면 {@code childCount} 만, 파일이면 {@code size}·{@code mimeType} 이
 * 채워진다. 값이 Graph 응답에 없으면 null.
 */
public record SharePointItem(
    String id,
    String name,
    boolean folder,
    Integer childCount,
    Long size,
    String mimeType,
    String lastModifiedBy,
    OffsetDateTime lastModifiedAt,
    String webUrl) {

  /** 이름만 바꾼 사본. */
  public SharePointItem withName(String newName) {
    return new SharePointItem(
        id, newName, folder, childCount, size, mimeType, lastModifiedBy, lastModifiedAt, webUrl);
  }
}
