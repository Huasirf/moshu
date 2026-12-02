import { useTranslation } from 'react-i18next'

const copy = {
  manual: ['现在叫醒', 'Wake her now', 'Разбудить сейчас'],
  config: ['手动与定时唤醒', 'Manual and scheduled wake', 'Пробуждение вручную и по расписанию'],
  allow: ['允许手动叫醒', 'Allow manual wake', 'Разрешить ручное пробуждение'],
  outside: ['活动时段外允许续读或反思', 'Allow reading or reflection outside activity hours', 'Разрешить чтение и размышление вне часов активности'],
  outsideHelp: ['联网仍遵守「连接与账号」中的活动时段。', 'Online access follows the hours under Connections and accounts.', 'Доступ к сети следует расписанию в разделе «Подключения и аккаунты».'],
  mode: ['叫醒后做什么', 'What to do after waking', 'Действие после пробуждения'],
  available: ['按权限选事做，无资料时反思', 'Use an allowed source or reflect', 'Использовать разрешённый источник или подумать'],
  reflection: ['只做一次反思', 'Reflect once', 'Только обдумать'],
  wait: ['最长等候分钟数', 'Maximum wait in minutes', 'Максимальное ожидание в минутах'],
  waitHelp: ['写作中、休眠或未到活动时段时等候，到期后保留结果。', 'A busy session, suspension or activity hours can delay a wake. Expired requests stay in history.', 'При занятости, приостановке или вне часов активности запрос ждёт. История сохраняется.'],
  scheduled: ['执行到期约定', 'Run due appointments', 'Выполнять назначенные встречи'],
  scheduleHelp: ['还需开启自主活动。约定到期后，她会围绕约定内容完成一轮反思。', 'Autonomous activity is also required. A due appointment starts a reflection on its topic.', 'Нужна самостоятельная работа. В назначенное время начнётся размышление на тему встречи.'],
  save: ['保存设置', 'Save settings', 'Сохранить настройки'],
  saved: ['设置已保存。', 'Settings saved.', 'Настройки сохранены.'],
  pending: ['正在读取…', 'Loading…', 'Загрузка…'],
  failedLoad: ['读取失败。', 'Could not load.', 'Не удалось загрузить.'],
  failedSave: ['保存失败，编辑已保留。', 'Could not save. Your edits are still here.', 'Не удалось сохранить. Правки сохранены.'],
  refresh: ['刷新', 'Refresh', 'Обновить'],
  recent: ['唤醒记录', 'Wake history', 'История пробуждений'],
  empty: ['还没有唤醒记录。', 'No wakes recorded yet.', 'Пробуждений пока нет.'],
  live: ['查看活动回执', 'Open activity receipt', 'Открыть отчёт'],
  planned: ['已约定', 'Planned', 'Запланировано'],
  waiting: ['等待执行', 'Waiting', 'Ожидает'],
  running: ['正在执行', 'In progress', 'Выполняется'],
  completed: ['已完成', 'Completed', 'Завершено'],
  failed: ['未能完成', 'Failed', 'Ошибка'],
  cancelled: ['已取消', 'Cancelled', 'Отменено'],
  expired: ['已过等候时间', 'Expired', 'Срок истёк'],
  noModel: ['请先配置日常模型。', 'Configure a daily model first.', 'Сначала настройте повседневную модель.'],
  appointments: ['约定簿', 'Appointments', 'Запланированные встречи'],
  appointText: ['到时想和她一起想什么', 'Topic for her to reflect on', 'Тема для размышления'],
  appointAt: ['预约时间（本机）', 'Scheduled time (this device)', 'Местное время встречи'],
  create: ['登记约定', 'Add appointment', 'Добавить встречу'],
  edit: ['改期', 'Reschedule', 'Перенести'],
  cancel: ['取消约定', 'Cancel appointment', 'Отменить встречу'],
  discard: ['取消编辑', 'Discard edits', 'Отменить правки'],
  noAppointments: ['还没有约定。', 'No appointments yet.', 'Встреч пока нет.'],
  paused: ['约定执行已暂停。', 'Appointments are paused.', 'Выполнение встреч приостановлено.'],
  openSettings: ['打开唤醒设置', 'Open wake settings', 'Открыть настройки пробуждения'],
  invalidDate: ['请选择未来一年内的时间。', 'Choose a time within the next year.', 'Выберите время в пределах года.'],
} as const

export function useWakeCopy() {
  const { i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const text = (key: keyof typeof copy) => copy[key][language]
  const at = (value: number, timeZone?: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium',
    timeStyle: 'short', timeZone }).format(value)
  return { text, at }
}

const reasons: Record<string, readonly [string, string, string]> = {
  AUTHOR_WAKE_DISABLED: ['手动叫醒已关闭', 'Manual wake is disabled', 'Ручное пробуждение отключено'],
  AUTHOR_MODEL_NOT_CONFIGURED: copy.noModel,
  AUTHOR_RESEARCH_OUTSIDE_WINDOW: ['等待活动时段', 'Waiting for activity hours', 'Ожидает времени активности'],
  AUTHOR_RESEARCH_FOREGROUND_BUSY: ['等待当前任务结束', 'Waiting for the current task', 'Ожидает завершения текущей задачи'],
  AUTHOR_WAKE_ALREADY_WAITING: ['已有一条唤醒在等候', 'A wake is already queued', 'Запрос на пробуждение уже в очереди'],
  AUTHOR_AUTONOMY_OFFLINE: ['等待应用恢复运行', 'Waiting for the app to resume', 'Ожидает возобновления работы'],
  daily_task_quota: ['今日任务额度已用完', 'Daily task limit reached', 'Достигнут дневной лимит задач'],
  daily_model_quota: ['今日模型额度已用完', 'Daily model limit reached', 'Достигнут дневной лимит запросов'],
  no_eligible_source: ['暂时没有可用资料或剩余模型额度', 'No eligible source or model allowance', 'Нет источника или исчерпан лимит модели'],
  wake_paused: ['该类唤醒已暂停', 'This type of wake is paused', 'Этот вид пробуждения приостановлен'],
  wake_expired: copy.expired,
  reflection_failed: ['反思失败，可重新叫醒', 'Reflection failed. You can wake her again.', 'Размышление не удалось. Можно разбудить снова.'],
}

export function useWakeReason() {
  const { i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  return (code?: string) => code ? reasons[code]?.[language] ?? (/^[\w-]{1,100}$/.test(code) ? code : '') : ''
}
