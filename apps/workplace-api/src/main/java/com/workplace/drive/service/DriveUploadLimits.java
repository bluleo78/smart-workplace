package com.workplace.drive.service;

import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.file.service.FileUploadService;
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

  /**
   * 이 파일에 거는 상한(바이트) — HTML 은 20MB(WP-2600 리뷰 후속). 업로드 링크가 본문을 받기 전(소비 전)·발급 응답의 maxBytes 에서 저장 때와
   * 같은 규칙({@link FileUploadService#driveMaxBytesFor})을 써, 저장에서야 HTML 상한에 걸려 이미 쓴 일회용 링크가 실패하지 않게
   * 한다.
   */
  public long maxBytesFor(String fileName, String mime) {
    return FileUploadService.driveMaxBytesFor(fileName, mime, multipartMaxBytes);
  }

  /** {@link #maxBytesFor} 로 얻은 상한을 넘었을 때의 안내 문구(파일 이름 없이) — 파일당 상한보다 작으면 HTML 상한 문구. */
  public String overLimitMessage(long cap) {
    return cap < multipartMaxBytes
        ? FileSizeLimitExceededException.htmlMessage(cap, null)
        : FileSizeLimitExceededException.perFileMessage(cap, null);
  }
}
