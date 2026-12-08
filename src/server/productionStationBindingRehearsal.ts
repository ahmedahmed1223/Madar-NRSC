import type { AuthContext } from "./auth";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { canRead, stationBindingVisible } from "./policy";
import { SyncReject } from "./syncStampers";

type Kind = "programs" | "episodes";
type Binding = { version: 1; stationId: string; parentId?: string };
type Lookup = Pick<NewsroomDatabase,"getMeta"|"getRow">;
const armed = new WeakSet<NewsroomDatabase>();
const unavailable = () => new SyncReject("FORBIDDEN","مرجع المحطة أو البرنامج غير متاح");
const noRebind = () => new SyncReject("FORBIDDEN","لا يمكن تغيير ارتباط محطة الإنتاج بهذا المسار");
const key = (collection:Kind,id:string) => "production_station_binding_rehearsal:v1:"+collection+":"+id;
const recordId = (value:unknown):value is string => typeof value==="string" && ENTITY_ID_PATTERN.test(value) && value!=="." && value!=="..";
const stationIdValid = (value:unknown):value is string => typeof value==="string" && /^[A-Za-z0-9_-]{1,40}$/.test(value);

/** This adapter is a local, in-process SQLite rehearsal. No config, route, UI, or production toggle. */
export function armProductionStationBindingRehearsal(db: NewsroomDatabase) {
	if(process.env.NODE_ENV!=="test" || db.engine!=="sqlite") throw new Error("Isolated SQLite rehearsal only");
	armed.add(db);
	return () => armed.delete(db);
}

export function isProductionStationBindingRehearsal(db:NewsroomDatabase,collection:string): collection is Kind {
	return (collection==="programs" || collection==="episodes") && armed.has(db);
}

function load(db:Lookup,collection:Kind,id:string): Binding|null {
	const raw=db.getMeta(key(collection,id));
	if(raw===null) return null;
	let value: Binding;
	try { value=JSON.parse(raw); } catch { throw unavailable(); }
	if(!value || value.version!==1 || !stationIdValid(value.stationId) ||
		(collection==="episodes" ? !recordId(value.parentId) : "parentId" in value)) throw unavailable();
	return value;
}

function allowedAt(db:Lookup,auth:AuthContext,stationId:string) {
	const settings=db.getRow("settings","singleton")?.d;
	const exact=Array.isArray(settings?.stations) && settings.stations.filter((row:{id?:unknown})=>row?.id===stationId).length===1;
	return exact && stationBindingVisible(auth,stationId,settings) && moduleAllowed(auth,"programmes",stationId);
}

export function checkProductionStationWrite(db:Lookup,auth:AuthContext,collection:Kind,id:string,before:Record<string,unknown>|null) {
	const binding=load(db,collection,id);
	if(!binding) return;
	// A purged ID cannot be used to revive the old authority token.
	if(!before || !allowedAt(db,auth,binding.stationId)) throw unavailable();
	if(collection==="episodes" && before.programId!==binding.parentId) throw unavailable();
}

export function prepareProductionStationCreate(
	db:Lookup,auth:AuthContext,collection:Kind,id:string,before:Record<string,unknown>|null,change:Record<string,unknown>,
): {row:Record<string,unknown>; binding?:Binding} {
	if(Object.hasOwn(change,"productionStationBinding")) throw noRebind();
	const requested=Object.hasOwn(change,"initialStationId");
	const {initialStationId: selection,...row}=change;
	if(before) {
		if(requested) throw noRebind();
		const binding=load(db,collection,id);
		if(binding && (row.stationId!==before.stationId || row.ownerStationId!==before.ownerStationId ||
			(collection==="episodes" && row.programId!==binding.parentId))) throw noRebind();
		return {row};
	}
	if(collection==="programs") {
		if(!requested) return {row};
		if(!recordId(id) || !stationIdValid(selection) || row.deletedAt ||
			Object.hasOwn(row,"stationId") || Object.hasOwn(row,"ownerStationId") ||
			!auth.can("system.settings") || !auth.can("programs.manage") || !allowedAt(db,auth,selection)) throw unavailable();
		return {row,binding:{version:1,stationId:selection}};
	}
	if(requested) throw noRebind();
	if(!recordId(row.programId)) return {row};
	const parent=load(db,"programs",row.programId);
	if(!parent) return {row}; // Legacy/unbound is not silently adopted.
	const program=db.getRow("programs",row.programId)?.d;
	const lookup=(c:Parameters<NewsroomDatabase["getRow"]>[0],target:string)=>db.getRow(c,target)?.d;
	if(!recordId(id) || row.deletedAt || Object.hasOwn(row,"stationId") || Object.hasOwn(row,"ownerStationId") ||
		!program || program.id!==row.programId || program.deletedAt || program.status!=="ACTIVE" ||
		!canRead(auth,"programs",program,lookup) || !allowedAt(db,auth,parent.stationId)) throw unavailable();
	return {row,binding:{version:1,stationId:parent.stationId,parentId:row.programId}};
}

/** The canonical sync caller invokes this only immediately after writeRow in the same transaction. */
export function persistProductionStationBinding(db:NewsroomDatabase,collection:Kind,id:string,binding:Binding) {
	db.setMeta(key(collection,id),JSON.stringify(binding));
}

/** Future consumers must also reauthorize canonical source and station, and check the bound parent. */
export function rehearsalProductionStationBinding(db:NewsroomDatabase,collection:Kind,id:string) {
	return isProductionStationBindingRehearsal(db,collection) ? load(db,collection,id) : null;
}
