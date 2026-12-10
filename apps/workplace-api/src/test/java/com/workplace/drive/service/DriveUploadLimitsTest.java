package com.workplace.drive.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** 드라이브 파일당 상한(WP-2600) — 멀티파트 max-file-size 설정 그대로, 형식과 무관한 바이트 값. */
class DriveUploadLimitsTest {

  @Test
  void perFileMaxBytes_isMultipartMaxFileSize() {
    assertThat(new DriveUploadLimits("1GB").perFileMaxBytes()).isEqualTo(1073741824L);
  }
}
