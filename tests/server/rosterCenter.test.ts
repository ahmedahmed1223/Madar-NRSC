import { describe, expect, it, vi } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

const route = "/api/v1/roster-center";
const headers = { "X-NRCS-Client": "web" };
const from = "2099-01-05";
const to = "2099-01-11";

describe("Roster center publication", () => {
	it("scopes policy, draft and publication; keeps existing entries and notifies once", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const employeeRow = server.db.getRow("users", "usr-3")!;
			const employee = { ...employeeRow.d, stationId: "gaza" };
			server.db.writeRow(
				"users",
				employeeRow.id,
				employee,
				employeeRow.p,
				null,
			);
			const worker = await loginAgent(server.app, employee.email);
			const scope = {
				stationId: employee.stationId,
				departmentId: employee.departmentId,
			};
			const window = { ...scope, from, to };
			const policy = {
				mode: "flex",
				workingDays: [0, 1, 2, 3, 4],
				restDays: [5, 6],
				minCoverage: 1,
				delegateUserIds: [],
			};
			await worker
				.put(route + "/policy")
				.set(headers)
				.send({ ...scope, policy })
				.expect(403);
			await admin
				.put(route + "/policy")
				.set(headers)
				.send({ ...scope, policy })
				.expect(200);
			const initial = (await admin.get(route).query(window).expect(200)).body;
			expect(initial.policy).toMatchObject(policy);
			expect(initial.draft).toBeNull();
			const shift = (
				assignmentId: string,
				startTime: string,
				endTime: string,
			) => ({
				date: from,
				...scope,
				shift: "MORNING",
				userId: employee.id,
				userName: "forged",
				startTime,
				endTime,
				shiftLabel: "مخصصة",
				assignmentId,
				id: [
					from,
					scope.departmentId,
					"MORNING",
					employee.id,
					assignmentId,
				].join(":"),
			});
			const entries = [
				shift("a", "06:00", "08:00"),
				shift("b", "09:00", "11:00"),
			];
			await admin
				.put(route + "/draft")
				.set(headers)
				.send({ ...window, revision: 0, entries, eventName: "تغطية" })
				.expect(200);
			expect(server.db.getRow("roster", entries[0].id)).toBeNull();
			await admin
				.put(route + "/draft")
				.set(headers)
				.send({ ...window, revision: 0, entries })
				.expect(409);
			await admin
				.post(route + "/publish")
				.set(headers)
				.send({ ...window, revision: 1 })
				.expect(200);
			expect(server.db.getRow("roster", entries[0].id)!.d.userName).toBe(
				employee.fullName,
			);
			expect(server.db.getRow("roster", entries[1].id)).toBeDefined();
			const notifications = server.db
				.listCollection("notifications")
				.filter(
					(n) => n.d.userId === employee.id && n.d.title === "نشر جدول الدوام",
				);
			expect(notifications).toHaveLength(1);
			await admin
				.post(route + "/publish")
				.set(headers)
				.send({ ...window, revision: 1 })
				.expect(409);
			expect(
				server.db
					.listCollection("notifications")
					.filter(
						(n) =>
							n.d.userId === employee.id && n.d.title === "نشر جدول الدوام",
					),
			).toHaveLength(1);
			expect(
				(await admin.get(route).query(window).expect(200)).body.report
					.actualHours,
			).toBeNull();
		} finally {
			server.close();
		}
	});
	it("blocks overlapping drafts and approved leave without changing roster", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const employeeRow = server.db.getRow("users", "usr-3")!;
			const employee = { ...employeeRow.d, stationId: "gaza" };
			server.db.writeRow(
				"users",
				employeeRow.id,
				employee,
				employeeRow.p,
				null,
			);
			const worker = await loginAgent(server.app, employee.email);
			const scope = {
				stationId: employee.stationId,
				departmentId: employee.departmentId,
			};
			const window = { ...scope, from, to };
			const leave = (
				await worker
					.post("/api/v1/roster-leaves")
					.set(headers)
					.send({ from, to: from, type: "ANNUAL" })
					.expect(201)
			).body;
			await admin
				.patch("/api/v1/roster-leaves/" + leave.id)
				.set(headers)
				.send({ action: "APPROVE" })
				.expect(200);
			const entry = {
				date: from,
				...scope,
				shift: "MORNING",
				userId: employee.id,
				userName: employee.fullName,
				startTime: "06:00",
				endTime: "08:00",
				shiftLabel: "مخصصة",
				assignmentId: "a",
				id: [from, scope.departmentId, "MORNING", employee.id, "a"].join(":"),
			};
			await admin
				.put(route + "/draft")
				.set(headers)
				.send({ ...window, revision: 0, entries: [entry] })
				.expect(200);
			const report = (await admin.get(route).query(window).expect(200)).body;
			expect(report.conflicts.some((c: any) => c.kind === "leave")).toBe(true);
			await admin
				.post(route + "/publish")
				.set(headers)
				.send({ ...window, revision: 1 })
				.expect(409);
			expect(server.db.getRow("roster", entry.id)).toBeNull();
		} finally {
			server.close();
		}
	});
	it("allows a departmental delegate to save but not publish, and revokes access immediately", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const employeeRow = server.db.getRow("users", "usr-3")!;
			const employee = { ...employeeRow.d, stationId: "gaza" };
			server.db.writeRow("users", employee.id, employee, employeeRow.p, null);
			const worker = await loginAgent(server.app, employee.email);
			const scope = { departmentId: employee.departmentId, stationId: "gaza" };
			const window = { ...scope, from, to };
			const policy = {
				mode: "assignment",
				workingDays: [0, 1, 2, 3, 4, 5, 6],
				restDays: [],
				minCoverage: 2,
				delegateUserIds: [employee.id],
			};
			await worker.get(route).query(window).expect(403);
			await admin
				.put(route + "/policy")
				.set(headers)
				.send({ ...scope, policy })
				.expect(200);
			expect(
				(await worker.get(route).query(window).expect(200)).body
					.canManagePolicy,
			).toBe(false);
			await worker
				.put(route + "/draft")
				.set(headers)
				.send({ ...window, revision: 0, entries: [] })
				.expect(200);
			await worker
				.post(route + "/publish")
				.set(headers)
				.send({ ...window, revision: 1 })
				.expect(403);
			await admin
				.post(route + "/publish")
				.set(headers)
				.send({ ...window, revision: 1 })
				.expect(409);
			await admin
				.put(route + "/policy")
				.set(headers)
				.send({ ...scope, policy: { ...policy, delegateUserIds: [] } })
				.expect(200);
			await worker.get(route).query(window).expect(403);
		} finally {
			server.close();
		}
	});
	it("requires consent and independent approval before transferring an explicit shift", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const row = server.db.getRow("users", "usr-3")!,
				peerRow = server.db.getRow("users", "usr-2")!;
			const employee = { ...row.d, stationId: "gaza" };
			const peer = {
				...peerRow.d,
				stationId: "gaza",
				departmentId: employee.departmentId,
			};
			server.db.writeRow("users", row.id, employee, row.p, null);
			server.db.writeRow("users", peerRow.id, peer, peerRow.p, null);
			const worker = await loginAgent(server.app, employee.email);
			const target = await loginAgent(server.app, peer.email);
			const scope = { stationId: "gaza", departmentId: employee.departmentId };
			const entry = {
				...scope,
				date: from,
				shift: "MORNING",
				userId: employee.id,
				userName: employee.fullName,
				id: [from, scope.departmentId, "MORNING", employee.id].join(":"),
			};
			server.db.writeRow("roster", entry.id, entry, -10, null);
			const list = (
				await worker
					.get(route + "/swaps")
					.query({ from, to })
					.expect(200)
			).body;
			expect(list.eligibleTargets).toContainEqual({
				id: peer.id,
				name: peer.fullName,
			});
			expect(list.ownEntries.map((e: any) => e.id)).toContain(entry.id);
			const created = (
				await worker
					.post(route + "/swaps")
					.set(headers)
					.send({ sourceEntryId: entry.id, targetUserId: peer.id })
					.expect(201)
			).body;
			const endpoint = route + "/swaps/" + created.id;
			await admin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 1 })
				.expect(403);
			await worker
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(403);
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			expect(server.db.getRow("roster", entry.id)).not.toBeNull();
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(403);
			await admin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(200);
			expect(server.db.getRow("roster", entry.id)).toBeNull();
			expect(
				server.db.getRow(
					"roster",
					[from, scope.departmentId, "MORNING", peer.id].join(":"),
				)!.d.userId,
			).toBe(peer.id);
			await admin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(409);
		} finally {
			server.close();
		}
	});
	it("detects a previous-night assignment added after draft save and does not erase it", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const row = server.db.getRow("users", "usr-3")!;
			const employee = { ...row.d, stationId: "gaza" };
			server.db.writeRow("users", row.id, employee, row.p, null);
			const scope = { stationId: "gaza", departmentId: employee.departmentId },
				window = { ...scope, from, to };
			const entry = {
				...scope,
				date: from,
				shift: "NIGHT",
				userId: employee.id,
				userName: employee.fullName,
				id: [from, scope.departmentId, "NIGHT", employee.id, "a"].join(":"),
				assignmentId: "a",
				startTime: "05:00",
				endTime: "07:00",
				shiftLabel: "فجر",
			};
			await admin
				.put(route + "/draft")
				.set(headers)
				.send({ ...window, revision: 0, entries: [entry] })
				.expect(200);
			const oldDate = "2099-01-04",
				old = {
					...scope,
					date: oldDate,
					shift: "NIGHT",
					userId: employee.id,
					userName: employee.fullName,
					id: [oldDate, scope.departmentId, "NIGHT", employee.id].join(":"),
				};
			server.db.writeRow("roster", old.id, old, -10, null);
			await admin
				.post(route + "/publish")
				.set(headers)
				.send({ ...window, revision: 1 })
				.expect(409);
			expect(server.db.getRow("roster", old.id)!.d).toEqual(old);
			expect(server.db.getRow("roster", entry.id)).toBeNull();
			const result = (await admin.get(route).query(window).expect(200)).body;
			expect(result.conflicts).toContainEqual(
				expect.objectContaining({
					kind: "overlap",
					entryId: entry.id,
					otherEntryId: old.id,
				}),
			);
		} finally {
			server.close();
		}
	});
	it("reciprocally swaps two shifts only after mutual consent and independent approval", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const a = server.db.getRow("users", "usr-3")!,
				b = server.db.getRow("users", "usr-2")!;
			const employee = { ...a.d, stationId: "gaza" },
				peer = { ...b.d, stationId: "gaza", departmentId: a.d.departmentId };
			server.db.writeRow("users", a.id, employee, a.p, null);
			server.db.writeRow("users", b.id, peer, b.p, null);
			const worker = await loginAgent(server.app, employee.email),
				target = await loginAgent(server.app, peer.email);
			const scope = { stationId: "gaza", departmentId: employee.departmentId };
			const first = {
				...scope,
				date: from,
				shift: "NIGHT",
				userId: employee.id,
				userName: employee.fullName,
				id: [from, scope.departmentId, "NIGHT", employee.id].join(":"),
			};
			const second = {
				...scope,
				date: to,
				shift: "EVENING",
				userId: peer.id,
				userName: peer.fullName,
				id: [to, scope.departmentId, "EVENING", peer.id].join(":"),
				notes: "private-note",
			};
			server.db.writeRow("roster", first.id, first, -10, null);
			server.db.writeRow("roster", second.id, second, -11, null);
			const list = (
				await worker
					.get(route + "/swaps")
					.query({ from, to })
					.expect(200)
			).body;
			expect(list.eligibleTargetEntries).toContainEqual(
				expect.objectContaining({ id: second.id, userId: peer.id }),
			);
			expect(JSON.stringify(list.eligibleTargetEntries)).not.toContain(
				"private-note",
			);
			const requested = (
				await worker
					.post(route + "/swaps")
					.set(headers)
					.send({
						sourceEntryId: first.id,
						targetUserId: peer.id,
						targetEntryId: second.id,
					})
					.expect(201)
			).body;
			expect(requested.targetDate).toBe(to);
			const endpoint = route + "/swaps/" + requested.id;
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			const leave = (
				await worker
					.post("/api/v1/roster-leaves")
					.set(headers)
					.send({ from: to, to, type: "ANNUAL" })
					.expect(201)
			).body;
			await admin
				.patch("/api/v1/roster-leaves/" + leave.id)
				.set(headers)
				.send({ action: "APPROVE" })
				.expect(200);
			await admin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(409);
			expect(server.db.getRow("roster", first.id)!.d).toEqual(first);
			expect(server.db.getRow("roster", second.id)!.d).toEqual(second);
		} finally {
			server.close();
		}
	});
	it("publishes a reciprocal exchange atomically and detects changed shift versions", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const a = server.db.getRow("users", "usr-3")!,
				b = server.db.getRow("users", "usr-2")!;
			const employee = { ...a.d, stationId: "gaza" },
				peer = { ...b.d, stationId: "gaza", departmentId: a.d.departmentId };
			server.db.writeRow("users", a.id, employee, a.p, null);
			server.db.writeRow("users", b.id, peer, b.p, null);
			const worker = await loginAgent(server.app, employee.email),
				target = await loginAgent(server.app, peer.email);
			const scope = { stationId: "gaza", departmentId: employee.departmentId };
			const first = {
				...scope,
				date: from,
				shift: "NIGHT",
				userId: employee.id,
				userName: employee.fullName,
				id: [from, scope.departmentId, "NIGHT", employee.id].join(":"),
			};
			const second = {
				...scope,
				date: to,
				shift: "EVENING",
				userId: peer.id,
				userName: peer.fullName,
				id: [to, scope.departmentId, "EVENING", peer.id].join(":"),
			};
			server.db.writeRow("roster", first.id, first, -10, null);
			server.db.writeRow("roster", second.id, second, -11, null);
			const request = {
				sourceEntryId: first.id,
				targetUserId: peer.id,
				targetEntryId: second.id,
			};
			const create = async () =>
				route +
				"/swaps/" +
				(
					await worker
						.post(route + "/swaps")
						.set(headers)
						.send(request)
						.expect(201)
				).body.id;
			const endpoint = await create();
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			server.db.writeRow(
				"roster",
				second.id,
				{ ...second, notes: "updated" },
				-11,
				null,
			);
			await admin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(409);
			expect(server.db.getRow("roster", first.id)!.d).toEqual(first);
			await worker
				.patch(endpoint)
				.set(headers)
				.send({ action: "WITHDRAW", revision: 2 })
				.expect(200);
			const fresh = await create();
			await target
				.patch(fresh)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			const approved = await admin
				.patch(fresh)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(200);
			expect(approved.body.status).toBe("APPROVED");
			expect(server.db.getRow("roster", first.id)).toBeNull();
			expect(server.db.getRow("roster", second.id)).toBeNull();
			expect(
				server.db.getRow(
					"roster",
					[from, scope.departmentId, "NIGHT", peer.id].join(":"),
				)!.d.userId,
			).toBe(peer.id);
			expect(
				server.db.getRow(
					"roster",
					[to, scope.departmentId, "EVENING", employee.id].join(":"),
				)!.d.userId,
			).toBe(employee.id);
		} finally {
			server.close();
		}
	});
  it("applies configured minimum rest to direct and recurring roster writes",async()=>{
    const server=await createTestServer();
    try{
      const admin=await loginAgent(server.app,"admin@akhbar.tv");
      const scope={stationId:"gaza",departmentId:"newsroom"};
      const employee=server.db.getRow("users","usr-3")!;
      server.db.writeRow("users",employee.id,{...employee.d,...scope},employee.p,null);
      const policy={mode:"fixed",workingDays:[0,1,2,3,4,5,6],restDays:[],minCoverage:0,delegateUserIds:[],minRestMinutes:120};
      await admin.put(route+"/policy").set(headers).send({...scope,policy}).expect(200);
      const save=async(c:string,d:any)=>(await admin.post('/api/v1/data/sync').set(headers).send({ops:[{c,op:'upsert',id:d.id,d}]}).expect(200)).body.results[0];
      const shift=(id:string,startTime:string,endTime:string)=>({id:[from,scope.departmentId,"MORNING","usr-3",id].join(":"),date:from,...scope,shift:"MORNING",userId:"usr-3",userName:"Synthetic",assignmentId:id,startTime,endTime,shiftLabel:"مخصصة"});
      expect((await save("roster",shift("a","06:00","08:00"))).ok).toBe(true);
      expect((await save("roster",shift("b","09:00","11:00"))).ok).toBe(false);
      const a={id:"qa-rest-shift-a",kind:"shift",...scope,label:"أولى",start:"06:00",end:"08:00"};
      const b={...a,id:"qa-rest-shift-b",label:"ثانية",start:"09:00",end:"11:00"};
      expect((await save("rosterPlans",a)).ok).toBe(true);
      expect((await save("rosterPlans",b)).ok).toBe(true);
      const plan={id:"qa-rest-plan",kind:"plan",...scope,employeeId:"usr-3",startsOn:from,intervalWeeks:1,slots:[a,b].map(x=>({shiftId:x.id,label:x.label,start:x.start,end:x.end,weekdays:[1]}))};
      expect((await save("rosterPlans",plan)).ok).toBe(false);
    }finally{server.close();}
  });
  it("enforces explicitly configured rest and reports qualified coverage without guessing unknown profiles",async()=>{
    const server=await createTestServer();
    try{
      const admin=await loginAgent(server.app,"admin@akhbar.tv");
      const scope={stationId:"gaza",departmentId:"newsroom"};
      const row=server.db.getRow("users","usr-3")!;
      server.db.writeRow("users","usr-3",{...row.d,...scope},row.p,null);
      const other=server.db.getRow("users","usr-2")!;
      server.db.writeRow("users","usr-2",{...other.d,...scope},other.p,null);
      await admin.put("/api/v1/hr/employees/usr-3").set(headers).send({...scope,revision:0,skills:["تصوير"]}).expect(200);
      const policy={mode:"fixed",workingDays:[0,1,2,3,4,5,6],restDays:[],minCoverage:0,delegateUserIds:[],
        minRestMinutes:120,minCoverageBySkill:[{shiftId:"MORNING",skill:"تصوير",minimum:1},{shiftId:"MORNING",skill:"مونتاج",minimum:1}]};
      await admin.put(route+"/policy").set(headers).send({...scope,policy}).expect(200);
      const shift=(id:string,userId:string,startTime:string,endTime:string)=>({id:[from,scope.departmentId,"MORNING",userId,id].join(":"),date:from,...scope,shift:"MORNING",userId,userName:"Synthetic",assignmentId:id,startTime,endTime,shiftLabel:"مخصصة"});
      const entries=[shift("hr-rest-a","usr-3","06:00","08:00"),shift("hr-rest-b","usr-3","09:00","11:00")];
      await admin.put(route+"/draft").set(headers).send({...scope,from,to,revision:0,entries}).expect(200);
      const invalid=(await admin.get(route).query({...scope,from,to}).expect(200)).body;
      expect(invalid.conflicts).toContainEqual(expect.objectContaining({kind:"rest"}));
      expect(invalid.forecast).toBeNull();
      await admin.post(route+"/publish").set(headers).send({...scope,from,to,revision:1}).expect(409);
      const ready=[shift("hr-skill-a","usr-3","06:00","14:00"),shift("hr-skill-b","usr-2","06:00","14:00")];
      await admin.put(route+"/draft").set(headers).send({...scope,from,to,revision:1,entries:ready}).expect(200);
      const valid=(await admin.get(route).query({...scope,from,to}).expect(200)).body;
      expect(valid.forecast.periodCoverage).toContainEqual(expect.objectContaining({date:from,shiftId:"MORNING",skills:[expect.objectContaining({skill:"تصوير",minimum:1,confirmed:1,status:"met"}),expect.objectContaining({skill:"مونتاج",minimum:1,confirmed:0,possible:1,status:"unknown"})]}));
    }finally{server.close();}
  });
	it("allows a distinct minimum per configured shift period without changing existing policy defaults", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const scope = { stationId: "gaza", departmentId: "newsroom" };
			const policy = {
				mode: "fixed",
				workingDays: [0, 1, 2, 3, 4, 5, 6],
				restDays: [],
				minCoverage: 1,
				minCoverageByShift: { NIGHT: 3 },
				delegateUserIds: [],
			};
			await admin
				.put(route + "/policy")
				.set(headers)
				.send({ ...scope, policy })
				.expect(200);
			const result = (
				await admin
					.get(route)
					.query({ ...scope, from, to })
					.expect(200)
			).body;
			expect(result.periodCoverage).toContainEqual(
				expect.objectContaining({
					date: from,
					shiftId: "NIGHT",
					minimum: 3,
					planned: 0,
					available: 0,
				}),
			);
			expect(result.periodCoverage).toContainEqual(
				expect.objectContaining({ date: from, shiftId: "MORNING", minimum: 1 }),
			);
			await admin
				.put(route + "/policy")
				.set(headers)
				.send({
					...scope,
					policy: { ...policy, minCoverageByShift: { unrecognized: 2 } },
				})
				.expect(400);
		} finally {
			server.close();
		}
	});
	it("never offers or transfers an elapsed or in-progress shift and rechecks the instant at consent and approval", async () => {
		vi.setSystemTime(new Date("2099-01-05T12:00:00Z"));
		const server = await createTestServer();
		try {
			const setting = server.db.getRow("settings", "singleton")!;
			server.db.writeRow(
				"settings",
				"singleton",
				{ ...setting.d, defaultTimezone: "UTC" },
				setting.p,
				null,
			);
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const a = server.db.getRow("users", "usr-3")!,
				b = server.db.getRow("users", "usr-2")!;
			const employee = { ...a.d, stationId: "gaza" },
				peer = { ...b.d, stationId: "gaza", departmentId: a.d.departmentId };
			server.db.writeRow("users", a.id, employee, a.p, null);
			server.db.writeRow("users", b.id, peer, b.p, null);
			const worker = await loginAgent(server.app, employee.email),
				target = await loginAgent(server.app, peer.email);
			const scope = { stationId: "gaza", departmentId: employee.departmentId };
			const entry = (u: any, shift: string, date: string) => ({
				...scope,
				date,
				shift,
				userId: u.id,
				userName: u.fullName,
				id: [date, scope.departmentId, shift, u.id].join(":"),
				notes: "private roster note",
			});
			const old = entry(employee, "MORNING", from),
				oldNight = entry(employee, "NIGHT", "2099-01-04"),
				upcoming = entry(employee, "NIGHT", from),
				peerPast = entry(peer, "MORNING", from),
				peerFuture = entry(peer, "NIGHT", to);
			for (const e of [old, oldNight, upcoming, peerPast, peerFuture])
				server.db.writeRow("roster", e.id, e, -10, null);
			const list = (
				await worker
					.get(route + "/swaps")
					.query({ from: "2099-01-04", to })
					.expect(200)
			).body;
			expect(list.ownEntries.map((r: any) => r.id)).toEqual([upcoming.id]);
			expect(list.eligibleTargetEntries.map((r: any) => r.id)).toEqual([
				peerFuture.id,
			]);
			await worker
				.post(route + "/swaps")
				.set(headers)
				.send({ sourceEntryId: old.id, targetUserId: peer.id })
				.expect(400);
			await worker
				.post(route + "/swaps")
				.set(headers)
				.send({
					sourceEntryId: upcoming.id,
					targetUserId: peer.id,
					targetEntryId: peerPast.id,
				})
				.expect(400);
			const request = (
				await worker
					.post(route + "/swaps")
					.set(headers)
					.send({
						sourceEntryId: upcoming.id,
						targetUserId: peer.id,
						targetEntryId: peerFuture.id,
					})
					.expect(201)
			).body;
			expect(request.sourceShift).toMatchObject({
				date: from,
				start: "22:00",
				end: "06:00",
			});
			expect(request.targetShift).toMatchObject({
				date: to,
				start: "22:00",
				end: "06:00",
			});
			expect(
				JSON.stringify([request.sourceShift, request.targetShift]),
			).not.toContain("private roster note");
			const endpoint = route + "/swaps/" + request.id;
			vi.setSystemTime(new Date("2099-01-05T22:00:00Z"));
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(409);
			vi.setSystemTime(new Date("2099-01-05T13:00:00Z"));
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			vi.setSystemTime(new Date("2099-01-06T01:00:00Z"));
			const refreshedAdmin = await loginAgent(server.app, "admin@akhbar.tv");
			await refreshedAdmin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(409);
			expect(server.db.getRow("roster", upcoming.id)!.d).toEqual(upcoming);
			expect(server.db.getRow("roster", peerFuture.id)!.d).toEqual(peerFuture);
		} finally {
			server.close();
			vi.useRealTimers();
		}
	});
	it("rejects transfer that would silently reactivate an overridden recurring shift", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const a = server.db.getRow("users", "usr-3")!,
				b = server.db.getRow("users", "usr-2")!;
			const employee = { ...a.d, stationId: "gaza" },
				peer = { ...b.d, stationId: "gaza", departmentId: a.d.departmentId };
			server.db.writeRow("users", a.id, employee, a.p, null);
			server.db.writeRow("users", b.id, peer, b.p, null);
			const worker = await loginAgent(server.app, employee.email),
				target = await loginAgent(server.app, peer.email);
			const scope = { stationId: "gaza", departmentId: employee.departmentId };
			const plan = {
				...scope,
				kind: "plan",
				id: "override-plan",
				employeeId: employee.id,
				startsOn: from,
				intervalWeeks: 1,
				slots: [
					{
						shiftId: "recurring",
						label: "متكررة",
						start: "06:00",
						end: "14:00",
						weekdays: [0, 1, 2, 3, 4, 5, 6],
					},
				],
			};
			server.db.writeRow("rosterPlans", plan.id, plan, -10, null);
			const first = {
				...scope,
				date: from,
				shift: "MORNING",
				userId: employee.id,
				userName: employee.fullName,
				id: [from, scope.departmentId, "MORNING", employee.id].join(":"),
				startTime: "08:00",
				endTime: "10:00",
				shiftLabel: "استثناء",
			};
			server.db.writeRow("roster", first.id, first, -10, null);
			const request = (
				await worker
					.post(route + "/swaps")
					.set(headers)
					.send({ sourceEntryId: first.id, targetUserId: peer.id })
					.expect(201)
			).body;
			const endpoint = route + "/swaps/" + request.id;
			await target
				.patch(endpoint)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			await admin
				.patch(endpoint)
				.set(headers)
				.send({ action: "APPROVE", revision: 2 })
				.expect(409);
			expect(server.db.getRow("roster", first.id)!.d).toEqual(first);
			expect(
				server.db.getRow(
					"roster",
					[from, scope.departmentId, "MORNING", peer.id].join(":"),
				),
			).toBeNull();
		} finally {
			server.close();
		}
	});
	it("scopes swap queue notes to managers/participants and notifies only eligible independent managers", async () => {
		const server = await createTestServer();
		try {
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const a = server.db.getRow("users", "usr-3")!,
				b = server.db.getRow("users", "usr-2")!,
				c = server.db.getRow("users", "usr-4")!;
			const employee = { ...a.d, stationId: "gaza" },
				peer = { ...b.d, stationId: "gaza", departmentId: a.d.departmentId },
				delegate = {
					...c.d,
					stationId: "gaza",
					departmentId: a.d.departmentId,
					role: "JOURNALIST",
					customRoleId: undefined,
					customPermissions: ["!roster.manage"],
				};
			for (const [r, u] of [
				[a, employee],
				[b, peer],
				[c, delegate],
			])
				server.db.writeRow("users", r.id, u, r.p, null);
			const worker = await loginAgent(server.app, employee.email),
				target = await loginAgent(server.app, peer.email),
				assistant = await loginAgent(server.app, delegate.email);
			const scope = { stationId: "gaza", departmentId: employee.departmentId };
			await admin
				.put(route + "/policy")
				.set(headers)
				.send({
					...scope,
					policy: {
						mode: "flex",
						workingDays: [0, 1, 2, 3, 4],
						restDays: [5, 6],
						minCoverage: 1,
						delegateUserIds: [delegate.id],
					},
				})
				.expect(200);
			const first = {
				...scope,
				date: from,
				shift: "NIGHT",
				userId: employee.id,
				userName: employee.fullName,
				id: [from, scope.departmentId, "NIGHT", employee.id].join(":"),
			};
			const second = {
				...scope,
				date: to,
				shift: "EVENING",
				userId: peer.id,
				userName: peer.fullName,
				id: [to, scope.departmentId, "EVENING", peer.id].join(":"),
			};
			server.db.writeRow("roster", first.id, first, -10, null);
			server.db.writeRow("roster", second.id, second, -11, null);
			const request = (
				await worker
					.post(route + "/swaps")
					.set(headers)
					.send({
						sourceEntryId: first.id,
						targetUserId: peer.id,
						targetEntryId: second.id,
						note: "swap-private-note",
					})
					.expect(201)
			).body;
			const onlyTarget = { from: to, to };
			expect(
				(
					await target
						.get(route + "/swaps")
						.query(onlyTarget)
						.expect(200)
				).body.rows.map((r: any) => r.id),
			).toContain(request.id);
			expect(
				(
					await admin
						.get(route)
						.query({ ...scope, ...onlyTarget })
						.expect(200)
				).body.swaps.map((r: any) => r.id),
			).toContain(request.id);
			const delegated = (
				await assistant
					.get(route)
					.query({ ...scope, from, to })
					.expect(200)
			).body;
			expect(delegated.canManagePolicy).toBe(false);
			expect(delegated.swaps).toEqual([]);
			expect(JSON.stringify(delegated)).not.toContain("swap-private-note");
			await target
				.patch(route + "/swaps/" + request.id)
				.set(headers)
				.send({ action: "ACCEPT", revision: 1 })
				.expect(200);
			const queue = server.db
				.listCollection("notifications")
				.filter((n) => n.d.title === "طلب تبديل بانتظار الاعتماد");
			expect(queue.some((n) => n.d.userId === "usr-1")).toBe(true);
			expect(
				queue.some(
					(n) =>
						n.d.userId === delegate.id ||
						n.d.userId === employee.id ||
						n.d.userId === peer.id,
				),
			).toBe(false);
		} finally {
			server.close();
		}
	});
});
