import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronLeft, Folder, FolderOpen,
  FolderTree, HardDrive, PanelRight, Star,
} from 'lucide-react';
import type { MediaFolder } from '../../shared/mediaFolders';
import { Modal } from '../common/Modal';
import type { useMediaFolders } from './MediaFolderBar';
import { MEDIA_DRAG_TYPE } from './mediaFolderDrop';
import { DEFAULT_TREE_WIDTH, MAX_TREE_WIDTH, MIN_TREE_WIDTH, treeWidth } from './mediaFolderNavigation';

type Model = ReturnType<typeof useMediaFolders>;
type Props = { model: Model; clearSearch: () => void };

export const folderDropHandlers = (model: Model, id: string | null) => ({
  onDragOver: (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  },
  onDrop: (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
    event.preventDefault();
    void model.drop(event.dataTransfer.getData(MEDIA_DRAG_TYPE), id);
  },
});

const icon = 'inline-flex size-11 lg:pointer-fine:size-9 shrink-0 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent';
const row = 'flex min-w-0 flex-1 items-center gap-2 px-1.5 min-h-11 lg:pointer-fine:min-h-9 text-start text-sm font-medium rounded-md text-slate-700 hover:bg-slate-100 aria-[current=page]:bg-blue-50 aria-[current=page]:text-blue-800 aria-[current=page]:font-bold';

function FolderTreeList({ model, clearSearch }: Props) {
  const active = model.folder?.id ?? null;
  const ancestry = model.path(active).map(folder => folder.id).join('/');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ancestry.split('/')));
  useEffect(() => {
    if (ancestry) setExpanded(previous => new Set([...previous, ...ancestry.split('/')]));
  }, [ancestry]);
  const toggle = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const open = (id: string | null) => {
    model.open(id);
    clearSearch();
  };
  const pinned = model.folders.filter(folder => model.pins.includes(folder.id));
  const branch = (folder: MediaFolder, depth: number) => {
    const children = model.children.get(folder.id);
    const unfolded = expanded.has(folder.id);
    const Glyph = active === folder.id ? FolderOpen : Folder;
    const name = model.label(folder);
    const label = (unfolded ? 'طي ' : 'توسيع ') + name;
    return (
      <li key={folder.id}>
        <div className="flex items-center" style={{ paddingInlineStart: Math.min(depth, 5) * 12 }}>
          {children ? <button type="button" className={icon + ' lg:pointer-fine:w-7'} aria-label={label}
            title={label} aria-expanded={unfolded} onClick={() => toggle(folder.id)}>
            {unfolded ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronLeft className="size-4" aria-hidden="true" />}
          </button> : <span className="w-11 shrink-0 lg:pointer-fine:w-7" />}
          <button type="button" className={row} aria-current={active === folder.id ? 'page' : undefined}
            title={name} aria-label={'فتح مجلد ' + name} onClick={() => open(folder.id)} {...folderDropHandlers(model, folder.id)}>
            <Glyph aria-hidden="true" className="size-4 shrink-0 text-amber-700" />
            <bdi className="truncate">{name}</bdi>
          </button>
        </div>
        {children && unfolded && <ul>{children.map(child => branch(child, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <nav aria-label="شجرة مجلدات المكتبة">
      {!!pinned.length && <section className="mb-2 border-b border-slate-200 pb-2">
        <h4 className="px-2 py-1.5 text-xs font-bold text-slate-600">المجلدات المفضلة</h4>
        {pinned.map(folder => <div key={folder.id} className="flex items-center">
          <button type="button" className={row} title={model.destinationName(folder.id)}
            onClick={() => open(folder.id)} {...folderDropHandlers(model, folder.id)}>
            <Folder aria-hidden="true" className="size-4 shrink-0 text-amber-700" />
            <span className="truncate">{model.label(folder)}</span>
          </button>
          <button type="button" className={icon} aria-label={'إزالة ' + folder.name + ' من المفضلة'} title="إزالة من المفضلة"
            onClick={() => model.togglePin(folder.id)}>
            <Star className="size-4 fill-amber-300 text-amber-800" aria-hidden="true" />
          </button>
        </div>)}
      </section>}
      <button type="button" className={row + ' w-full'} onClick={() => open(null)} aria-current={!active ? 'page' : undefined}
        {...folderDropHandlers(model, null)}>
        <HardDrive className="size-4" aria-hidden="true" />
        مكتبة مدار
      </button>
      {model.children.has(null) ? <ul>{model.children.get(null)!.map(folder => branch(folder, 0))}</ul>
        : <p className="p-2 text-xs text-slate-600">لا توجد مجلدات بعد.</p>}
    </nav>
  );
}

export function MediaFolderSidebar({ model, clearSearch }: Props) {
  const start = useRef(0);
  const [dragWidth, setDragWidth] = useState<number>();
  if (model.hidden) return null;
  const width = dragWidth ?? model.width;
  return (
    <aside aria-label="مجلدات المكتبة" className="midone-panel relative hidden max-w-[34%] shrink-0 rounded-xl border border-slate-200 bg-white lg:block"
      style={{ width }}>
      <div className="max-h-[70dvh] overflow-y-auto overscroll-contain p-1.5">
        <FolderTreeList key={model.key} model={model} clearSearch={clearSearch} />
      </div>
      <div role="separator" aria-orientation="vertical" aria-label="عرض شجرة المجلدات" tabIndex={0}
        aria-valuenow={width} aria-valuemin={MIN_TREE_WIDTH} aria-valuemax={MAX_TREE_WIDTH}
        title="اسحب لتغيير العرض أو انقر مرتين لاستعادته"
        className="group absolute -end-3 top-0 flex h-full w-3 touch-none cursor-col-resize items-center justify-center"
        onDoubleClick={() => model.setWidth(DEFAULT_TREE_WIDTH)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return;
          event.preventDefault();
          model.setWidth(event.key === 'Home' ? DEFAULT_TREE_WIDTH : width + (event.key === 'ArrowLeft' ? 12 : -12));
        }}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = event.clientX + event.currentTarget.parentElement!.getBoundingClientRect().width;
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setDragWidth(treeWidth(start.current - event.clientX));
        }}
        onPointerUp={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          model.setWidth(start.current - event.clientX);
          setDragWidth(undefined);
        }}
        onLostPointerCapture={() => setDragWidth(undefined)}>
        <span className="h-9 w-1 rounded-full bg-slate-300 group-hover:bg-blue-600 group-focus:bg-blue-600" />
      </div>
    </aside>
  );
}

