import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {normalizeAgentPublicKey} from "./media-agent-enrollment-store.js";

export const SECOND_BRAIN_WIRE_MAX_BYTES=64*1024*1024;
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const ROOM=/^room-[a-f0-9]{18}$/;
const ID=/^[A-Za-z0-9_-]{22}$/;
const AGENTS=new Set(["Ananta","Infinity","Luna"]);
const digest=x=>crypto.createHash("sha256").update(x).digest("base64url");
const randomToken=()=>crypto.randomBytes(32).toString("base64url");
const strict=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const assert=(ok,code="second_brain_invalid_request",status=400)=>{if(!ok)throw new SecondBrainRelayError(code,status)};
export class SecondBrainRelayError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
function key(value){try{return normalizeAgentPublicKey(value)}catch{throw new SecondBrainRelayError("second_brain_invalid_key")}}
function receipt(value){
  assert(strict(value,["spki"])&&typeof value.spki==="string"&&value.spki.length<=256&&/^[A-Za-z0-9+/]+={0,2}$/.test(value.spki),"second_brain_invalid_receipt_key");
  try{const parsed=crypto.createPublicKey({key:Buffer.from(value.spki,"base64"),format:"der",type:"spki"});assert(parsed.asymmetricKeyType==="ec"&&parsed.asymmetricKeyDetails.namedCurve==="prime256v1","second_brain_invalid_receipt_key")}
  catch{throw new SecondBrainRelayError("second_brain_invalid_receipt_key")}
  return {spki:value.spki};
}
function cipher(iv,ciphertext){
  assert(typeof iv==="string"&&/^[A-Za-z0-9_-]{16}$/.test(iv)&&Buffer.from(iv,"base64url").length===12);
  assert(typeof ciphertext==="string"&&ciphertext.length>=22&&ciphertext.length<=SECOND_BRAIN_WIRE_MAX_BYTES-2048&&/^[A-Za-z0-9_-]+$/.test(ciphertext)&&ciphertext.length%4!==1);
  return {iv,ciphertext};
}
/** Persistent metadata only: no request or response content on disk. */
export class SecondBrainRelay{
  #db;#owner;#jobs=new Map();#online=new Map();#uploads=new Set();#timer;#maxJobs;#now;
  constructor({filename=":memory:",isPrivateOwner,now=()=>Date.now(),maxJobs=2}={}){
    assert(typeof isPrivateOwner==="function","second_brain_owner_check_required",500);
    this.#owner=isPrivateOwner;this.#maxJobs=maxJobs;this.#now=now;
    if(filename!==":memory:")fs.mkdirSync(path.dirname(path.resolve(filename)),{recursive:true});
    this.#db=new DatabaseSync(filename);
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sb_bindings(
        room_id TEXT PRIMARY KEY, principal TEXT NOT NULL, bridge_id TEXT NOT NULL UNIQUE,
        credential_hash TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, receipt_key TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sb_enrollments(
        room_id TEXT PRIMARY KEY, principal TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sb_replay(
        room_id TEXT NOT NULL, request_id TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(room_id,request_id));
      CREATE TABLE IF NOT EXISTS sb_agents(
        principal TEXT NOT NULL, role TEXT NOT NULL, room_id TEXT NOT NULL, PRIMARY KEY(principal,role));
      CREATE TABLE IF NOT EXISTS sb_native_managed_rooms(
        room_id TEXT PRIMARY KEY, principal TEXT NOT NULL);`);
    this.#timer=setInterval(()=>this.prune(),5000);this.#timer.unref?.();
  }
  #checkRoom(room,principal){
    assert(ROOM.test(room||"")&&typeof principal==="string"&&principal&&this.#owner(room,principal),"second_brain_owner_required",403);
  }
  #binding(room){return this.#db.prepare("SELECT * FROM sb_bindings WHERE room_id=?").get(room)}
  #authBridge(secret){
    assert(TOKEN.test(secret||""),"second_brain_bridge_unauthorized",401);
    const row=this.#db.prepare("SELECT * FROM sb_bindings WHERE credential_hash=?").get(digest(secret));
    assert(row,"second_brain_bridge_unauthorized",401);
    if(!this.#owner(row.room_id,row.principal)){this.revokeRoom(row.room_id);throw new SecondBrainRelayError("second_brain_owner_required",403)}
    this.#online.set(row.bridge_id,this.#now());
    return row;
  }
  prune(){
    const now=this.#now();
    for(const [id,job] of this.#jobs)if(job.expiresAt<=now||!this.#owner(job.room,job.principal))this.#jobs.delete(id);
    for(const [id,last] of this.#online)if(last<now-60_000)this.#online.delete(id);
    this.#db.prepare("DELETE FROM sb_enrollments WHERE expires_at<=?").run(now);
    this.#db.prepare("DELETE FROM sb_replay WHERE expires_at<=?").run(now);
  }
  connection(room,principal){
    this.#checkRoom(room,principal);this.prune();
    const row=this.#binding(room);
    const scope=digest(JSON.stringify([principal,room]));
    const names=this.#db.prepare("SELECT role FROM sb_agents WHERE room_id=? AND principal=? ORDER BY role").all(room,principal).map(x=>x.role);
    if(!row)return {connected:false,online:false,scope,agents:[]};
    const online=(this.#online.get(row.bridge_id)??-Infinity)>=this.#now()-20_000;
    return {scope,connected:true,online,agents:names.map(role=>({role,state:online?"framework-online":"assigned"})),bridgeId:row.bridge_id,
      publicKey:JSON.parse(row.public_key),receiptKey:JSON.parse(row.receipt_key)};
  }
  enrollment(room,principal){
    this.#checkRoom(room,principal);this.prune();
    assert(!this.#binding(room),"second_brain_disconnect_first",409);
    const previous=this.#db.prepare("SELECT created_at FROM sb_enrollments WHERE room_id=?").get(room);
    assert(!previous||previous.created_at<=this.#now()-1000,"second_brain_enrollment_rate_limited",429);
    const active=this.#db.prepare("SELECT COUNT(*) AS count FROM sb_bindings WHERE principal=?").get(principal).count;
    assert(active<5,"second_brain_bridge_limit",429);
    const code=randomToken(),expiresAt=this.#now()+600_000;
    this.#db.prepare("INSERT OR REPLACE INTO sb_enrollments VALUES (?,?,?,?,?)").run(room,principal,digest(code),expiresAt,this.#now());
    return {code,expiresAt};
  }
  enrollBridge(input){
    assert(strict(input,["code","publicKey","receiptKey"])&&TOKEN.test(input.code||""));
    const publicKey=key(input.publicKey),receiptKey=receipt(input.receiptKey);
    this.prune();
    const row=this.#db.prepare("SELECT * FROM sb_enrollments WHERE code_hash=? AND expires_at>?").get(digest(input.code),this.#now());
    assert(row,"second_brain_enrollment_invalid",403);
    this.#checkRoom(row.room_id,row.principal);
    assert(!this.#binding(row.room_id),"second_brain_disconnect_first",409);
    const active=this.#db.prepare("SELECT COUNT(*) AS count FROM sb_bindings WHERE principal=?").get(row.principal).count;
    assert(active<5,"second_brain_bridge_limit",429);
    const credential=randomToken(),bridgeId=crypto.randomBytes(16).toString("base64url");
    this.#db.exec("BEGIN IMMEDIATE");
    try{
      this.#db.prepare("INSERT INTO sb_bindings VALUES (?,?,?,?,?,?,?)").run(row.room_id,row.principal,bridgeId,digest(credential),JSON.stringify(publicKey),JSON.stringify(receiptKey),this.#now());
      this.#db.prepare("DELETE FROM sb_enrollments WHERE room_id=?").run(row.room_id);
      this.#db.exec("COMMIT");
    }catch(error){this.#db.exec("ROLLBACK");throw error}
    this.#online.set(bridgeId,this.#now());
    return {bridgeId,roomId:row.room_id,credential};
  }
  beginUpload(room,principal){
    this.#checkRoom(room,principal);this.prune();
    assert(!this.#uploads.has(room)&&this.#uploads.size<this.#maxJobs,"second_brain_busy",429);
    this.#uploads.add(room);
    return ()=>this.#uploads.delete(room);
  }
  beginBridgeUpload(secret){
    const row=this.#authBridge(secret);return this.beginUpload(row.room_id,row.principal);
  }
  submit(room,principal,input){
    this.#checkRoom(room,principal);this.prune();
    assert(strict(input,["id","senderKey","iv","ciphertext"])&&ID.test(input.id||""));
    const senderKey=key(input.senderKey),encrypted=cipher(input.iv,input.ciphertext);
    const binding=this.#binding(room);assert(binding,"second_brain_not_connected",409);
    assert((this.#online.get(binding.bridge_id)??-Infinity)>=this.#now()-20_000,"second_brain_bridge_offline",503);
    assert(![...this.#jobs.values()].some(j=>j.room===room)&&this.#jobs.size<this.#maxJobs,"second_brain_busy",429);
    const jobKey=room+"|"+input.id;
    assert(!this.#db.prepare("SELECT 1 FROM sb_replay WHERE room_id=? AND request_id=?").get(room,input.id),"second_brain_request_replayed",409);
    this.#db.prepare("INSERT INTO sb_replay VALUES (?,?,?)").run(room,input.id,this.#now()+86_400_000);
    const expiresAt=this.#now()+960_000;
    this.#jobs.set(jobKey,{id:input.id,room,principal,bridgeId:binding.bridge_id,senderKey,...encrypted,state:"pending",expiresAt});
    return {id:input.id,state:"pending",expiresAt};
  }
  authorizeBridge(secret){this.#authBridge(secret);}
  poll(secret){
    this.prune();const row=this.#authBridge(secret);
    const job=[...this.#jobs.values()].find(j=>j.bridgeId===row.bridge_id&&j.state==="pending");
    if(!job)return {request:null};
    const request={id:job.id,roomId:job.room,senderKey:job.senderKey,iv:job.iv,ciphertext:job.ciphertext};
    job.state="delivered";delete job.senderKey;delete job.iv;delete job.ciphertext;
    return {request};
  }
  result(secret,input){
    this.prune();const row=this.#authBridge(secret);
    assert(strict(input,["id","iv","ciphertext"])&&ID.test(input.id||""));
    const job=this.#jobs.get(row.room_id+"|"+input.id);
    assert(job&&job.bridgeId===row.bridge_id&&job.state==="delivered","second_brain_request_missing",404);
    Object.assign(job,cipher(input.iv,input.ciphertext),{state:"ready"});
    return {accepted:true};
  }
  request(room,principal,id){
    this.#checkRoom(room,principal);this.prune();
    assert(ID.test(id||""));
    const job=this.#jobs.get(room+"|"+id);
    assert(job&&job.principal===principal,"second_brain_request_missing",404);
    if(job.state!=="ready")return {state:job.state};
    return {state:"ready",iv:job.iv,ciphertext:job.ciphertext};
  }
  acknowledge(room,principal,id){
    this.#checkRoom(room,principal);
    const job=this.#jobs.get(room+"|"+id);
    assert(job&&job.principal===principal&&job.state==="ready","second_brain_request_missing",404);
    this.#jobs.delete(room+"|"+id);return {accepted:true};
  }
  cancel(room,principal,id){
    this.#checkRoom(room,principal);
    const job=this.#jobs.get(room+"|"+id);
    assert(job&&job.principal===principal,"second_brain_request_missing",404);
    this.#jobs.delete(room+"|"+id);return {accepted:true};
  }
  agents(principal){
    assert(typeof principal==="string"&&principal,"second_brain_owner_required",403);
    const links={};
    for(const row of this.#db.prepare("SELECT role,room_id FROM sb_agents WHERE principal=? ORDER BY role").all(principal)){
      if(AGENTS.has(row.role)&&this.#owner(row.room_id,principal))links[row.role]=row.room_id;
    }
    return {links};
  }
  #releaseUnusedNative(room,principal){
    const managed=this.#db.prepare("SELECT 1 FROM sb_native_managed_rooms WHERE room_id=? AND principal=?").get(room,principal);
    const remaining=this.#db.prepare("SELECT COUNT(*) AS count FROM sb_agents WHERE room_id=? AND principal=?").get(room,principal).count;
    if(managed&&!remaining){this.revokeRoom(room);return true;}
    return false;
  }
  updateAgent(room,principal,input){
    this.#checkRoom(room,principal);
    assert(input&&typeof input==="object"&&!Array.isArray(input)&&AGENTS.has(input.role));
    assert(input.action==="link"?strict(input,["role","action","managed"])&&typeof input.managed==="boolean":input.action==="unlink"&&strict(input,["role","action"]));
    const previous=this.#db.prepare("SELECT room_id FROM sb_agents WHERE principal=? AND role=?").get(principal,input.role)?.room_id;
    if(input.action==="link"){
      assert(this.#binding(room),"second_brain_not_connected",409);
      this.#db.prepare("INSERT INTO sb_agents VALUES(?,?,?) ON CONFLICT(principal,role) DO UPDATE SET room_id=excluded.room_id").run(principal,input.role,room);
      if(input.managed)this.#db.prepare("INSERT OR IGNORE INTO sb_native_managed_rooms VALUES(?,?)").run(room,principal);
    }else{
      assert(previous===room,"second_brain_agent_not_linked",404);
      this.#db.prepare("DELETE FROM sb_agents WHERE principal=? AND role=? AND room_id=?").run(principal,input.role,room);
    }
    let releasedRoom=null;
    if(previous&&(input.action==="unlink"||previous!==room)&&this.#releaseUnusedNative(previous,principal))releasedRoom=previous;
    return {...this.agents(principal),releasedRoom};
  }
  revoke(room,principal){this.#checkRoom(room,principal);this.revokeRoom(room);return {connected:false}}
  revokeRoom(room){
    const row=this.#binding(room);
    if(row)this.#online.delete(row.bridge_id);
    this.#db.prepare("DELETE FROM sb_bindings WHERE room_id=?").run(room);
    this.#db.prepare("DELETE FROM sb_enrollments WHERE room_id=?").run(room);
    this.#db.prepare("DELETE FROM sb_agents WHERE room_id=?").run(room);
    this.#db.prepare("DELETE FROM sb_native_managed_rooms WHERE room_id=?").run(room);
    for(const [id,job] of this.#jobs)if(job.room===room)this.#jobs.delete(id);
  }
  close(){clearInterval(this.#timer);this.#jobs.clear();this.#online.clear();this.#uploads.clear();this.#db.close()}
}
