import { normalizeSceneText, sceneKinds, type Shot } from './project';

export function sceneMatches(shot: Shot, query: string) {
  const text = [sceneKinds[shot.kind], shot.heading, shot.text, shot.caption, shot.photo?.image.credit,
    ...(shot.markers ?? []).map(marker => marker.label)].join(' ');
  return normalizeSceneText(text).includes(normalizeSceneText(query.trim()));
}

export type SceneAction = { type: 'start' | 'end' | 'duplicate' | 'delete' } | { type: 'duration'; seconds: number };
const total = (shots: Shot[]) => shots.reduce((n, s) => n + s.seconds, 0);

// Indexes refer to the unfiltered timeline. One result becomes one undo entry.
export function editScenes(source: Shot[], indexes: number[], action: SceneAction) {
  const selected = new Set(indexes);
  if (!selected.size || selected.size !== indexes.length ||
      indexes.some(i => !Number.isInteger(i) || i < 0 || i >= source.length)) throw Error('أعد تحديد المشاهد.');
  const group = source.filter((_, i) => selected.has(i));
  const rest = source.filter((_, i) => !selected.has(i));
  let focus = Math.min(...indexes);
  let shots: Shot[];
  switch (action.type) {
    case 'duration':
      if (!Number.isInteger(action.seconds) || action.seconds < 1 || action.seconds > 90) {
        throw Error('اكتب عددًا صحيحًا من ١ إلى ٩٠ ثانية لكل مشهد.');
      }
      shots = source.map((shot, i) => selected.has(i) ? { ...shot, seconds: action.seconds } : shot);
      break;
    case 'duplicate':
      focus = Math.max(...indexes) + 1;
      // Keep image objects intact. Their decoded pixels are cached by object identity.
      shots = [...source.slice(0, focus), ...group.map(shot => ({ ...shot })), ...source.slice(focus)];
      break;
    case 'delete':
      if (!rest.length) throw Error('يجب أن يبقى مشهد واحد على الأقل.');
      shots = rest;
      focus = Math.min(focus, rest.length - 1);
      break;
    case 'start':
      shots = [...group, ...rest];
      focus = 0;
      break;
    case 'end':
      shots = [...rest, ...group];
      focus = rest.length;
      break;
  }
  if (shots.length > 24) throw Error('سيتجاوز الفيديو الحد المسموح وهو ٢٤ مشهدًا.');
  const duration = total(shots);
  if (duration < 6 || duration > 90 || shots.some(s => !Number.isInteger(s.seconds) || s.seconds < 1)) {
    throw Error('ستصبح مدة الفيديو ' + duration + ' ثانية. اجعل المجموع بين ٦ و٩٠ ثانية كاملة، وثانية على الأقل لكل مشهد.');
  }
  return { shots, duration, time: total(shots.slice(0, focus)) + shots[focus].seconds / 2 };
}
