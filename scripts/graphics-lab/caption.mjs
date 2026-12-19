// The preview and package tests share one media-clock rule.
export function activeCaption(cues, mediaMs) {
  return cues.find(cue => cue.inMs <= mediaMs && mediaMs < cue.outMs) ?? null;
}
