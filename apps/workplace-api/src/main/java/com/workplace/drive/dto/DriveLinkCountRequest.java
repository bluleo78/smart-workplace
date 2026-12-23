package com.workplace.drive.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/** 다른 공간으로 옮기면 끊길 공유 링크 수 조회 요청(WP-3316) — 같은 공간 안의 파일/폴더 id 목록(둘 중 비어도 됨). */
public record DriveLinkCountRequest(List<@NotNull Long> fileIds, List<@NotNull Long> folderIds) {}
