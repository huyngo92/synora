'use strict';
const css='<style>@page{size:A4;margin:12mm}@media print{tr.sub{display:table-row!important}.tbl-scroll,.panel{overflow:visible!important}.detail-head{border:1px solid #ddd!important}.syn-header-right,.detail-actions,.panel-tools{display:none!important}thead{display:table-header-group}body{print-color-adjust:exact;-webkit-print-color-adjust:exact}}</style>';
async function renderPdf(html,{playwright}={}){
 if(typeof html!=='string'||Buffer.byteLength(html)>24*1024*1024)throw new Error('Report too large');
 const {chromium}=playwright||require('playwright');let browser,timer;
 try{
  try{browser=await chromium.launch({channel:'chrome',headless:true,timeout:12000,args:['--disable-background-networking']});}catch{browser=await chromium.launch({headless:true,timeout:12000,args:['--disable-background-networking']});}
  const ctx=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block',colorScheme:'light'});await ctx.route('**/*',r=>r.abort());const page=await ctx.newPage();
  await page.setContent(html.replace(/<\/head>/i,css+'</head>'),{waitUntil:'load',timeout:15000});await page.emulateMedia({media:'print',colorScheme:'light'});
  return await Promise.race([page.pdf({format:'A4',printBackground:true,preferCSSPageSize:true}),new Promise((_,rej)=>{timer=setTimeout(()=>rej(new Error('PDF timeout')),25000);})]);
 }finally{if(timer)clearTimeout(timer);await browser?.close();}
}
module.exports={renderPdf};
