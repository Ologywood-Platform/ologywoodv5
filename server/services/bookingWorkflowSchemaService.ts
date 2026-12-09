import { getDb, getPool } from '../db';
import { TRPCError } from '@trpc/server';

export type BookingWorkflowSchemaPool = { execute: (query: string, values?: any[]) => Promise<any> };
export const BOOKING_WORKFLOW_DDL = [
  `CREATE TABLE IF NOT EXISTS booking_workflows (
    id int NOT NULL AUTO_INCREMENT, bookingId int NOT NULL, policyVersion int NOT NULL DEFAULT 1,
    revision int NOT NULL DEFAULT 1, artistUserId int NOT NULL, bookerUserId int NOT NULL,
    candidateVersionId int DEFAULT NULL, effectiveVersionId int DEFAULT NULL,
    createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id), UNIQUE KEY uniq_booking_workflows_booking (bookingId)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS booking_agreement_versions (
    id int NOT NULL AUTO_INCREMENT, bookingId int NOT NULL, versionNumber int NOT NULL,
    parentVersionId int DEFAULT NULL, createdByUserId int NOT NULL, requestId varchar(100) NOT NULL,
    changeReason text NOT NULL, packageJson json NOT NULL, packageHash varchar(64) NOT NULL,
    unsignedHtml longtext NOT NULL, htmlSha256 varchar(64) NOT NULL,
    createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id),
    UNIQUE KEY uniq_booking_agreement_versions_number (bookingId,versionNumber),
    UNIQUE KEY uniq_booking_agreement_versions_request (bookingId,requestId)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS booking_agreement_consents (
    id int NOT NULL AUTO_INCREMENT, bookingId int NOT NULL, versionId int NOT NULL,
    party varchar(16) NOT NULL, kind varchar(16) NOT NULL, actorUserId int NOT NULL,
    packageHash varchar(64) NOT NULL, requestId varchar(100) NOT NULL, payloadHash varchar(64) NOT NULL,
    signatureType varchar(16) DEFAULT NULL, signerName varchar(255) DEFAULT NULL,
    signatureEncrypted longtext DEFAULT NULL, evidenceJson json NOT NULL,
    createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id),
    UNIQUE KEY uniq_booking_agreement_consents_party_kind (versionId,party,kind),
    UNIQUE KEY uniq_booking_agreement_consents_request (bookingId,actorUserId,requestId),
    KEY idx_booking_agreement_consents_booking (bookingId)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS booking_payment_receipts (
    id int NOT NULL AUTO_INCREMENT, bookingId int NOT NULL, versionId int NOT NULL,
    packageHash varchar(64) NOT NULL, provider varchar(32) NOT NULL, accountModeKey varchar(255) NOT NULL,
    providerPaymentId varchar(255) NOT NULL, sessionId varchar(255) NOT NULL,
    payerUserId int NOT NULL, amountMinor bigint NOT NULL, currency varchar(8) NOT NULL,
    paymentType varchar(16) NOT NULL, kind varchar(16) NOT NULL, refundedMinor bigint NOT NULL DEFAULT 0,
    reviewRequired boolean NOT NULL DEFAULT false, reviewReason varchar(255) DEFAULT NULL,
    evidenceJson json NOT NULL, observationHash varchar(64) NOT NULL DEFAULT '',
    createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id),
    UNIQUE KEY uniq_booking_payment_receipts_observation (provider,accountModeKey,providerPaymentId,kind,refundedMinor,observationHash),
    KEY idx_booking_payment_receipts_booking_version (bookingId,versionId)
  ) ENGINE=InnoDB`,
] as const;
const required: Record<string, Record<string, {type: RegExp; nullable?: boolean; json:boolean}>> = {};
// Derive the structural contract from these four statements to prevent DDL/schema drift.
for (const ddl of BOOKING_WORKFLOW_DDL) {
  const table = ddl.match(/EXISTS (\w+)/)![1]; required[table] = {};
  for (const match of ddl.matchAll(/(?:\(|,|\n)\s*(\w+)\s+(int|bigint|varchar\(\d+\)|longtext|text|json|timestamp|boolean)([^,\n]*)/g)) {
    const [, name, type, rest] = match;
    const base = type === 'boolean' ? 'tinyint' : type.replace(/\(.+/, '');
    const escaped = type.replace(/[()]/g, '\\$&');
    required[table][name] = { type: new RegExp(type.startsWith('varchar') ? `^${escaped}$` : `^${base}(?:\\(\\d+\\))?(?: unsigned)?$`, 'i'), nullable: !/NOT NULL/.test(rest), json:type==='json' };
  }
}
const scopes: Record<string,string[][]> = {
  booking_workflows: [['id'],['bookingId']],
  booking_agreement_versions: [['id'],['bookingId','versionNumber'],['bookingId','requestId']],
  booking_agreement_consents: [['id'],['versionId','party','kind'],['bookingId','actorUserId','requestId']],
  booking_payment_receipts: [['id'],['provider','accountModeKey','providerPaymentId','kind','refundedMinor','observationHash']],
};
const rows = (result: any): any[] => Array.isArray(result?.[0]) ? result[0] : [];
export function bookingWorkflowUnavailable(): TRPCError {
  return new TRPCError({code:'INTERNAL_SERVER_ERROR',message:'WORKFLOW_UNAVAILABLE: Booking workflow storage is unavailable. Please retry.'});
}
async function inspect(pool: BookingWorkflowSchemaPool): Promise<void> {
  for (const ddl of BOOKING_WORKFLOW_DDL) await pool.execute(ddl);
  const server=rows(await pool.execute('SELECT VERSION() AS version'));
  const maria=server.length===1&&/mariadb/i.test(String(server[0].version??server[0]['VERSION()']));
  for (const [table, columns] of Object.entries(required)) {
    const present = new Map(rows(await pool.execute(`SHOW COLUMNS FROM \`${table}\``)).map(row => [String(row.Field), row]));
    let createTable:string|undefined;
    for (const [name, contract] of Object.entries(columns)) {
      const column = present.get(name);
      let typeMatches=Boolean(column&&contract.type.test(String(column.Type)));
      if(column&&!typeMatches&&contract.json&&maria&&/^longtext$/i.test(String(column.Type))) {
        if(createTable===undefined) {const ddl=rows(await pool.execute(`SHOW CREATE TABLE \`${table}\``));createTable=String(ddl[0]?.['Create Table']??'');}
        // Alias is safe only when the server enforces exactly json_valid on this column, not a relaxed expression.
        typeMatches=new RegExp('CHECK\\s*\\(\\s*json_valid\\s*\\(\\s*`'+name+'`\\s*\\)\\s*\\)','i').test(createTable);
      }
      if (!column || !typeMatches || (String(column.Null).toUpperCase()==='YES') !== contract.nullable) throw bookingWorkflowUnavailable();
      if (name === 'id' && (!String(column.Extra).includes('auto_increment') || column.Key !== 'PRI')) throw bookingWorkflowUnavailable();
    }
    const indexes = rows(await pool.execute(`SHOW INDEX FROM \`${table}\``));
    const keys = new Map<string, any[]>();
    for (const row of indexes) {
      if (Number(row.Non_unique)!==0 || row.Sub_part != null) continue;
      const parts = keys.get(row.Key_name) ?? []; parts.push(row); keys.set(row.Key_name,parts);
    }
    for (const scope of scopes[table]) if (![...keys.values()].some(parts => parts.sort((a,b)=>Number(a.Seq_in_index)-Number(b.Seq_in_index)).map(part=>part.Column_name).join(',')===scope.join(','))) throw bookingWorkflowUnavailable();
    const engines = rows(await pool.execute('SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',[table]));
    if (engines.length!==1 || String(engines[0].ENGINE).toLowerCase()!=='innodb') throw bookingWorkflowUnavailable();
  }
}
const checked = new WeakMap<BookingWorkflowSchemaPool,Promise<void>>();
/** CREATE-only; callers must await this before opening a transaction. No repair or backfill. */
export async function ensureBookingWorkflowSchema(pool?: BookingWorkflowSchemaPool): Promise<void> {
  if (!pool) { await getDb(); pool = getPool() ?? undefined; }
  if (!pool) throw bookingWorkflowUnavailable();
  let pending = checked.get(pool);
  if (!pending) {
    pending = inspect(pool).catch(() => { checked.delete(pool!); throw bookingWorkflowUnavailable(); });
    checked.set(pool,pending);
  }
  await pending;
}
