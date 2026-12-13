import { describe, expect, it } from 'vitest';
import { clusterWires, type ClusterableWire } from '../../src/shared/wireClustering';

function wire(overrides: Partial<ClusterableWire> & Pick<ClusterableWire, 'id' | 'title'>): ClusterableWire {
  return {
    sourceId: 'src-1',
    sourceName: 'وكالة الأنباء',
    publishedAt: '2026-12-13T10:00:00Z',
    ...overrides,
  };
}

describe('clusterWires Arabic wire deduplication and grouping', () => {
  it('groups Arabic variants across agencies while preserving all input wires and selecting flash primary', () => {
    const items: ClusterableWire[] = [
      wire({
        id: 'w-1',
        sourceId: 'reuters',
        sourceName: 'رويترز',
        title: 'اعادة فتح معبر رفح لدخول قافلة المساعدات الانسانية',
        summary: 'استئناف مرور شاحنات الإغاثة صباحا',
        publishedAt: '2026-12-13T10:00:00Z',
      }),
      wire({
        id: 'w-2',
        sourceId: 'afp',
        sourceName: 'فرانس برس',
        title: 'إعادة فتح معبر رفح لدخول قافله المساعدات الإنسانية',
        summary: 'شاحنات الإغاثة تعبر المنفذ الحدودي',
        publishedAt: '2026-12-13T11:30:00Z',
        flash: true,
      }),
      wire({
        id: 'w-3',
        sourceId: 'ap',
        sourceName: 'أسوشيتد برس',
        title: 'ارتفاع قياسي في أسعار الذهب بالأسواق الأوروبية',
        summary: 'المعدن النفيس يسجل مكاسب جديدة اليوم',
        publishedAt: '2026-12-13T10:15:00Z',
      }),
    ];

    const clusters = clusterWires(items);
    expect(clusters).toHaveLength(2);
    expect(clusters.flatMap(c => c.members)).toHaveLength(items.length);

    const crossingCluster = clusters.find(c => c.members.some(m => m.id === 'w-1'))!;
    expect(crossingCluster.members.map(m => m.id)).toEqual(['w-1', 'w-2']);
    expect(crossingCluster.primary.id).toBe('w-2');
    expect(crossingCluster.sourcesCount).toBe(2);
    expect(crossingCluster.agencies).toEqual(['رويترز', 'فرانس برس']);

    const goldCluster = clusters.find(c => c.members.some(m => m.id === 'w-3'))!;
    expect(goldCluster.members).toHaveLength(1);
  });

  it('keeps same-topic wires separated when outside windowHours', () => {
    const items: ClusterableWire[] = [
      wire({ id: 'old', title: 'افتتاح محطة تحلية المياه في المنطقة الشمالية', publishedAt: '2026-12-12T06:00:00Z' }),
      wire({ id: 'new', title: 'افتتاح محطة تحلية المياه في المنطقة الشمالية', publishedAt: '2026-12-13T20:00:00Z' }),
    ];
    const clusters = clusterWires(items, { windowHours: 12 });
    expect(clusters).toHaveLength(2);
    expect(clusters.flatMap(c => c.members)).toHaveLength(2);
  });
});
