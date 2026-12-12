const broadcastScreens = new Set(['onair', 'on-air', 'studio', 'studio-screen', 'wallboard', 'prompter', 'teleprompter', 'cg-newsroom']);
export const isAssistantBlocked = (screen: string) => broadcastScreens.has(screen);
