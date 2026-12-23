package com.workplace.drive.dto;

/** 공간을 넘는 이동 결과(WP-3316) — 옮기면서 끊긴, 그때까지 쓸 수 있던 외부·사내 공유 링크 수. */
public record DriveMoveResult(int revokedExternalLinks, int revokedInternalLinks) {}
