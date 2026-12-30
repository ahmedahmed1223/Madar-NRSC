import { afterEach, describe, expect, it, vi } from 'vitest';
import { statusReceipt } from '../../src/components/common/useConfirmedStatusMotion';

function label(preference:'normal'|'system'|'account'|'broadcast'='normal') {
  vi.stubGlobal('document',{documentElement:{classList:{contains:()=>preference==='account'}}});
  vi.stubGlobal('window',{matchMedia:()=>({matches:preference==='system'})});
  const node=Object.assign(new EventTarget(),{
    closest:()=>preference==='broadcast',classList:{add:vi.fn(),remove:vi.fn()},
  });
  return node as typeof node & HTMLElement;
}

describe('confirmed status feedback',()=>{
  afterEach(()=>{ vi.unstubAllGlobals(); });
  it('does not present local writes, failures or unchanged snapshots as confirmations',()=>{
    for(const ok of [false,undefined])expect(statusReceipt('a','TODO','DONE',ok)).toBeNull();
    expect(statusReceipt('a','DONE','DONE',true)).toBeNull();
  });
  it('plays once on the confirmed label, leaving other rows and new snapshots untouched',()=>{
    const motion=statusReceipt('card/step','TODO','DONE',true)!;
    const node=label();
    expect(motion.ref('card/next','DONE')).toBeUndefined();
    expect(motion.ref('card/step','TODO')).toBeUndefined();
    motion.ref('card/step','DONE')!(node);
    motion.play();
    expect(node.classList.add).toHaveBeenCalledWith('madar-count-changed');
    node.dispatchEvent(new Event('animationend'));
    expect(node.classList.remove).toHaveBeenCalledWith('madar-count-changed');
    motion.play();
    expect(node.classList.add).toHaveBeenCalledTimes(1);
  });
  it('does not replay when a filtered row returns',()=>{
    const motion=statusReceipt('task','TODO','DONE',true)!;
    motion.play();
    const node=label();
    motion.ref('task','DONE')!(node);
    motion.play();
    expect(node.classList.add).not.toHaveBeenCalled();
  });
  it.each(['system','account','broadcast'] as const)('respects %s motion limits',preference=>{
    const motion=statusReceipt('a','TODO','DONE',true)!;
    const node=label(preference);
    motion.ref('a','DONE')!(node);
    motion.play();
    expect(node.classList.add).not.toHaveBeenCalled();
  });
});
