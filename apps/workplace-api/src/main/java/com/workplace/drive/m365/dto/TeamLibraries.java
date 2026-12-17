package com.workplace.drive.m365.dto;

import java.util.List;

/** Teams 팀 한 개와 그 팀 사이트의 문서 라이브러리들. 권한이 없으면 libraries 는 빈 목록. */
public record TeamLibraries(String id, String name, List<Library> libraries) {}
