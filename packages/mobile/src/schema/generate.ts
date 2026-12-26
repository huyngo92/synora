import fs from 'node:fs';
import path from 'node:path';
const {zodToJsonSchema}=require('zod-to-json-schema') as {zodToJsonSchema:(schema:unknown,options:unknown)=>unknown};
import {ROOT} from '../paths';
import {flowSchema,header,step,suiteSchema,catalogSchema,profilesSchema,environmentsSchema,datasetsSchema,environmentDatasetsSchema} from './model';
for(const [name,schema] of Object.entries({flow:flowSchema,'flow-header':header,'flow-step':step,suite:suiteSchema,selectors:catalogSchema,profiles:profilesSchema,environments:environmentsSchema,datasets:datasetsSchema,'environment-datasets':environmentDatasetsSchema})){
  fs.writeFileSync(path.join(ROOT,'schemas',name+'.schema.json'),JSON.stringify(zodToJsonSchema(schema,{name,target:'jsonSchema7'}),null,2)+'\n');
}
