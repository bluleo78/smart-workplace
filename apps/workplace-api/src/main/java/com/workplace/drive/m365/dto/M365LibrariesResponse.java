package com.workplace.drive.m365.dto;

import java.util.List;

/** M365 라이브러리 목록 응답 — connected 는 연결된 M365 계정이 하나라도 있는지. */
public record M365LibrariesResponse(boolean connected, List<AccountLibraries> accounts) {}
