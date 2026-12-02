export const inspectorBookFields = ['worldSetting', 'worldbuilding', 'coreOutline', 'synopsis', 'premise', 'rulebook'] as const
export type InspectorBookField = typeof inspectorBookFields[number]

export const inspectorBookTextLimit = 500_000

export const inspectorTextTabs = { world: ['worldSetting', 'worldbuilding'], outline: ['coreOutline', 'synopsis', 'premise'],
  rules: ['rulebook'] } as const satisfies Record<string, readonly InspectorBookField[]>

export function inspectorTextFields(tab: string): readonly InspectorBookField[] {
  return tab === 'world' || tab === 'outline' || tab === 'rules' ? inspectorTextTabs[tab] : []
}

export function inspectorBookTextEditorId(path: string, tabId: string, field: InspectorBookField) {
  return `book-text:${JSON.stringify([path, tabId, field])}`
}
