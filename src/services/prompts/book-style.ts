import i18n from '../../i18n'
import type { NovelConfig } from '../../shared/ipc-channels'
import { ipc } from '../ipc-client'
import { loadPlatformPolicy } from './writing-policy'

/** Read the active style for the open book at task start. No cross-book cache. */
export async function loadBookStyle(config: NovelConfig): Promise<{
  text: string
  bannedTerms: string[]
  profileRules: string[]
  legacyProfile: boolean
}> {
  const [profile, platformStyle] = await Promise.all([
    ipc.invoke('db:style-get-active').catch(() => null),
    loadPlatformPolicy('prose'),
  ])
  const bannedTerms = [...new Set((config.bannedTerms ?? []).map(term => term.trim()).filter(Boolean))]
  const profileRules = (profile?.rules ?? []).filter(rule => typeof rule === 'string' && rule.trim())
  const pairs = Object.entries(config.replacements ?? {}).filter(([from, to]) => from.trim() && typeof to === 'string')
  const pointOfView = config.narrativePOV
    ? i18n.t(`novelConfig.narrativePOVOptions.${config.narrativePOV}`, { ns: 'editors' })
    : ''
  const labels = i18n.language?.startsWith('en')
    ? { terms: 'Book-specific banned terms', replacements: 'Book-specific term substitutions', profile: 'Active style profile', remove: '(remove)' }
    : i18n.language?.startsWith('ru')
      ? { terms: 'Запрещённые в этой книге слова', replacements: 'Замены терминов в этой книге', profile: 'Активный профиль стиля', remove: '(удалить)' }
      : { terms: '本书禁用词', replacements: '本书术语替换约定', profile: '生效的本书风格档案', remove: '（删除）' }
  const text = [
    platformStyle,
    pointOfView && `【${i18n.t('novelConfig.narrativePOV', { ns: 'editors' })}】\n${pointOfView}`,
    config.writingStyle?.trim(),
    profile?.promptHint?.trim(),
    profileRules.length > 0 && `【${labels.profile}】\n${profileRules.map(rule => `- ${rule}`).join('\n')}`,
    bannedTerms.length > 0 && `【${labels.terms}】${bannedTerms.join('、')}`,
    pairs.length > 0 && `【${labels.replacements}】\n${pairs.map(([from, to]) => `${from} → ${to || labels.remove}`).join('\n')}`,
  ].filter(Boolean).join('\n\n')
  return {
    text,
    bannedTerms,
    profileRules,
    legacyProfile: profile?.promptHint?.startsWith('【平台通用·冷硬求生文风】') ?? false,
  }
}
