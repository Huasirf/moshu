import { useTranslation } from 'react-i18next'
import type { ExperienceNote } from '../../shared/author-experience'

const fields = [
  ['why', ['为什么喜欢', 'Why it works', 'Почему это нравится']],
  ['technique', ['提炼的方法', 'Technique', 'Приём']],
  ['boundary', ['适用条件', 'When to use it', 'Когда применять']],
  ['imitation', ['实际试写', 'Practice draft', 'Пробный текст']],
  ['outcome', ['试写后的检验', 'Practice assessment', 'Оценка пробы']],
] as const

export default function AuthorReadingCraft({ note }: { note: ExperienceNote }) {
  const { i18n } = useTranslation('sidebar')
  const language = i18n.resolvedLanguage || i18n.language
  const index = language.startsWith('zh') ? 0 : language.startsWith('ru') ? 2 : 1
  const craft = note.craft
  if (!craft) return null
  return <section className="author-reading-craft">
    <h4>{craft.favorite}</h4>
    <dl className="author-reading-note-fields">
      {fields.map(([key, name]) => craft[key] && <div key={key}>
        <dt>{name[index]}</dt>
        <dd className="author-control-prose">{craft[key]}</dd>
      </div>)}
    </dl>
  </section>
}
