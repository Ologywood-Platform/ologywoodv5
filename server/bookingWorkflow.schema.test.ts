import { describe,expect,it,vi } from 'vitest';
vi.mock('./db',()=>({getDb:vi.fn(),getPool:()=>null}));
import {BOOKING_WORKFLOW_DDL,ensureBookingWorkflowSchema} from './services/bookingWorkflowSchemaService';
function fixture(options:{missing?:string;badType?:string;missingIndex?:boolean;engine?:string;maria?:boolean;jsonAlias?:boolean;jsonCheck?:boolean;relaxedCheck?:boolean}={}) {
  const calls:string[]=[];
  const execute=async(sql:string,values:any[]=[])=>{
    calls.push(sql);if(sql.startsWith('CREATE'))return [{},[]];
    if(sql.startsWith('SELECT VERSION'))return [[{version:options.maria?'10.11.14-MariaDB':'8.0.40-MySQL'}],[]];
    if(sql.startsWith('SHOW COLUMNS')){
      const table=sql.match(/`(\w+)`/)![1],ddl=BOOKING_WORKFLOW_DDL.find(d=>d.includes('EXISTS '+table))!;
      const columns=[...ddl.matchAll(/(?:\(|,|\n)\s*(\w+)\s+(int|bigint|varchar\(\d+\)|longtext|text|json|timestamp|boolean)([^,\n]*)/g)].map(([,name,type,rest])=>({Field:name,Type:options.badType===name?'text':options.jsonAlias&&type==='json'?'longtext':type==='boolean'?'tinyint(1)':type,Null:/NOT NULL/.test(rest)?'NO':'YES',Key:name==='id'?'PRI':'',Extra:name==='id'?'auto_increment':''}));
      return [columns.filter(c=>c.Field!==options.missing),[]];
    }
    if(sql.startsWith('SHOW CREATE TABLE')){
      const table=sql.match(/`(\w+)`/)![1],ddl=BOOKING_WORKFLOW_DDL.find(d=>d.includes('EXISTS '+table))!;
      const checks=[...ddl.matchAll(/(\w+) json/g)].map(([,name])=>options.relaxedCheck?`CHECK (json_valid(\`${name}\`) OR 1)`:`CHECK (json_valid(\`${name}\`))`).join(',');
      return [[{'Create Table':options.jsonCheck?checks:''}],[]];
    }
    if(sql.startsWith('SHOW INDEX')){
      const table=sql.match(/`(\w+)`/)![1],ddl=BOOKING_WORKFLOW_DDL.find(d=>d.includes('EXISTS '+table))!;
      const indexes=[{Key_name:'PRIMARY',Column_name:'id',Non_unique:0,Seq_in_index:1,Sub_part:null}];
      if(!options.missingIndex)for(const match of ddl.matchAll(/UNIQUE KEY (\w+) \(([^)]+)\)/g))match[2].split(',').forEach((c,i)=>indexes.push({Key_name:match[1],Column_name:c.trim(),Non_unique:0,Seq_in_index:i+1,Sub_part:null}));
      return [indexes,[]];
    }
    if(sql.includes('information_schema.TABLES'))return [[{ENGINE:options.engine??'InnoDB'}],[]];
    throw new Error('Unexpected SQL '+sql);
  };
  return {execute,calls};
}
describe('workflow additive schema',()=>{
  it('creates exactly four tables and validates without ALTER or historical writes',async()=>{const db=fixture();await ensureBookingWorkflowSchema(db);expect(BOOKING_WORKFLOW_DDL).toHaveLength(4);expect(db.calls.filter(s=>s.startsWith('CREATE'))).toHaveLength(4);expect(db.calls.some(sql=>/^\s*(?:ALTER|INSERT|UPDATE|DELETE|DROP)\b/i.test(sql))).toBe(false);expect(db.calls.join('\n')).not.toMatch(/control|legacyMax/i);});
  it.each([{missing:'candidateVersionId'},{badType:'revision'},{missingIndex:true},{engine:'MyISAM'}])('fails closed for incompatible schema %j',async(options)=>{await expect(ensureBookingWorkflowSchema(fixture(options))).rejects.toThrow('WORKFLOW_UNAVAILABLE');});
  it('deduplicates successful pool installation but retries failed installation',async()=>{const db=fixture();await Promise.all([ensureBookingWorkflowSchema(db),ensureBookingWorkflowSchema(db)]);expect(db.calls.filter(s=>s.startsWith('CREATE'))).toHaveLength(4);const bad=fixture({missingIndex:true});await expect(ensureBookingWorkflowSchema(bad)).rejects.toThrow();await expect(ensureBookingWorkflowSchema(bad)).rejects.toThrow();expect(bad.calls.filter(s=>s.startsWith('CREATE'))).toHaveLength(8);});
  it('accepts verified MariaDB JSON alias only with exact JSON_VALID check for each column',async()=>{await expect(ensureBookingWorkflowSchema(fixture({maria:true,jsonAlias:true,jsonCheck:true}))).resolves.toBeUndefined();});
  it.each([{maria:true,jsonAlias:true},{maria:false,jsonAlias:true,jsonCheck:true},{maria:true,jsonAlias:true,jsonCheck:true,relaxedCheck:true}])('rejects unconstrained or relaxed JSON aliases %j',async(options)=>{await expect(ensureBookingWorkflowSchema(fixture(options))).rejects.toThrow('WORKFLOW_UNAVAILABLE');});
});
