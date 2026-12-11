// List view fields (fork): kept apart from the view store so components
// can use them even where tests stand in for the store.

/** The list view's columns after Name, which the Fields menu orders and
 *  shows or hides (fork). Uploader and File Size also follow showUploader and
 *  showFileSize, which the Appearance menu sets. */
export type ListField = 'status' | 'date' | 'uploader' | 'comments' | 'size' | 'version'
export const LIST_FIELDS: ListField[] = ['status', 'date', 'uploader', 'comments', 'size', 'version']


/** The list's columns as they should show: in the chosen order (any field
 *  missing from a saved order is added at its usual place), minus hidden ones. */
export function visibleListFields(
  order: ListField[] | undefined,
  hidden: ListField[] | undefined,
  showUploader: boolean,
  showFileSize: boolean,
): ListField[] {
  const known = (order ?? []).filter((f) => LIST_FIELDS.includes(f))
  const full = [...known, ...LIST_FIELDS.filter((f) => !known.includes(f))]
  return full.filter(
    (f) =>
      !(hidden ?? []).includes(f) &&
      (f !== 'uploader' || showUploader) &&
      (f !== 'size' || showFileSize),
  )
}
