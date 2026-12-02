export interface TransferSettings {
  enabled: boolean
  intervalHours: number
  keep: number
}

export interface TransferState extends TransferSettings {
  lastAt: number | null
  lastError: string | null
  directory: string
  restorePending: boolean
  restoreMessage: string | null
}

export interface TransferInvokeChannels {
  'author-core:transfer-state': { args: []; return: TransferState }
  'author-core:transfer-configure': { args: [input: TransferSettings]; return: TransferState }
  'author-core:transfer-backup-now': { args: []; return: TransferState }
  'author-core:transfer-encrypt': { args: [passphrase: string]; return: boolean }
  'author-core:transfer-decrypt': { args: [passphrase: string]; return: boolean }
  'author-core:restore-schedule': { args: []; return: boolean }
  'author-core:restore-cancel': { args: []; return: void }
}

export const transferChannels = [
  'author-core:transfer-state',
  'author-core:transfer-configure',
  'author-core:transfer-backup-now',
  'author-core:transfer-encrypt',
  'author-core:transfer-decrypt',
  'author-core:restore-schedule',
  'author-core:restore-cancel',
] as const satisfies readonly (keyof TransferInvokeChannels)[]

export const transferLimits = {
  intervalHours: [1, 720],
  keep: [1, 30],
  passphrase: [10, 512],
} as const
