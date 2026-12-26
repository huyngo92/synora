import type {Browser} from 'playwright';

// Render only trusted HTML created by renderMobileReport, never arbitrary URL
// or an HTML file on disk. No JS, downloads, credentials, or network requests.
export async function renderMobilePdf(html:string):Promise<Buffer>{
 if(Buffer.byteLength(html)>24*1024*1024)throw new Error('Report too large for PDF');
 const {chromium}=await import('playwright');
 let browser:Browser|undefined;
 try{
   try{browser=await chromium.launch({headless:true,timeout:12000,args:['--disable-background-networking']});}
   catch{browser=await chromium.launch({channel:'chrome',headless:true,timeout:12000,args:['--disable-background-networking']});}
   const ctx=await browser.newContext({javaScriptEnabled:false,acceptDownloads:false,serviceWorkers:'block',colorScheme:'light'});
   await ctx.route('**/*',route=>route.abort());
   const page=await ctx.newPage();
   page.setDefaultTimeout(15000);
   await page.setContent(html,{waitUntil:'load',timeout:15000});
   await page.emulateMedia({media:'print',colorScheme:'light'});
   // Inlined font must be ready before paginating.
   await page.evaluate(()=>document.fonts.ready.then(()=>true));
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{
     return await Promise.race([page.pdf({format:'A4',preferCSSPageSize:true,printBackground:true,displayHeaderFooter:true,headerTemplate:'<span></span>',footerTemplate:'<div style="font-size:8px;width:100%;text-align:center;color:#606069;font-family:Arial">Synora Mobile Studio · <span class="pageNumber"></span> / <span class="totalPages"></span></div>'}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('PDF render timeout')),30000);})]);
   }finally{if(timer)clearTimeout(timer);}
 }finally{await browser?.close();}
}
