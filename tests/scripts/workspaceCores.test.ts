import { describe, expect, it } from 'vitest';
import { planCores, verifyCorePlan, verifyCapacity } from '../../scripts/workspace-cores.mjs';

const topology = '# CPU,Core,Socket\n0,0,0\n1,0,0\n2,1,0\n3,1,0';
const allowed = ['0','1','2','3'];
describe('benchmark runner topology', () => {
  it('requires four distinct Linux ARM cores for distributed measurements', () => {
    const cpu='0,0,0\n1,1,0\n2,2,0\n3,3,0';
    const host={cpu,allowed,arch:'arm64',platform:'linux',...planCores(cpu,allowed)};
    expect(verifyCapacity(host)).toBe(4);
    expect(()=>verifyCapacity({...host,arch:'x64'})).toThrow();
    expect(()=>verifyCapacity({...host,cpu:topology,...planCores(topology,allowed)})).toThrow();
  });
  it('keeps both hyperthreads of the fixture core out of Chromium', () => {
    const host = { cpu: topology, allowed, ...planCores(topology, allowed) };
    expect(host.browserCpus).toBe('2,3');
    expect(host.serverCpu).toBe('0');
    expect(host.reservedCpus).toEqual(['0','1']);
    verifyCorePlan(host);
    expect(() => verifyCorePlan({ ...host, browserCpus: '1,2,3' })).toThrow();
  });
  it('respects sparse affinity, socket-local IDs and unsorted siblings', () => {
    expect(planCores('0,0,0\n2,1,0\n10,1,0\n3,1,1\n11,1,1', ['11','2','3','10']))
      .toEqual({ serverCpu: '2', reservedCpus: ['2','10'], browserCpus: '3,11' });
    expect(planCores('0,0,0\n1,1,0\n2,2,0\n3,3,0',allowed).browserCpus).toBe('1,2,3');
  });
  it('rejects ambiguous topology, duplicate CPUs and insufficient separation', () => {
    for (const cpu of [topology.replace('1,0,0','1,,0'), topology+'\n0,0,0',
      topology.replace('3,1,0',''), topology.replace('2,1,0','2,0,0')]) {
      expect(() => planCores(cpu,allowed)).toThrow();
    }
    expect(() => planCores(topology,['0','0','2','3'])).toThrow();
    expect(() => planCores(topology,['0','2','3'])).toThrow();
  });
});
