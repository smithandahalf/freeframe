// Rows share an observer for each prefetch distance. Release detached nodes
// immediately, even if their last visibility change is still queued.
type Listener = (visible: boolean) => void
type Pool = { observer: IntersectionObserver; listeners: Map<Element, Listener> }
const pools = new Map<string, Pool>()

export function watchVisibility(node: Element, notify: Listener, rootMargin = '0px') {
  let pool = pools.get(rootMargin)
  if (!pool) {
    const listeners = new Map<Element, Listener>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
    }, { rootMargin })
    pool = { observer, listeners }
    pools.set(rootMargin, pool)
  }
  const { observer, listeners } = pool
  listeners.set(node, notify)
  observer.observe(node)
  return () => {
    if (listeners.get(node) !== notify) return
    listeners.delete(node)
    observer.unobserve(node)
    if (!listeners.size) {
      observer.disconnect()
      pools.delete(rootMargin)
    }
  }
}
