import { describe, expect, it } from 'vitest';
import dagre from '@dagrejs/dagre';
import { layoutFlowchart } from '../../src/shared/flowchartLayout';

describe('layoutFlowchart', () => {
  it('uses Dagre to lay a directed sequence from right to left without overlap', () => {
    const result = layoutFlowchart({
      nodes: [{ id: 'start' }, { id: 'work' }, { id: 'end' }],
      edges: [{ source: 'start', target: 'work' }, { source: 'work', target: 'end' }],
      direction: 'RL',
    });

    expect(result.start.x).toBeGreaterThan(result.work.x);
    expect(result.work.x).toBeGreaterThan(result.end.x);
    expect(result.start.y).toBe(result.work.y);
    expect(result.work.y).toBe(result.end.y);
    expect(result.start.x - result.work.x).toBeGreaterThanOrEqual(200);
  });

  it.each(['LR','RL','TB','BT'] as const)('preserves the previous layout for branching, cycles and disconnected custom boxes (%s)', direction => {
    const nodes = [{id:'a',width:88,height:120},{id:'b',width:150,height:98},{id:'c'},{id:'d'},{id:'e'}];
    const edges = [{source:'a',target:'b'},{source:'a',target:'c'},{source:'b',target:'c'},{source:'c',target:'a'},{source:'c',target:'d'}];
    const graph = new dagre.graphlib.Graph();
    graph.setGraph({rankdir:direction,nodesep:56,ranksep:88,marginx:24,marginy:24});
    graph.setDefaultEdgeLabel(()=>({}));
    nodes.forEach(n=>graph.setNode(n.id,{width:n.width||200,height:n.height||110}));
    edges.forEach(e=>graph.setEdge(e.source,e.target));
    dagre.layout(graph);
    expect(layoutFlowchart({nodes,edges,direction})).toEqual(Object.fromEntries(nodes.map(n=>{
      const width=n.width||200,height=n.height||110, position=graph.node(n.id);
      return [n.id,{x:position.x-width/2,y:position.y-height/2,width,height}];
    })));
  });
  it('returns finite deterministic coordinates for disconnected nodes', () => {
    const input = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [], direction: 'RL' as const };
    const first = layoutFlowchart(input);
    const second = layoutFlowchart(input);

    expect(first).toEqual(second);
    for (const node of Object.values(first)) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
    }
  });
});
