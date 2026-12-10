package com.workplace.drive.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.unit.DataSize;

/**
 * 드라이브 파일당 업로드 상한을 한 곳에 둔다(WP-2600) — 멀티파트 max-file-size(1GB) 그대로, 형식과 무관하다. 업로드 링크(WP-515)와 메일 첨부
 * 저장(WP-1400)처럼 멀티파트를 거치지 않는 바이트 경로도 같은 값으로 거른다.
 */
@Component
public class DriveUploadLimits {

  /** 멀티파트 파일 상한(바이트). */
  private final long multipartMaxBytes;

  public DriveUploadLimits(
      @Value("${spring.servlet.multipart.max-file-size:1GB}") String multipartMaxFileSize) {
    this.multipartMaxBytes = DataSize.parse(multipartMaxFileSize).toBytes();
  }

  /**
   * 드라이브 파일당 상한(바이트, WP-2600) — 멀티파트 max-file-size(1GB) 그대로, 형식과 무관하다. 공유 범주 표는 건드리지 않고 드라이브
   * 업로드·저장·나눠 올리기가 이 값 하나로 거른다.
   */
  public long perFileMaxBytes() {
    return multipartMaxBytes;
  }
}
