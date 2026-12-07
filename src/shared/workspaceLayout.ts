type WorkspaceLayout = 'overview' | 'operational' | 'editorial' | 'reading' | 'administration' | 'broadcast' | 'media';

const layouts: Readonly<Partial<Record<string, WorkspaceLayout>>> = {
  dashboard: 'overview',
  'news-editor': 'editorial',
  'program-detail': 'editorial',
  program_detail: 'editorial',
  'personal-notes': 'reading',
  alerts: 'reading',
  help: 'reading',
  guide: 'reading',
  'whats-new': 'reading',
  settings: 'administration',
  'work-log-settings': 'administration',
  database: 'administration',
  tests: 'administration',
  breaking: 'broadcast',
  'monitor-room': 'broadcast',
  media: 'media',
  'media-storage': 'media',
  'media-archive': 'media',
  'media-projects': 'media',
  'on-air': 'broadcast',
  'studio-screen': 'broadcast',
  'episode-workspace': 'broadcast',
  wallboard: 'broadcast',
};

/** Tables, planners, boards and reports use the operational layout. */
export function workspaceLayoutFor(screen: string, bulletinOpen = false): WorkspaceLayout {
  if (screen === 'bulletins' && bulletinOpen) return 'broadcast';
  return layouts[screen] ?? 'operational';
}
