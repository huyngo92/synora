import fs from 'node:fs';
import path from 'node:path';
import {ROOT,confined} from '../paths';
import {registerHelper,visible,tap} from './registry';
/** Trusted, explicitly requested project code; not a sandbox or AI extension. */
export function loadProjectPlugin(relative:string){
 if(path.isAbsolute(relative)||!relative.endsWith('.cjs'))throw new Error('Expected a project-relative .cjs plugin');
 const file=confined(ROOT,relative);
 if(fs.realpathSync(file)!==file||!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1)throw new Error('Expected regular plugin inside project');
 const plugin=require(file);
 if(typeof plugin!=='function')throw new Error('Plugin must export a registration function');
 plugin(Object.freeze({registerHelper,visible,tap}));
}
