package com.workplace.file.service;

/**
 * 썸네일 생성 결과(WP-3262). 「다시 하면 되는 실패」와 「영영 안 되는 이미지」를 갈라야 호출부가 재시도 표시를 남길 수 있어서 종류를 함께 돌려준다.
 *
 * @param status 결과 종류
 * @param path 만든 썸네일의 절대경로. {@link Status#CREATED} 일 때만 있고 그 밖에는 null
 */
public record ThumbnailResult(Status status, String path) {

  /** 생성 결과 종류. */
  public enum Status {
    /** 만들었다. */
    CREATED,
    /** 이 이미지로는 만들 수 없다(읽을 수 없는 포맷·깨진 데이터·디코드 상한 초과). 다시 해도 같다. */
    UNSUPPORTED,
    /** 디코드 예산을 못 잡았다. 나중에 다시 하면 된다. */
    BUSY,
    /** 메모리 부족이나 저장소 읽기·쓰기 실패. 나중에 다시 하면 될 수 있다. */
    FAILED
  }

  /** 만든 썸네일 경로를 담은 성공 결과. */
  static ThumbnailResult created(String path) {
    return new ThumbnailResult(Status.CREATED, path);
  }

  /** 경로 없는 결과(CREATED 가 아닌 종류). */
  static ThumbnailResult of(Status status) {
    return new ThumbnailResult(status, null);
  }

  /** 나중에 다시 시도할 만한 결과인지 — 예산 부족(BUSY)과 일시적 실패(FAILED)만 해당한다. */
  public boolean retryable() {
    return status == Status.BUSY || status == Status.FAILED;
  }
}
