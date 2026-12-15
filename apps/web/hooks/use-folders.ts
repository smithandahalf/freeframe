'use client'

import useSWR from 'swr'
import { api } from '@/lib/api'
import type { Folder, FolderTreeNode, TrashResponse } from '@/types'

/** The folder `id` and every folder above it, from the tree. */
export function pathTo(nodes: FolderTreeNode[], id: string, above: string[] = []): string[] {
  for (const n of nodes) {
    if (n.id === id) return [...above, n.id]
    const hit = pathTo(n.children ?? [], id, [...above, n.id])
    if (hit.length) return hit
  }
  return []
}

export function useFolders(projectId: string) {
  const { data: tree, mutate: mutateTree } = useSWR<FolderTreeNode[]>(
    projectId ? `/projects/${projectId}/folder-tree` : null,
    (key: string) => api.get<FolderTreeNode[]>(key),
  )

  async function createFolder(name: string, parentId?: string | null): Promise<Folder> {
    const folder = await api.post<Folder>(`/projects/${projectId}/folders`, {
      name,
      parent_id: parentId ?? null,
    })
    await mutateTree()
    return folder
  }

  async function renameFolder(folderId: string, name: string): Promise<Folder> {
    const folder = await api.patch<Folder>(`/folders/${folderId}`, { name })
    await mutateTree()
    return folder
  }

  async function moveFolder(folderId: string, targetParentId: string | null): Promise<void> {
    await api.patch(`/folders/${folderId}`, { parent_id: targetParentId })
    await mutateTree()
  }

  async function deleteFolder(folderId: string): Promise<void> {
    await api.delete(`/folders/${folderId}`)
    await mutateTree()
  }

  async function moveAsset(assetId: string, folderId: string | null): Promise<void> {
    await api.patch(`/assets/${assetId}/move`, { folder_id: folderId })
    await mutateTree()
  }

  async function bulkMove(
    assetIds: string[],
    folderIds: string[],
    targetFolderId: string | null,
  ): Promise<void> {
    // A folder let go on itself, or on a folder inside it, just stays put
    // (fork): no message, and the rest of the selection still moves.
    const blocked = new Set(targetFolderId ? pathTo(tree ?? [], targetFolderId) : [])
    const folders = folderIds.filter((id) => !blocked.has(id))
    if (!assetIds.length && !folders.length) return
    await api.post(`/projects/${projectId}/bulk-move`, {
      asset_ids: assetIds,
      folder_ids: folders,
      target_folder_id: targetFolderId,
    })
    await mutateTree()
  }

  async function restoreAsset(assetId: string): Promise<void> {
    await api.post(`/assets/${assetId}/restore`)
    await mutateTree()
  }

  async function restoreFolder(folderId: string): Promise<void> {
    await api.post(`/folders/${folderId}/restore`)
    await mutateTree()
  }

  return {
    tree: tree ?? [],
    mutateTree,
    createFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    moveAsset,
    bulkMove,
    restoreAsset,
    restoreFolder,
  }
}

export function useTrash(projectId: string) {
  const { data, mutate, isLoading } = useSWR<TrashResponse>(
    projectId ? `/projects/${projectId}/trash` : null,
    (key: string) => api.get<TrashResponse>(key),
  )

  return {
    trash: data ?? { folders: [], assets: [] },
    isLoading,
    mutateTrash: mutate,
  }
}
