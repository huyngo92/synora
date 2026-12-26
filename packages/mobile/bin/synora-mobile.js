#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const args=process.argv.slice(2),rest=[];let project=process.cwd(),plugin;
for(let i=0;i<args.length;i++){if(args[i]==='--project'){if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing project directory');project=path.resolve(args[++i]);}else if(args[i]==="--plugin"){if(plugin||!args[i+1]||args[i+1].startsWith("--"))throw Error("Expected one plugin path");plugin=args[++i];}else rest.push(args[i]);}
project=fs.realpathSync(project);
if(!fs.statSync(project).isDirectory())throw Error('Expected project directory');
const child=spawn(process.execPath,[path.join(__dirname,'../dist/src/cli.js'),...rest],{stdio:'inherit',cwd:project,env:{...process.env,SYNORA_PROJECT_ROOT:project,SYNORA_MOBILE_PLUGIN:plugin??""}});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
child.on('error',()=>{process.exitCode=1});child.on('exit',(code,signal)=>{process.exitCode=code??(signal?130:1)});
