import { expect, it } from 'vitest';
import { NewsroomDatabase } from '../../src/server/db';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { POSTGRES_MIGRATIONS } from '../../src/server/postgres/schema';
import { compilePostgresStatement } from '../../src/server/postgres/statements';

it('compiles the actual scoped read predicates for migrated PostgreSQL JSONB payloads', () => {
  // Normal server startup applies every migration before serving reads;
  // schema 7 stores TEXT, but the performance migration converts it to JSONB.
  expect(POSTGRES_MIGRATIONS.some(sql =>
    sql.includes('ALTER TABLE entities ALTER COLUMN data TYPE JSONB USING data::jsonb'))).toBe(true);
  const captured: {text:string; values:unknown[]}[] = [];
  // Exercise NewsroomDatabase's real query methods, using a statement-only
  // adapter rather than connecting to any database. The full PG fixture also
  // executes these reads, independently, in database-compatibility.
  const connection = Object.create(PostgresDatabase.prototype);
  connection.prepare = (sql: string) => {
    const statement = compilePostgresStatement(sql);
    return { all: (...values:unknown[]) => {
      captured.push({text:statement.text,values:statement.bind(values)});
      return [];
    }};
  };
  const db: NewsroomDatabase = Object.assign(Object.create(NewsroomDatabase.prototype),{
    connection, maintenance:{checkConnection:()=>{}}, decodeEntityRow:(row:unknown)=>row,
  });
  db.listCollection('tasks',{stationId:'b',employeeId:'employee',limit:7});
  db.listCollectionPageAfter('news',{position:4,id:'last'},401,{candidateStations:['b','g'],employeeId:'employee'});
  expect(captured[0].values).toEqual(['tasks','b','employee',7]);
  expect(captured[0].text).toContain("jsonb_typeof(data -> 'stationId') = 'string'");
  expect(captured[0].text).toContain("jsonb_typeof(data -> 'employeeId') = 'string'");
  expect(captured[0].text).not.toMatch(/INDEXED BY|json_extract|json_type\(/);
  expect(captured[1].values).toEqual(['news','b','g','b','g','employee',4,4,'last',401]);
  expect(captured[1].text).toContain("jsonb_typeof(data -> 'stationId') NOT IN ('string', 'null')");
  expect(captured[1].text).toContain("jsonb_typeof(data -> 'ownerStationId') NOT IN ('string', 'null')");
  expect(captured[1].text).toContain("jsonb_typeof(data -> 'employeeId') = 'string'");
  expect(captured[1].text).toContain('position > $7 OR (position = $8 AND id > $9)');
  expect(captured[1].text).not.toMatch(/INDEXED BY|json_extract|json_type\(/);
});
