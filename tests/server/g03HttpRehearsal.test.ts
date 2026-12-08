import { Client } from "pg";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName } from "../../src/server/postgres/assignedTaskSearchCandidate";
import { PostgresReadPool } from "../../src/server/postgres/readPool";
import { createTestServer, loginAgent } from "../helpers";
import { assertOwnedCluster, fixtureOptIn } from "./g03DomainGuard";
import { g03HttpRehearsal } from "./g03HttpRehearsal";

const keys = ["MADAR_G03_DOMAIN_URL", "MADAR_G03_OWNER_NONCE", "MADAR_G03_CLUSTER_DIR", "MADAR_G03_DISK_ROOT"];
const route = "/api/v1/data/task-launcher-search";
const header = { "X-NRCS-Client": "web" };
const deferred = () => {
	let release!: () => void;
	return { promise: new Promise<void>(resolve=>{release=resolve;}), finish:()=>release() };
};
const p95 = (values: number[]) => [...values].sort((a,b)=>a-b)[Math.ceil(values.length*0.95)-1];

it.skipIf(keys.every(key=>process.env[key]===undefined))("isolated real HTTP search checks index/identity, response parity and writer isolation on synthetic PG19", async()=>{
	const selected = fixtureOptIn(process.env)!;
	await assertOwnedCluster(selected.url,selected.nonce);
	vi.stubEnv("POSTGRES_TEST_URL",selected.url);
	const fixture = await createTestServer({ DATABASE_ENGINE:"postgresql" });
	const { app, db, config } = fixture;
	const pg = new Client({connectionString:selected.url});
	const pool = new PostgresReadPool(selected.url,db.postgresSchema!,1);
	let hold: ReturnType<typeof deferred> | undefined;
	let entered: ReturnType<typeof deferred> | undefined;
	try {
		await pg.connect();
		await pg.query('SET search_path TO "'+db.postgresSchema+'"');
		const who = db.listCollection("users").find(row=>row.d.email==="reporter@akhbar.tv")!;
		const adminId = db.listCollection("users").find(row=>row.d.email==="admin@akhbar.tv")!.id;
		const peer = db.listCollection("users").find(row=>row.d.email==="journalist@akhbar.tv")!;
		const settings = db.getRow("settings","singleton")!;
		db.writeRow("settings",settings.id,{...settings.d,stations:[{id:"gaza",name:"غزة",linkedIds:[]}],moduleAccess:{}},settings.p,null);
		db.writeRow("users",who.id,{...who.d,stationId:"gaza",customPermissions:["work.assigned_only","tasks.view","!tasks.create_assign","!cards.manage"]},who.p,null);
		const initialOwn = db.listCollection("tasks").filter(row=>!row.d.deletedAt &&
			(row.d.assigneeId || row.d.assignedToId)===who.id).length;
		await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
			SELECT 'tasks',id,jsonb_build_object('id',id,'stationId','gaza','assigneeId',
			 CASE WHEN g<=48 THEN $1::text ELSE $2::text END,'title',
			 CASE WHEN g%3=0 THEN 'مُتَابَعَةُ الخَبَر' ELSE 'تحضير مادة في المحطة' END,'status','TODO'),
			 g%7,200000+g,0,'fixture','fixture'
			FROM generate_series(1,30000) g CROSS JOIN LATERAL (SELECT 'g03-app-'||lpad(g::text,6,'0') AS id) named`,[who.id,peer.id]);
		await pg.query(assignedTaskSearchCandidateDDL(true));
		await pg.query("ANALYZE entities");
		const results: Array<{branch:string;rows:number;bytes:number;elapsedMs:number}> = [];
		const appWithTestRoute = g03HttpRehearsal(app,db,config,pool,{
			directory:process.env.MADAR_G03_CLUSTER_DIR!,
			onResult: sample=>results.push(sample),
			async beforeRead() { if (hold) { entered?.finish(); await hold.promise; } },
		});
		const assigned = await loginAgent(appWithTestRoute,who.d.email);
		const ordinary = await loginAgent(appWithTestRoute,"admin@akhbar.tv");
		const canonicalAssigned = await loginAgent(app,who.d.email);
		const canonicalOrdinary = await loginAgent(app,"admin@akhbar.tv");
		const body = (id:string, query:string) => ({ scope:{userId:id,dbId:db.dbId},query });
		const run = (agent: typeof assigned,id:string,query:string)=>agent.post(route).set(header).send(body(id,query));
		expect((await request(appWithTestRoute).post(route).set(header).send(body(who.id,"متابعة الخبر"))).status).toBe(401);
		expect((await run(assigned,adminId,"متابعة الخبر")).status).toBe(409);
		const phrase = "متابعة الخبر";
		// First pooled application request vs warm repeat. This is not a cold disk claim.
		const cold = await run(assigned,who.id,phrase).expect(200);
		expect(cold.body.hits).toHaveLength(16);
		expect(cold.text).not.toContain(peer.id);
		expect(cold.body).toEqual((await run(canonicalAssigned,who.id,phrase).expect(200)).body);
		for (const query of [phrase,"تحضير", "عنوان غير موجود"]) {
			const exact = await run(assigned,who.id,query).expect(200);
			expect(exact.body).toEqual((await run(canonicalAssigned,who.id,query).expect(200)).body);
			expect(Buffer.byteLength(exact.text)).toBeLessThan(48*1024);
		}
		expect(results.filter(item=>item.branch==="indexed")).toHaveLength(4);
		for (const sample of results) {
			expect(sample.rows).toBe(2*(48+initialOwn)); // Full authorized cohort, two native snapshots.
			expect(sample.bytes).toBeLessThan(192*1024);
			expect(sample.elapsedMs).toBeLessThan(1200);
		}
		const wrongAuthority = g03HttpRehearsal(app,db,config,pool,{
			directory:process.env.MADAR_G03_CLUSTER_DIR!+"-not-this-cluster",
			onResult: sample=>results.push(sample),
		});
		const wrongAgent = await loginAgent(wrongAuthority,who.d.email);
		expect((await run(wrongAgent,who.id,phrase)).status).toBe(503);
		expect(results.at(-1)).toMatchObject({branch:"unavailable",rows:0,bytes:0});
		expect((await run(ordinary,adminId,phrase).expect(200)).body).toEqual((await run(canonicalOrdinary,adminId,phrase).expect(200)).body);
		expect(results.at(-1)?.branch).toBe("fallback");

		await pg.query("DROP INDEX "+assignedTaskSearchIndexName);
		await pg.query("CREATE INDEX "+assignedTaskSearchIndexName+" ON entities(position,id)");
		expect((await run(assigned,who.id,phrase).expect(200)).body).toEqual(cold.body);
		expect(results.at(-1)).toMatchObject({branch:"fallback",rows:0,bytes:0});
		await pg.query("DROP INDEX "+assignedTaskSearchIndexName);
		await pg.query(assignedTaskSearchCandidateDDL(true));
		await pg.query(`UPDATE entities SET data=jsonb_set(data::jsonb,'{title}',to_jsonb(repeat('أ',5000)))
			WHERE collection='tasks' AND id='g03-app-000003'`);
		expect((await run(assigned,who.id,phrase)).status).toBe(503);
		expect(results.at(-1)?.branch).toBe("unavailable");
		await pg.query(`UPDATE entities SET data=jsonb_set(data::jsonb,'{title}',to_jsonb('مُتَابَعَةُ الخَبَر'::text))
			WHERE collection='tasks' AND id='g03-app-000003'`);

		async function createOrdinaryTasks(prefix:string) {
			const times:number[]=[];
			for(let n=0;n<4;n++) {
				const id=prefix+n;
				const before=performance.now();
				const res=await ordinary.post("/api/v1/data/sync").set(header).send({ops:[{c:"tasks",id,op:"upsert",
					d:{id, stationId:"gaza", title:"حفظ مهمة أثناء قياس البحث",status:"TODO",priority:"NORMAL"}}]}).expect(200);
				expect(res.body.results[0].ok).toBe(true);
				times.push(performance.now()-before);
			}
			return p95(times);
		}
		// Prime the ordinary writer/worker independently; cold-start is not the matched baseline.
		await createOrdinaryTasks("g03-app-prime-");
		const writeBaseline=await createOrdinaryTasks("g03-app-baseline-");
		hold=deferred(); entered=deferred();
		const pending=run(assigned,who.id,phrase).then(response=>response);
		await entered.promise;
		for (let n=0;n<3;n++) expect((await run(assigned,who.id,phrase)).status).toBe(503);
		const writeSaturated=await createOrdinaryTasks("g03-app-saturated-");
		// Exhaust the real route deadline without freeing the one outstanding read slot too soon.
		expect((await pending).status).toBe(503);
		expect(results.filter(item=>item.branch==="busy")).toHaveLength(3);
		expect(results.at(-1)?.elapsedMs).toBeLessThan(1800);
		expect((await run(assigned,who.id,phrase)).status).toBe(503);
		expect(results.at(-1)?.branch).toBe("busy");
		expect(writeSaturated).toBeLessThan(Math.max(700,3*writeBaseline+50));
		hold.finish(); hold=undefined;
		await new Promise(resolve=>setImmediate(resolve));
		const concurrent = await Promise.all([
			Promise.all(Array.from({length:12},()=>run(assigned,who.id,phrase))),
			createOrdinaryTasks("g03-app-actual-load-"),
		]);
		expect(concurrent[0].some(response=>response.status===200)).toBe(true);
		expect(concurrent[0].every(response=>response.status===200 || response.status===503)).toBe(true);
		expect(concurrent[1]).toBeLessThan(Math.max(700,3*writeBaseline+50));
		await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
			SELECT 'tasks',id,jsonb_build_object('id',id,'stationId','gaza','assigneeId',$1::text,'title','عمل متنوع','status','TODO'),
			 90,400000+g,0,'fixture','fixture' FROM generate_series(1,256) g
			 CROSS JOIN LATERAL (SELECT 'g03-app-owner-heavy-'||g AS id) named`,[who.id]);
		const beyondBudget=await run(assigned,who.id,"اسم بلا أي مطابقة");
		expect(beyondBudget.status).toBe(503);
		expect(beyondBudget.body).toEqual({success:false,code:"REHEARSAL_SEARCH_UNAVAILABLE"});
		expect(results.at(-1)).toMatchObject({branch:"unavailable",rows:257});
		console.log("G03 synthetic HTTP witness",JSON.stringify({
			rowsSeeded:30000,firstPoolMs:Math.round(results[0].elapsedMs),
			warmP95Ms:Math.round(p95(results.slice(1,4).map(item=>item.elapsedMs))),
			resultBytes:Buffer.byteLength(cold.text),rowsPerBothSnapshots:results[0].rows,
			transferBytes:results[0].bytes,writeBaselineP95Ms:Math.round(writeBaseline),writeSaturatedP95Ms:Math.round(writeSaturated),actualLoadWritesP95Ms:Math.round(concurrent[1]),actualLoadAdmitted:concurrent[0].filter(response=>response.status===200).length,
		}));
	} finally {
		hold?.finish();
		await pool.close();
		fixture.close();
		if (db.postgresSchema) await pg.query('DROP SCHEMA IF EXISTS "'+db.postgresSchema+'" CASCADE');
		await pg.end();
		vi.unstubAllEnvs();
	}
},45000);
