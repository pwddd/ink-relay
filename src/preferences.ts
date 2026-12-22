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
  hiddenFiles?: boolean
  preferenceFiles?: string[]
}
export const prefPath = (name: string) => '.obsidian/' + name
const paths = new Set(preferences.map(([file]) => prefPath(file)))
export const preference = (path: string) => paths.has(path)
export function selected(o: OptionalScope) {
  return preferences
    .map(([file]) => file)
    .filter(
      (f) => Array.isArray(o.preferenceFiles) && o.preferenceFiles.includes(f),
    )
}
export const hasExtras = (o: OptionalScope) =>
  o.hiddenFiles === true || selected(o).length > 0
