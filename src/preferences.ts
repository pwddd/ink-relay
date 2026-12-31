// Exact file allowlist shared by journal validation, filtering and settings.
export const preferences = [
  [
    'appearance.json',
    '外观',
    'Appearance',
    '主题选择、字体和样式偏好。主题和样式文件需另行安装。',
    'Theme selection, fonts and style preferences. Install themes and snippets separately.',
  ],
  [
    'hotkeys.json',
    '快捷键',
    'Hotkeys',
    '自定义按键组合。不同系统的按键可能不同。',
    'Custom shortcuts. Keys can vary by operating system.',
  ],
  [
    'daily-notes.json',
    '每日笔记',
    'Daily notes',
    '日期格式、笔记目录和模板路径。',
    'Date format, note folder and template path.',
  ],
  [
    'templates.json',
    '模板',
    'Templates',
    '模板目录和日期时间格式。模板文件按普通笔记规则同步。',
    'Template folder and date/time formats. Template files follow normal note rules.',
  ],
  [
    'graph.json',
    '关系图谱',
    'Graph view',
    '筛选、颜色分组和图谱显示偏好。',
    'Filters, color groups and display preferences.',
  ],
  [
    'bookmarks.json',
    '书签',
    'Bookmarks',
    '书签、分组和已保存的搜索，可能含有私人路径。',
    'Bookmarks, groups and saved searches may contain private paths.',
  ],
  [
    'types.json',
    '属性类型',
    'Property types',
    '属性名和对应的类型，例如日期或列表。',
    'Property names and types such as dates and lists.',
  ],
] as const
export type OptionalScope = {
  advancedFiles?: string[]
  hiddenFiles?: boolean
  preferenceFiles?: string[]
}
export const prefPath = (name: string) => '.obsidian/' + name
const paths = new Set(preferences.map(([file]) => prefPath(file)))
export const preference = (path: string) =>
  paths.has(path) ||
  (path.startsWith('.obsidian/') && extraName(path.slice(10)))
export function selected(o: OptionalScope) {
  return preferences
    .map(([file]) => file)
    .filter(
      (f) => Array.isArray(o.preferenceFiles) && o.preferenceFiles.includes(f),
    )
}
export const hasExtras = (o: OptionalScope) =>
  o.hiddenFiles === true || allFiles(o).length > 0
// Separate consent from the original fixed list, including on config migration.
export const extended = [
  ['app.json', '编辑与文件', 'Editor and files'],
  ['core-plugins.json', '核心插件开关（仅副本）', 'Core plugins (copy only)'],
  [
    'community-plugins.json',
    '社区插件启用清单（仅副本）',
    'Community plugin list (copy only)',
  ],
] as const
export function extraName(name: string) {
  if (typeof name !== 'string' || name.length > 200) return false
  if (extended.some(([n]) => n === name)) return true
  if (
    !/^(?:snippets\/[^/]+\.css|themes\/[^/]+\/(theme\.css|manifest\.json)|plugins\/[a-z0-9][a-z0-9_-]*\/(main\.js|manifest\.json|styles\.css|data\.json))$/.test(
      name,
    )
  )
    return false
  return name
    .split('/')
    .every(
      (s) =>
        /^[\p{L}\p{N}_-][\p{L}\p{N} _.()-]*$/u.test(s) &&
        s === s.trim() &&
        !s.endsWith('.') &&
        !/^(ink-relay|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
    )
}
export const staged = (p: string) =>
  /^\.obsidian\/(?:plugins\/|core-plugins\.json$|community-plugins\.json$)/.test(
    p,
  )
export function advanced(o: OptionalScope): string[] {
  return Array.isArray(o.advancedFiles)
    ? [...new Set(o.advancedFiles.filter(extraName))].sort()
    : []
}
export const allFiles = (o: OptionalScope) => [...selected(o), ...advanced(o)]
