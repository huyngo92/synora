'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const PORTS=Object.freeze({api:7733,web:7734,db:7735,master:7736,mobile:7737});
function realDir(p){
 const s=fs.lstatSync(p);
 if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(p)!==p)throw Error('Unsafe Studio project directory: '+p);
 return p;
}
function childDir(parent,name){
 realDir(parent);
 const p=path.join(parent,name);
 try{fs.mkdirSync(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 return realDir(p);
}
function sourceRoot(packageDir){
 try{
  const pkg=fs.realpathSync(packageDir),candidate=path.dirname(path.dirname(pkg));
  if(path.dirname(pkg)!==path.join(candidate,'packages'))return;
  const m=JSON.parse(fs.readFileSync(path.join(candidate,'package.json'),'utf8'));
  if(m.name==='synora-workspace'&&m.private===true&&Array.isArray(m.workspaces)&&m.workspaces.includes('packages/*'))return realDir(candidate);
 }catch{}
}
function workspaceRoot(packageDir){
 // An explicit override is solely a dedicated directory for local sample workspaces.
 // It must already exist; do not create an arbitrary absolute parent path.
 if(process.env.SYNORA_STUDIO_WORKSPACE_ROOT){
  const p=path.resolve(process.env.SYNORA_STUDIO_WORKSPACE_ROOT);
  return realDir(p);
 }
 const source=sourceRoot(packageDir);
 if(source)return childDir(childDir(source,'.local'),'studio-projects');
 const home=fs.realpathSync(os.homedir());
 return childDir(childDir(home,'.synora'),'studio-projects');
}
const fixtures={
 api:{
  'automation/demo/bruno.json':JSON.stringify({version:'1',name:'Starter API collection',type:'collection',ignore:['node_modules','.git']},null,2)+'\n',
  'automation/demo/fixture.bru':'meta {\n  name: Demo request\n  type: http\n  seq: 1\n}\nget {\n  url: http://127.0.0.1:1/fixture\n  body: none\n  auth: none\n}\n'
 },
 web:{
  'flows/example.yml':'appId: browser\nname: Starter browser flow\n---\n- openLink: "data:text/html,<h1>Fixture ready</h1>"\n- assertVisible: Fixture ready\n',
  'flows/suites/demo.yml':'name: Starter Web suite\nowner: qa.demo\nenv: [synthetic]\ngroups:\n  - name: Example\n    flows:\n      - ../example.yml\n'
 },
 db:{'synora.db.json':'{"connections":{}}\n'},
 master:{
  'synora.master.json':JSON.stringify({tools:{api:{endpoint:'http://127.0.0.1:7733'},web:{endpoint:'http://127.0.0.1:7734'},database:{endpoint:'http://127.0.0.1:7735'},mobile:{endpoint:'http://127.0.0.1:7737'}},httpOrigins:[],allowSchedules:false},null,2)+'\n',
  'scenarios/demo.yml':'name: Starter orchestration\nenv: [synthetic]\nsteps:\n  - id: pause\n    tool: wait\n    with:\n      seconds: 0\n'
 },
 mobile:{
  'flows/example.yml':'version: 1\nid: example\nname: Starter screen\n---\n- assertVisible:\n    accessibilityId: example-label\n',
  'configs/environments.local.yml':'version: 1\nenvironments:\n  synthetic: {}\n',
  // No device profile: a consumer must explicitly configure an approved test device.
  'configs/devices.local.yml':'version: 1\ndevices: {}\n'
 }
};
function defaultProject(engine,packageDir){
 if(!Object.hasOwn(PORTS,engine))throw Error('Unknown Studio engine');
 const root=workspaceRoot(packageDir),dest=path.join(root,engine);
 try{return realDir(dest);}catch(e){if(e.code!=='ENOENT')throw e;}
 const staging=fs.mkdtempSync(path.join(root,'.studio-new-'));
 fs.chmodSync(staging,0o700);
 try{
  for(const [name,content] of Object.entries(fixtures[engine])){
   const file=path.join(staging,name);
   fs.mkdirSync(path.dirname(file),{mode:0o700,recursive:true});
   fs.writeFileSync(file,content,{mode:0o600,flag:'wx'});
  }
  for(const folder of engine==='db'?['scripts','suites']:engine==='mobile'?['suites','selectors','data']:[])fs.mkdirSync(path.join(staging,folder),{mode:0o700});
  fs.writeFileSync(path.join(staging,'README.md'),'# Synora local starter workspace\n\nThis private workspace contains synthetic examples only. Configure your own test targets before running. Files are preserved on restart; this directory is separate from framework source.\n',{mode:0o600,flag:'wx'});
  try{fs.renameSync(staging,dest)}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e;}
  return realDir(dest);
 }finally{if(fs.existsSync(staging))fs.rmSync(staging,{recursive:true,force:true});}
}
function studioArgs(engine,packageDir,input){
 if(!Object.hasOwn(PORTS,engine))throw Error('Unknown Studio engine');
 const args=[...input];
 if(args.includes('--help')||args.includes('-h'))return {help:true,text:'Usage: npm run studio -- [--project <directory>] [--port '+PORTS[engine]+']\nWithout --project, open a private local starter workspace.'};
 const matches=args.map((v,i)=>v==='--project'||v.startsWith('--project=')?i:-1).filter(i=>i>=0);
 if(matches.length>1)throw Error('Specify --project once');
 if(matches.length){
  const i=matches[0],inline=args[i].startsWith('--project=');
  const value=inline?args[i].slice('--project='.length):args[i+1];
  if(!value||value.startsWith('-'))throw Error('--project requires a directory');
  if(inline)args.splice(i,1,'--project',value);
  return {args,defaulted:false};
 }
 const project=defaultProject(engine,packageDir);
 return {args:['--project',project,...args],defaulted:true,project};
}
module.exports={studioArgs,defaultProject};
