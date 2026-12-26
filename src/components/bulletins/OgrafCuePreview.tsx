import { createPortal } from 'react-dom';
import { ografEditorialValuesMatch } from '../../shared/ografEditorialFields';
import { primaryOgrafLayer } from '../../shared/ografInstances';
import { Modal } from '../common/Modal';
import { useDefinitions } from './OgrafInstancesEditor';
import { OgrafRehearsalPreview } from './OgrafRehearsalPreview';
import { StoryGraphicsPreview } from './StoryGraphicsPreview';
import { graphicTime, type GraphicVideo } from './ografInstanceDraft';
import type { RundownCue } from './ografRundownReadiness';

export default function OgrafCuePreview({ cue, name, videos, duration, close }: {
  cue: RundownCue; name?: string; videos?: GraphicVideo[]; duration?: number; close: () => void;
}) {
  const { candidateId, revision } = cue.reference;
  const { definitions, retry } = useDefinitions([cue.reference]);
  const definition = definitions[candidateId + ':' + revision];
  const item = { ...cue, hidden: false, layer: cue.layer ?? primaryOgrafLayer };
  const valid = definition && ografEditorialValuesMatch({ mode: 'static', values: cue.values }, definition.fields, true);
  return createPortal(<Modal isOpen onClose={close} title="معاينة جرافيك الترتيب" maxWidth="4xl"
    subtitle={[name, 'مراجعة ' + revision, cue.layer == null ? 'القالب الأساسي' : 'طبقة ' + cue.layer, graphicTime(cue)].filter(Boolean).join(' · ')}>
    <div dir="rtl" className="space-y-2 text-sm" onClick={event => event.stopPropagation()}>
      {definition === undefined ? <p role="status">جارٍ التحقق من المراجعة المثبّتة…</p>
        : !definition ? <p role="alert">تعذّر فتح المراجعة المثبّتة. تحقّق من صلاحية الوصول وتوفّر القالب.
          <button type="button" className="ms-2 min-h-11 font-bold underline" onClick={retry}>إعادة المحاولة</button></p>
        : !valid ? <p role="alert">راجع حقول القالب في المحرّر قبل المعاينة.</p>
        : definition.document ? <StoryGraphicsPreview workspace={{ videos }} duration={duration}
            items={[item]} selected={item} definition={definition} onSelect={() => {}} standalone />
        : <OgrafRehearsalPreview candidateId={candidateId} revision={revision} values={cue.values} />}
    </div>
  </Modal>, document.body);
}
