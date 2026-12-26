#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2);
function take(flag){const i=args.indexOf(flag);if(i<0)return undefined;if(!args[i+1]||args[i+1].startsWith('--'))throw new Error(flag+' requires a value');const value=args[i+1];args.splice(i,2);return value;}
async function main(){
 const cmd=args.shift();
 if(!cmd||cmd==='--help'||cmd==='help'){console.log('Synora Master Studio\n  synora-master studio --project <dir> [--port 7736]\n  synora-master plan <scenario.yml> --project <dir>\n  synora-master run <scenario.yml> --project <dir> [--only step1,step2]\n  synora-master doctor --project <dir>\n  synora-master allure <run-id> --project <dir>');return;}
 if(cmd==='--version'){console.log(require('../package.json').version);return;}
 const project=take('--project')||process.cwd();
 process.env.SYNORA_PROJECT_ROOT=fs.realpathSync(project);
 if(!fs.statSync(process.env.SYNORA_PROJECT_ROOT).isDirectory())throw new Error('Project must be a directory');
 if(cmd==='studio'){const port=Number(take('--port')||7736);if(!Number.isSafeInteger(port)||port<1||port>65535||args.length)throw new Error('Invalid studio argument');process.env.MASTER_PORT=String(port);require('../dist/server');}
 else if(cmd==='doctor'){if(args.length)throw new Error('Unexpected arguments');const {listTools}=require('../dist/tools');console.log(JSON.stringify(await listTools(),null,2));}
 else if(cmd==='plan'||cmd==='run'){process.argv=[process.argv[0],process.argv[1],...args,...(cmd==='plan'?['--plan']:[])];require('../dist/cli');}
 else if(cmd==='allure'){if(args.length!==1)throw new Error('Specify one run ID');process.argv=[process.argv[0],process.argv[1],...args];require('../dist/allure-cli');}
 else throw new Error('Unknown command: '+cmd);
}
main().catch(e=>{console.error(e.message);process.exitCode=2;});
