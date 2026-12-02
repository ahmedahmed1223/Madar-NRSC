export const MONITOR_SLOTS = 3;

export type MonitorFormat = 'hls' | 'video' | 'external';

export interface MonitorChannel {
  id: string;
  name: string;
  url: string;
  format: MonitorFormat;
  enabled: boolean;
  feedIds: string[];
}

export interface MonitorConfig {
  revision: number;
  channels: MonitorChannel[];
  defaultIds: string[];
  feedIds: string[];
  autoplay: boolean;
}

export interface MonitorStation {
  id: string;
  name: string;
  canEdit: boolean;
  config: MonitorConfig;
}

export interface MonitorLayout {
  ids: string[];
  compact: boolean;
}

export function emptyMonitorConfig(): MonitorConfig {
  return { revision: 0, channels: [], defaultIds: [], feedIds: [], autoplay: false };
}

export function monitorSourceUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, '');
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      host.includes('.') && !/^[\d.]+$/.test(host) && !host.includes(':') &&
      !/\.(localhost|local|internal|test|invalid|onion|arpa|home|lan)$/i.test(host)) return url;
  } catch {
    return undefined;
  }
}

export function monitorChannelIds(config: MonitorConfig, selection = config.defaultIds): string[] {
  return [...new Set(selection)].filter(id => config.channels.some(channel => channel.id === id && channel.enabled)).slice(0, MONITOR_SLOTS);
}
