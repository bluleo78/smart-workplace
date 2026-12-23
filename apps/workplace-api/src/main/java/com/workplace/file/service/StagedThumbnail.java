package com.workplace.file.service;

/**
 * 트랜잭션 밖에서 미리 만든 썸네일 결과(WP-3262) — {@link UploadSource.Staged} 에 실려 저장 트랜잭션까지 간다.
 *
 * @param path 만든 썸네일의 저장소 상대 경로. 만들지 못했으면 null
 * @param retry 일시적인 이유로 못 만들어 나중에 다시 만들어야 하면 true
 */
public record StagedThumbnail(String path, boolean retry) {

  /** 이 이미지로는 만들 수 없다고 판정됐는지 — 만들지도 못했고 다시 해도 같다. */
  boolean unsupported() {
    return path == null && !retry;
  }
}
