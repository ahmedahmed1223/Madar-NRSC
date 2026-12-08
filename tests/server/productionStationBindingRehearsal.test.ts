import { expect, it, vi } from "vitest";
import {
	armProductionStationBindingRehearsal,
	rehearsalProductionStationBinding,
} from "../../src/server/productionStationBindingRehearsal";
import { createTestServer, loginAgent } from "../helpers";

const endpoint="/api/v1/data/sync";
const header={"X-NRCS-Client":"web"};
const programme=(id:string)=>({id,name:"برنامج اختباري "+id,status:"ACTIVE",presenterAssignment:"NONE",presenterName:"",presenterId:"",
	producerAssignment:"NONE",producerName:"",producerId:"",studioAssignment:"NONE",studioName:""});
const episode=(id:string,parentId:string)=>({id,programId:parentId,title:"حلقة اختبار "+id,status:"PLANNING"});
type Kind = "programs" | "episodes";

it("uses canonical saves, server-owned station provenance, parent scope, and atomic rollback without adopting legacy rows", async()=>{
	const {app,db,close}=await createTestServer({DATABASE_ENGINE:"sqlite"});
	let release: (()=>boolean)|undefined;
	try {
		const settings=db.getRow("settings","singleton")!;
		db.writeRow("settings",settings.id,{...settings.d,stations:[
			{id:"gaza",name:"غزة",linkedIds:[]},{id:"beirut",name:"بيروت",linkedIds:[]},
		],moduleAccess:{}},settings.p,null);
		const editor=db.getRow("users","usr-2")!;
		const other=db.getRow("users","usr-3")!;
		const rights=["programs.manage","programs.view","episodes.create","episodes.edit","episodes.view","episodes.delete","!system.settings"];
		db.writeRow("users",editor.id,{...editor.d,stationId:"gaza",customPermissions:rights},editor.p,null);
		db.writeRow("users",other.id,{...other.d,stationId:"beirut",customPermissions:rights},other.p,null);
		const admin=await loginAgent(app,"admin@akhbar.tv");
		const a=await loginAgent(app,editor.d.email);
		const b=await loginAgent(app,other.d.email);
		const save=async(actor:typeof admin,c:Kind,id:string,d:object,baseV=0)=>
			(await actor.post(endpoint).set(header).send({ops:[{c,id,d,baseV,op:"upsert"}]}).expect(200)).body.results[0];
		const remove=async(actor:typeof admin,c:Kind,id:string,baseV:number)=>
			(await actor.post(endpoint).set(header).send({ops:[{c,id,baseV,op:"delete"}]}).expect(200)).body.results[0];

		const historical=programme("scope-legacy");
		expect((await save(admin,"programs",historical.id,{...historical,stationId:"gaza"})).ok).toBe(true);
		const prefix="production_station_binding_rehearsal:";
		expect(db.listMetadataWithPrefix(prefix)).toEqual([]); // No default arm.
		release=armProductionStationBindingRehearsal(db);
		expect(rehearsalProductionStationBinding(db,"programs",historical.id)).toBeNull();
		const legacyEpisode=episode("scope-legacy-episode",historical.id);
		expect((await save(a,"episodes",legacyEpisode.id,legacyEpisode)).ok).toBe(true);
		expect(rehearsalProductionStationBinding(db,"episodes",legacyEpisode.id)).toBeNull();
		const legacyRow=db.getRow("programs",historical.id)!;
		expect((await save(a,"programs",historical.id,{...legacyRow.d,name:"برنامج قديم بعد تعديل"},legacyRow.v)).ok).toBe(true);
		expect(rehearsalProductionStationBinding(db,"programs",historical.id)).toBeNull();

		const bound=programme("scope-owned-programme");
		expect(await save(a,"programs",bound.id,{...bound,initialStationId:"gaza"})).toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await save(admin,"programs",bound.id,{...bound,initialStationId:"removed"})).toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await save(admin,"programs",bound.id,{...bound,productionStationBinding:{version:1,stationId:"gaza"}}))
			.toMatchObject({ok:false,code:"FORBIDDEN"});
		const proved=await save(admin,"programs",bound.id,{...bound,initialStationId:"gaza"});
		expect(proved.ok).toBe(true);
		expect(proved.row.d).not.toHaveProperty("initialStationId");
		expect(proved.row.d).not.toHaveProperty("productionStationBinding");
		expect(rehearsalProductionStationBinding(db,"programs",bound.id)).toEqual({version:1,stationId:"gaza"});
		const parentRow=db.getRow("programs",bound.id)!;
		expect(await save(admin,"programs",bound.id,{...parentRow.d,initialStationId:"beirut"},parentRow.v))
			.toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await save(admin,"programs",bound.id,{...parentRow.d,stationId:"beirut"},parentRow.v))
			.toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await save(b,"programs",bound.id,{...parentRow.d,name:"خارج مجال الإدارة"},parentRow.v))
			.toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(rehearsalProductionStationBinding(db,"programs",bound.id)).toEqual({version:1,stationId:"gaza"});

		const child=episode("scope-owned-episode",bound.id);
		expect(await save(b,"episodes",child.id,child)).toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await save(a,"episodes",child.id,{...child,initialStationId:"gaza"})).toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await save(a,"episodes",child.id,{...child,ownerStationId:"beirut"})).toMatchObject({ok:false,code:"FORBIDDEN"});
		expect((await save(a,"episodes",child.id,child)).ok).toBe(true);
		expect(rehearsalProductionStationBinding(db,"episodes",child.id)).toEqual({version:1,stationId:"gaza",parentId:bound.id});
		const episodeRow=db.getRow("episodes",child.id)!;
		expect(await save(a,"episodes",child.id,{...episodeRow.d,programId:historical.id},episodeRow.v))
			.toMatchObject({ok:false,code:"FORBIDDEN"});
		expect(await remove(b,"episodes",child.id,episodeRow.v)).toMatchObject({ok:false,code:"FORBIDDEN"});
		expect((await save(a,"episodes",child.id,{...episodeRow.d,title:"حفظ مع بقاء ارتباط المحطة"},episodeRow.v)).ok).toBe(true);
		expect(rehearsalProductionStationBinding(db,"episodes",child.id)).toEqual({version:1,stationId:"gaza",parentId:bound.id});

		const currentSettings=db.getRow("settings","singleton")!;
		db.writeRow("settings",currentSettings.id,{...currentSettings.d,moduleAccess:{programmes:{mode:"disabled"}}},currentSettings.p,null);
		const latestEpisode=db.getRow("episodes",child.id)!;
		expect(await save(a,"episodes",child.id,{...latestEpisode.d,title:"محاولة بعد سحب الوصول"},latestEpisode.v))
			.toMatchObject({ok:false,code:"FORBIDDEN"});
		db.writeRow("settings",currentSettings.id,currentSettings.d,currentSettings.p,null);

		const failureId="scope-rollback";
		const setMeta=db.setMeta.bind(db), before=db.currentRev();
		const interrupted=vi.spyOn(db,"setMeta").mockImplementation((key,value)=>{
			setMeta(key,value);
			if(key===prefix+"v1:programs:"+failureId) throw new Error("controlled failure after binding insert");
		});
		try {
			const failed=await admin.post(endpoint).set(header).send({ops:[{
				c:"programs",id:failureId,d:{...programme(failureId),initialStationId:"gaza"},baseV:0,op:"upsert",
			}]}).expect(500);
			expect(failed.text).not.toContain("controlled failure");
		} finally { interrupted.mockRestore(); }
		expect(db.getRow("programs",failureId)).toBeNull();
		expect(rehearsalProductionStationBinding(db,"programs",failureId)).toBeNull();
		expect(db.currentRev()).toBe(before);
		expect(db.listMetadataWithPrefix(prefix)).toHaveLength(2);
	} finally { release?.();close(); }
});
