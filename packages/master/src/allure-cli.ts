import path from 'node:path';
import {regenerateMasterAllure} from './allure';
regenerateMasterAllure(path.resolve(process.env.SYNORA_PROJECT_ROOT||process.cwd(),'runs'),process.argv[2]).then(f=>console.log('Allure 3: '+f),()=>{console.error('Allure 3 unavailable. Check completed run ID, local Node >=22.18 and npm dependencies.');process.exitCode=1;});
