import { expect,it,vi } from 'vitest';
import { loadConfig,type AppConfig } from '../../src/server/config';
import { buildAuthContext,type AuthContext } from '../../src/server/auth';
import { StoredSecrets } from '../../src/server/storedSecrets';
import { inspectAiProviderCatalog } from '../../src/server/aiProviderAdminCatalog';

const actor=(role:AuthContext['user']['role'],settings=true,active=true)=>({
  user:{id:'synthetic-user',role,isActive:active},can:(action:string)=>settings&&action==='system.settings',
});
const fake=(credential='fixture-canary-not-a-provider-key')=>loadConfig({
  NODE_ENV:'test',OPENAI_API_KEY:credential,OPENAI_MODEL:'fixture-model-canary-not-returned',
  GEMINI_API_KEY:'MY_GEMINI_API_KEY',AI_DEFAULT_PROVIDER:'openai',
});
const storage=(encrypted:boolean)=>({hasStoredSecretsEncryption:()=>new StoredSecrets(encrypted?{key:'a'.repeat(64)}:{}).encrypted});

it('enforces admin permission before config access and never treats site-manager claims as system admin',()=>{
  const cannotRead=new Proxy({}, {get(){throw Error('denied admin path must not inspect config');}}) as AppConfig;
  const noStorage={hasStoredSecretsEncryption(){throw Error('denied admin path must not inspect storage');}};
  for(const who of [actor('JOURNALIST'),actor('JOURNALIST'),actor('ADMIN',false),actor('SUPER_ADMIN',true,false),
    {...actor('ADMIN'),user:{...actor('ADMIN').user,deletedAt:'2026-01-01'}},
  ]) {
    expect(inspectAiProviderCatalog(who,cannotRead,noStorage,{id:'not-known'})).toEqual({kind:'forbidden'});
  }
  const base=buildAuthContext({getRow:()=>null,listCollection:()=>[]} as never,
    {id:'synthetic-super',role:'SUPER_ADMIN',isActive:true} as never,'synthetic-session');
  expect(inspectAiProviderCatalog(base,fake(),storage(false)).kind).toBe('ready');
});
it('uses an exact catalog, reports only masked config status, and performs no fetch or log',()=>{
  const calls=vi.fn(); const info=vi.spyOn(console,'log').mockImplementation(()=>{});
  const error=vi.spyOn(console,'error').mockImplementation(()=>{});
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  vi.stubGlobal('fetch',calls);
  try {
    const result=inspectAiProviderCatalog(actor('ADMIN'),fake(),storage(true));
    expect(result).toEqual({kind:'ready',data:{defaultProvider:'openai',storageEncryption:'configured',managedCredentialsEnabled:false,providers:[
      {id:'gemini',kind:'hosted',adapter:'existing',credentialSource:'none',state:'not-configured'},
      {id:'openai',kind:'hosted',adapter:'existing',credentialSource:'server-environment',state:'configured-unverified'},
      {id:'openrouter',kind:'hosted',adapter:'existing',credentialSource:'none',state:'not-configured'},
      {id:'anthropic',kind:'hosted',adapter:'existing',credentialSource:'none',state:'not-configured'},
      {id:'deepseek',kind:'hosted',adapter:'existing',credentialSource:'none',state:'not-configured'},
      {id:'ollama',kind:'local',adapter:'existing',credentialSource:'none',state:'not-configured',endpointProvisioned:false},
      {id:'custom',kind:'custom',adapter:'existing',credentialSource:'none',state:'not-configured',endpointProvisioned:false},
    ]}});
    expect(JSON.stringify(result)).not.toMatch(/fixture-canary|fixture-model|apiKey|https?:|password|secret/i);
    expect(inspectAiProviderCatalog(actor('ADMIN'),fake('second-synthetic-value'),storage(true))).toEqual(result);
    for(const fn of [calls,info,error,warn])expect(fn).not.toHaveBeenCalled();
  }finally{vi.unstubAllGlobals();vi.restoreAllMocks();}
});
it('rejects unsupported and wrong-kind lookup without accepting arbitrary URL or provider aliases',()=>{
  const auth=actor('ADMIN'), cfg=fake();
  expect(inspectAiProviderCatalog(auth,cfg,storage(false),{id:'unexpected',kind:'hosted'})).toEqual({kind:'not-found'});
  expect(inspectAiProviderCatalog(auth,cfg,storage(false),{id:'openai',kind:'local'})).toEqual({kind:'not-found'});
  expect(inspectAiProviderCatalog(auth,cfg,storage(false),{id:'https://synthetic.example.invalid',kind:'unknown'})).toEqual({kind:'not-found'});
  expect(inspectAiProviderCatalog(auth,cfg,storage(false),{id:'custom',endpoint:'https://synthetic.example.invalid'})).toEqual({kind:'not-found'});
  expect(inspectAiProviderCatalog(auth,cfg,storage(false),[])).toEqual({kind:'not-found'});
  expect(inspectAiProviderCatalog(auth,cfg,storage(false),{id:'custom',kind:'custom'})).toMatchObject({
    kind:'ready',data:{storageEncryption:'not-configured',managedCredentialsEnabled:false,
      providers:[{id:'custom',kind:'custom',state:'not-configured',endpointProvisioned:false}]},
  });
});
