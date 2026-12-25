import { useEffect, useState } from 'react';
import {
  currentUiStyle,
  organizationUiStyle,
  setUiStylePreference,
  subscribeUiStyle,
  uiStylePreference,
} from '../services/theme';
import type { UiStyle, UiStylePreference } from '../shared/uiStyle';

export function useUiStyle() {
  const [style, setStyle] = useState<UiStyle>(currentUiStyle);
  const [preference, setPref] = useState<UiStylePreference>(uiStylePreference);
  const [organizationStyle, setOrgStyle] = useState<UiStyle>(organizationUiStyle);

  useEffect(
    () =>
      subscribeUiStyle((nextStyle) => {
        setStyle(nextStyle);
        setPref(uiStylePreference());
        setOrgStyle(organizationUiStyle());
      }),
    [],
  );

  return {
    style,
    isClassic: style === 'classic',
    isMidone: style === 'midone',
    preference,
    organizationStyle,
    setPreference: setUiStylePreference,
  };
}
