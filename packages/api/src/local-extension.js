'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function loadExtension(file){
  if(file===undefined)return undefined;
  if(typeof file!=='string'||!path.isAbsolute(file)||path.extname(file)!=='.cjs'||fs.realpathSync(file)!==file||!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1)throw Error('Local extension requires a canonical absolute regular .cjs file');
  const e=require(file);
  if(!e||e.version!==1||typeof e.excel!=='function'||Object.keys(e).some(k=>!['version','excel'].includes(k)))throw Error('Invalid local API extension contract');
  return {excel:e.excel};
}
async function writeExcel(destination,data,adapter,metadata={}){
  if(adapter){
    const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-api-excel-'));fs.chmodSync(temp,0o700);
    const file=path.join(temp,'report.xlsx');
    try{
      await adapter.excel(file,structuredClone(data),structuredClone(metadata));
      const st=fs.lstatSync(file);if(!st.isFile()||st.nlink!==1||st.size<4||st.size>64*1024*1024)throw Error();
      const b=fs.readFileSync(file);if(b.subarray(0,4).toString('hex')!=='504b0304')throw Error();
      fs.writeFileSync(destination,b,{mode:0o600,flag:'wx'});
      return 'custom';
    }catch{}finally{fs.rmSync(temp,{recursive:true,force:true});}
  }
  await require('./report').excel(destination,data);return 'standard';
}
module.exports={loadExtension,writeExcel};
