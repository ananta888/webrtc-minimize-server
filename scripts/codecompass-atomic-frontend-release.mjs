/** Static-only release. Keep all existing assets so open clients are unaffected.
 * Expected digests fence external changes; the only active replacement is index.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const exactTextFiles = new Set(["assets/machine-audio.worklet.js","assets/vosk-audio.worklet.js","assets/vosk-worker.LICENSE.txt"]);
const lineNormalized = bytes => bytes.toString("utf8").replace(/\r\n/g,"\n");
const regular = p => { const s=fs.lstatSync(p); if(!s.isFile()||s.isSymbolicLink())throw Error("Not a regular file: "+p); };
const within = (parent,child) => child.startsWith(parent+path.sep);
function walk(dir,base=dir) {
  const out=[];
  for(const name of fs.readdirSync(dir).sort()){
    const p=path.join(dir,name),s=fs.lstatSync(p);
    if(s.isSymbolicLink())throw Error("Stage symlink");
    if(s.isDirectory())out.push(...walk(p,base));
    else if(s.isFile())out.push(path.relative(base,p).split(path.sep).join("/"));
    else throw Error("Unexpected stage file");
  }
  return out;
}
function checkedPath(root,rel) {
  const p=path.join(root,rel);
  if(!within(root,p))throw Error("Path outside release root");
  const parts=rel.split("/");
  let current=root;
  for(const name of parts.slice(0,-1)){
    current=path.join(current,name);
    if(fs.existsSync(current)&&!fs.lstatSync(current).isDirectory())throw Error("Unsafe directory");
  }
  return p;
}
function roots(live,stage,backup) {
  const a=fs.realpathSync(live),b=fs.realpathSync(stage),c=path.resolve(backup);
  if(a===b||within(a,b)||within(b,a)||within(a,c)||within(b,c))throw Error("Release roots overlap");
  if(fs.realpathSync(path.dirname(c))!==path.dirname(c))throw Error("Unsafe backup directory");
  return {a,b,c};
}
export function planRelease({live,stage,backup,previous,candidate}) {
  const {a,b,c}=roots(live,stage,backup);
  const old=path.join(a,"index.html"),next=path.join(b,"index.html");
  regular(old);regular(next);
  if(sha(fs.readFileSync(old))!==previous||sha(fs.readFileSync(next))!==candidate)throw Error("Index digest mismatch");
  if(fs.existsSync(c))throw Error("Backup already exists");
  const add=[],retain=[];
  for(const rel of walk(b)){
    if(rel==="index.html")continue;
    const source=checkedPath(b,rel),dest=checkedPath(a,rel);
    if(fs.existsSync(dest)){
      regular(dest);
      const x=fs.readFileSync(source),y=fs.readFileSync(dest);
      if(!x.equals(y)&&!(exactTextFiles.has(rel)&&lineNormalized(x)===lineNormalized(y)))throw Error("Existing asset collision: "+rel);
      retain.push(rel);
    }else{
      if(!/^[A-Za-z0-9_-]+-[A-Z0-9]{8}\.(?:js|css)$/.test(rel))throw Error("Unexpected new unversioned asset: "+rel);
      add.push(rel);
    }
  }
  for(const ref of fs.readFileSync(next,"utf8").matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)){
    const rel=ref[1].replace(/^\.\//,"");
    if(!walk(b).includes(rel)&&!retain.includes(rel))throw Error("Missing browser asset: "+rel);
  }
  return {a,b,c,old,next,add,retain};
}
function replaceIndex(dir,bytes){
  const temp=path.join(dir,".index-release-"+randomUUID()+".tmp");
  fs.writeFileSync(temp,bytes,{flag:"wx",mode:0o644});
  const fd=fs.openSync(temp,"r");try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  fs.renameSync(temp,path.join(dir,"index.html"));
}
export function applyRelease(options){
  const p=planRelease(options);
  for(const rel of p.add){
    fs.copyFileSync(checkedPath(p.b,rel),checkedPath(p.a,rel),fs.constants.COPYFILE_EXCL);
  }
  const bytes=fs.readFileSync(p.old),next=fs.readFileSync(p.next);
  if(sha(bytes)!==options.previous||sha(next)!==options.candidate)throw Error("Index changed before activation");
  fs.writeFileSync(p.c,bytes,{flag:"wx",mode:0o640});
  replaceIndex(p.a,next);
  return {added:p.add.length,retained:p.retain.length,active:sha(fs.readFileSync(p.old)),backup:sha(fs.readFileSync(p.c))};
}
export function rollbackRelease({live,backup,previous,candidate}) {
  const root=fs.realpathSync(live),file=path.resolve(backup),index=path.join(root,"index.html");
  if(within(root,file))throw Error("Backup must be outside public root");
  regular(file);regular(index);
  const old=fs.readFileSync(file);
  if(sha(old)!==previous||sha(fs.readFileSync(index))!==candidate)throw Error("Rollback index digest mismatch");
  replaceIndex(root,old);
  return {active:sha(fs.readFileSync(index)),retainedAssets:true};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [action,live,stage,backup,previous,candidate]=process.argv.slice(2);
  if(!["plan","apply","rollback"].includes(action)||!live||!stage||!backup||!/^[a-f0-9]{64}$/.test(previous||"")||!/^[a-f0-9]{64}$/.test(candidate||""))throw Error("Usage: plan|apply|rollback live stage backup oldSha newSha");
  const options={live,stage,backup,previous,candidate};
  if(action==="plan"){const r=planRelease(options);console.log(JSON.stringify({added:r.add.length,retained:r.retain.length,previous,candidate}));}
  else console.log(JSON.stringify(action==="apply"?applyRelease(options):rollbackRelease(options)));
}