export function MediaFolderPath({ model, clearSearch }: Props) {
  const [mobile, setMobile] = useState(false);
  const breadcrumbs = model.path(model.folder?.id);
  const path = useRef<HTMLElement>(null);
  useEffect(() => {
    // Scroll only the path, never the whole workspace, when navigating deep folders.
    if (path.current) path.current.scrollLeft = -path.current.scrollWidth;
  }, [model.folder?.id]);
  const open = (id: string | null) => { model.open(id); clearSearch(); };
  const toggle = model.hidden ? 'إظهار شجرة المجلدات' : 'إخفاء شجرة المجلدات';
  const pinned = !!model.folder && model.pins.includes(model.folder.id);
  const pin = pinned ? 'إزالة المجلد الحالي من المفضلة' : 'إضافة المجلد الحالي إلى المفضلة';
  return (
    <div className="flex min-w-0 flex-[1_1_23rem] flex-wrap items-center gap-1">
      <button type="button" className={icon + ' hidden lg:inline-flex'} aria-expanded={!model.hidden} aria-label={toggle} title={toggle} onClick={model.toggleTree}>
        <PanelRight className="size-4" aria-hidden="true" />
      </button>
      <button type="button" className={icon + ' lg:hidden'} aria-label="فتح شجرة المجلدات" title="فتح شجرة المجلدات"
        aria-haspopup="dialog" onClick={() => setMobile(true)}>
        <FolderTree className="size-5" aria-hidden="true" />
      </button>
      <button type="button" className={icon} aria-label="المجلد السابق" title="المجلد السابق" disabled={!model.back}
        onClick={() => { model.back?.(); clearSearch(); }}>
        <ArrowRight className="size-4" aria-hidden="true" />
      </button>
      <button type="button" className={icon} aria-label="المجلد التالي" title="المجلد التالي" disabled={!model.forward}
        onClick={() => { model.forward?.(); clearSearch(); }}>
        <ArrowLeft className="size-4" aria-hidden="true" />
      </button>
      <button type="button" className={icon} aria-label="المجلد الأعلى" title="المجلد الأعلى" disabled={!model.folder}
        onClick={() => open(model.folder?.parentId ?? null)}>
        <ArrowUp className="size-4" aria-hidden="true" />
      </button>
      {model.folder && <button type="button" className={icon} aria-label={pin} title={pin} aria-pressed={pinned}
        onClick={() => model.togglePin(model.folder!.id)}>
        <Star className={'size-4 ' + (pinned ? 'fill-amber-300 text-amber-800' : '')} aria-hidden="true" />
      </button>}
      <nav ref={path} aria-label="مسار المجلد" className="midone-media-path flex min-w-0 flex-[1_1_10rem] items-center overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 text-sm">
        <button type="button" {...folderDropHandlers(model, null)} onClick={() => open(null)} aria-current={!breadcrumbs.length ? 'page' : undefined}
          className="min-h-11 shrink-0 rounded-md px-2 font-bold text-blue-800 hover:bg-blue-50 lg:pointer-fine:min-h-9">المكتبة</button>
        {breadcrumbs.map((folder, index) => (
          <span key={folder.id} className="inline-flex shrink-0 items-center">
            <ChevronLeft className="size-4 text-slate-500" aria-hidden="true" />
            <button type="button" {...folderDropHandlers(model, folder.id)} onClick={() => open(folder.id)}
              aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined} title={model.label(folder)}
              className="min-h-11 max-w-36 truncate rounded-md px-2 text-start font-semibold text-slate-700 hover:bg-slate-100 aria-[current=page]:font-bold aria-[current=page]:text-slate-900 lg:pointer-fine:min-h-9">{model.label(folder)}</button>
          </span>
        ))}
      </nav>
      <Modal isOpen={mobile} title="شجرة المجلدات" mobileSheet maxWidth="sm" onClose={() => setMobile(false)}>
        <FolderTreeList key={model.key} model={model} clearSearch={() => { clearSearch(); setMobile(false); }} />
      </Modal>
    </div>
  );
}
