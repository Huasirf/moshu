import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'

// The short chat dock scrolls independently. Native popovers remain anchored to their
// controls without being clipped by the editor/dock split or stealing the typing focus.
export default function AgentPopover({ anchor, children, onClose }: {
  anchor: RefObject<HTMLElement | null>; children: ReactNode; onClose: () => void
}) {
  const popup = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = popup.current
    const control = anchor.current
    if (!node || !control) return
    node.showPopover()
    const position = () => {
      const bounds = control.getBoundingClientRect()
      if (!bounds.width || !bounds.height) { node.hidePopover(); return }
      const topSpace = bounds.top - 8
      const bottomSpace = window.innerHeight - bounds.bottom - 8
      const above = topSpace >= node.scrollHeight || topSpace >= bottomSpace
      node.style.maxHeight = `${Math.max(25, above ? topSpace : bottomSpace)}px`
      node.style.left = `${Math.max(4, Math.min(bounds.left, window.innerWidth - node.offsetWidth - 4))}px`
      node.style.top = above ? 'auto' : `${bounds.bottom + 4}px`
      node.style.bottom = above ? `${window.innerHeight - bounds.top + 4}px` : 'auto'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(control)
    observer.observe(node)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      if (node.matches(':popover-open')) node.hidePopover()
    }
  }, [anchor])
  return <div popover="auto" ref={popup} className="workbench-floating-menu"
    onToggle={e => { if (e.newState === 'closed' && !e.currentTarget.matches(':popover-open')) onClose() }}>
    {children}
  </div>
}
