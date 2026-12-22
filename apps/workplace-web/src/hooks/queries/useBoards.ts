// 게시판 조회·만들기·설정·삭제·알림 끄기 훅(WP-3158).
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useAuth } from '@/hooks/useAuth'

import { boardsApi } from '../../api/boards'
import { handleApiError } from '../../lib/api-error'
import type { BoardSummary, SaveBoardRequest } from '../../types/board'
import { boardKeys } from './boardKeys'
import { useMyPermissions } from './useMyPermissions'

/** 게시판 만들기 권한 코드. */
const MANAGE_PERMISSION = 'board:manage'

const fetchBoards = () => boardsApi.list().then((r) => r.data)

/** 내가 읽을 수 있는 게시판 목록. */
export function useBoards() {
  return useQuery({ queryKey: boardKeys.list(), queryFn: fetchBoards })
}

/**
 * 게시판 상세 — id 가 null(숫자가 아닌 주소)이면 요청하지 않는다.
 * fresh 는 폼을 채우는 설정 화면용 — 캐시가 있어도 다시 받아, 옛 값으로 남의 변경을 덮지 않게 한다.
 */
export function useBoard(id: number | null, { fresh = false }: { fresh?: boolean } = {}) {
  return useQuery({
    queryKey: boardKeys.detail(id ?? 0),
    queryFn: () => boardsApi.get(id as number).then((r) => r.data),
    enabled: id != null,
    refetchOnMount: fresh ? 'always' : true,
  })
}

/** 게시판을 만들 수 있는가 — ADMIN 이거나 board:manage. 권한을 읽는 중·실패면 canCreate 는 false. */
export function useCanCreateBoard() {
  const { isAdmin } = useAuth()
  const my = useMyPermissions()
  return {
    canCreate: isAdmin || my.permissions.includes(MANAGE_PERMISSION),
    isLoading: my.isLoading,
    isError: !isAdmin && my.isError,
    refetch: my.refetch,
  }
}

/**
 * 목록을 뺀 게시판 캐시(상세·글 목록·최근·북마크)를 버린다 — 저장·삭제 뒤에는 이름·읽기 범위가 달라져 옛 값을 잠깐이라도 보이지 않게.
 * 다시 받지 않고 버리기만 해서, 떠나는 화면이 삭제·접근 불가 게시판을 다시 부르지 않는다.
 * 확인할 필독(WP-3167)은 사이드바에 늘 떠 있어 버리면 옛 배지가 남으므로 버리지 않고 다시 받는다.
 */
function dropBoardData(queryClient: QueryClient) {
  const kept: unknown[] = [boardKeys.list()[1], boardKeys.mustReadAll()[1]]
  queryClient.removeQueries({ queryKey: boardKeys.all, predicate: (query) => !kept.includes(query.queryKey[1]) })
  void queryClient.invalidateQueries({ queryKey: boardKeys.mustReadAll() })
}

/** 저장한 뒤 내가 읽을 수 있는지 — 목록을 새로 받아 본다. 목록을 못 받으면 저장은 됐으므로 읽을 수 있다고 보고 게시판 화면의 조회에 맡긴다. */
async function canStillRead(queryClient: QueryClient, id: number) {
  try {
    const boards = await queryClient.fetchQuery({ queryKey: boardKeys.list(), queryFn: fetchBoards, staleTime: 0 })
    return boards.some((b) => b.id === id)
  } catch {
    return true
  }
}

/** 게시판 만들기. 만든 사람이 범위 밖일 수 있어 응답을 상세 캐시에 심지 않고, 읽을 수 있는지를 함께 돌려준다. */
export function useCreateBoard() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: SaveBoardRequest) => {
      const { id } = (await boardsApi.create(body)).data
      return { id, readable: await canStillRead(queryClient, id) }
    },
  })
}

/** 설정 저장. 저장한 사람이 더는 읽지 못할 수 있어 읽기 여부를 돌려준다. */
export function useUpdateBoard(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: SaveBoardRequest): Promise<{ readable: boolean }> => {
      await boardsApi.update(id, body)
      return { readable: await canStillRead(queryClient, id) }
    },
  })
}

/** 저장 뒤 화면을 옮긴 다음 부른다 — 옮기기 전에 버리면 설정 화면이 사라진 캐시를 다시 부른다. */
export function useDropBoardData() {
  const queryClient = useQueryClient()
  return () => dropBoardData(queryClient)
}

export function useDeleteBoard(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (confirmName: string) => boardsApi.remove(id, confirmName),
    // 지운 게시판을 목록에서 먼저 뺀다 — /board 가 캐시 목록의 첫 게시판으로 보내므로 지운 곳으로 돌아가지 않게.
    onSuccess: () => {
      queryClient.setQueryData<BoardSummary[]>(boardKeys.list(), (boards) => boards?.filter((b) => b.id !== id))
      void queryClient.invalidateQueries({ queryKey: boardKeys.list() })
    },
  })
}

/** 새 글 알림 끄기·켜기 — 목록과 상세의 muted 를 다시 받는다. */
export function useToggleBoardMute(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (muted: boolean) => (muted ? boardsApi.unmute(id) : boardsApi.mute(id)),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: boardKeys.list() }),
        queryClient.invalidateQueries({ queryKey: boardKeys.detail(id) }),
      ]),
    onError: (error) => handleApiError(error, '알림 설정을 바꾸지 못했습니다'),
  })
}
