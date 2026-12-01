import { Camera, ExternalLink } from 'lucide-react';
import { cgButton } from './CgControls';

export function CgBroadcastCaptureLink({ bridgeLiveUrl, className = cgButton, stationName }: {
  bridgeLiveUrl: string; className?: string; stationName?: string;
}) {
  return <a className={className + ' inline-flex min-h-11 items-center justify-center gap-2'} href={bridgeLiveUrl}
    target="_blank" rel="noopener noreferrer" title="يفتح الالتقاط من خرج القناة في جسر المحطة">
    <Camera size={17} aria-hidden="true" />
    <span>التقاط صورة من البث{stationName ? ' · ' + stationName : ''}</span>
    <ExternalLink size={13} aria-hidden="true" />
  </a>;
}
