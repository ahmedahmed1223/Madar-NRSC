import type { SystemSettings } from '../types';
export const AIR_TEXT_SIZES = [24, 28, 32, 40, 48] as const;
export type AirTextSize = typeof AIR_TEXT_SIZES[number];
export const DEFAULT_AIR_TEXT_SIZE: AirTextSize = 32;
export type AirDisplayMode = 'OPERATIONAL' | 'TEXT';
export function airDisplayDefault(settings: Partial<SystemSettings>, screen: 'onAir' | 'studio'): AirDisplayMode {
  const value = screen === 'onAir' ? settings.onAirDisplayMode : settings.studioDisplayMode;
  return value === 'TEXT' || value === 'OPERATIONAL' ? value : screen === 'onAir' ? 'OPERATIONAL' : 'TEXT';
}
