import { describe, expect, it } from 'vitest'
import { pathTo } from '../use-folders'
import type { FolderTreeNode } from '@/types'

const n = (id: string, children: FolderTreeNode[] = []): FolderTreeNode => ({ id, name: id, parent_id: null, item_count: 0, children })

describe('pathTo', () => {
  const tree = [n('a', [n('b', [n('c')])]), n('d')]
  it('lists the folder and everything above it', () => {
    expect(pathTo(tree, 'c')).toEqual(['a', 'b', 'c'])
    expect(pathTo(tree, 'd')).toEqual(['d'])
  })
  it('is empty for a folder not in the tree', () => {
    expect(pathTo(tree, 'zz')).toEqual([])
  })
})
