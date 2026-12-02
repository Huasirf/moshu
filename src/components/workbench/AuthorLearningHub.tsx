import { useId, type ReactNode } from 'react'
import './author-learning-hub.css'

export type LearningHubSectionId = 'txt' | 'online' | 'activity' | 'memories' | 'practice'

export interface LearningHubSection {
  id: LearningHubSectionId
  label: string
  content: ReactNode
}

export interface AuthorLearningHubProps {
  title: string
  description?: string
  sections: readonly LearningHubSection[]
  currentSection: LearningHubSectionId
  onSectionChange: (section: LearningHubSectionId) => void
}

export default function AuthorLearningHub({
  title,
  description,
  sections,
  currentSection,
  onSectionChange,
}: AuthorLearningHubProps) {
  const id = useId()
  const activeSection = sections.find(section => section.id === currentSection) ?? sections[0]

  if (!activeSection) return null

  const headingId = `${id}-title`
  const panelId = `${id}-panel`

  return <section className="author-learning-hub" aria-labelledby={headingId}>
    <header className="author-learning-hub-heading">
      <div>
        <h2 id={headingId}>{title}</h2>
        {description && <p>{description}</p>}
      </div>
    </header>
    <div className="author-learning-hub-tabs" role="tablist" aria-label={title}
      onKeyDown={event => {
        const current = sections.indexOf(activeSection)
        let next: number
        switch (event.key) {
          case 'ArrowLeft': next = (current + sections.length - 1) % sections.length; break
          case 'ArrowRight': next = (current + 1) % sections.length; break
          case 'Home': next = 0; break
          case 'End': next = sections.length - 1; break
          default: return
        }
        event.preventDefault()
        event.currentTarget.querySelectorAll('button')[next]?.focus()
        onSectionChange(sections[next].id)
      }}>
      {sections.map(section => {
        const selected = section.id === activeSection.id
        const tabId = `${id}-tab-${section.id}`
        return <button
          key={section.id}
          id={tabId}
          type="button"
          role="tab"
          aria-selected={selected}
          aria-controls={panelId}
          tabIndex={selected ? 0 : -1}
          onClick={() => onSectionChange(section.id)}
        >
          {section.label}
        </button>
      })}
    </div>
    <div
      id={panelId}
      className="author-learning-hub-panel"
      role="tabpanel"
      aria-labelledby={`${id}-tab-${activeSection.id}`}
      tabIndex={0}
    >
      {activeSection.content}
    </div>
  </section>
}
