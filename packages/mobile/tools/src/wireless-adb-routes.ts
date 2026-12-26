import {Express,Request,Response} from 'express';
import {wirelessAdb} from '../../src/platform/wireless-adb';
import {z} from 'zod/v3';
/** Mounted only behind Studio loopback/JSON middleware. Browser mutations require same-origin and explicit confirmation. */
export function registerWirelessAdb(app:Express,service=wirelessAdb()){
  app.get('/api/lab/wireless/status',async(_req,res)=>res.json(await service.discover()));
  const execute=(kind:'pair'|'connect')=>async(req:Request,res:Response)=>{
    if(req.get('origin')!==`http://${req.get('host')}`||req.get('sec-fetch-site')==='cross-site'){res.status(403).json({error:'Chỉ từ Device Lab local.'});return;}
    const schema=kind==='pair'?z.object({endpoint:z.string().max(32),code:z.string().max(6),confirmed:z.literal(true)}).strict():z.object({endpoint:z.string().max(32),confirmed:z.literal(true)}).strict();
    const input=schema.safeParse(req.body);if(!input.success){res.status(400).json({error:'Xác nhận đây là thiết bị Android test và nhập dữ liệu hợp lệ.'});return;}
    try{res.json(kind==='pair'?await service.pair(input.data.endpoint,'code' in input.data?input.data.code:undefined):await service.connect(input.data.endpoint));}
    catch{res.status(400).json({error:kind==='pair'?'Ghép đôi chưa thành công. Kiểm tra mạng Wi-Fi, IP/cổng ghép đôi và mã mới.':'Kết nối chưa thành công. Kiểm tra cùng Wi-Fi, ghép đôi và cổng kết nối (khác cổng ghép đôi).'});}
  };
  app.post('/api/lab/wireless/pair',execute('pair'));
  app.post('/api/lab/wireless/connect',execute('connect'));
}
