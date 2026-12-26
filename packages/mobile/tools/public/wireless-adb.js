'use strict';
const WirelessAdb=(()=>{
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  function field(id,name,placeholder,type='text'){
    const wrapper=el('div'),label=el('label','f-label',name),input=el('input');input.id=id;label.htmlFor=id;input.placeholder=placeholder;input.type=type;input.autocomplete='off';input.spellcheck=false;wrapper.append(label,input);return {wrapper,input};
  }
  function render(onChange){
    const panel=el('section','panel lab-wireless'),head=el('div','panel-hd'),badge=el('span','tag','Android 11+ · TLS');head.append(el('h2','panel-title','Android Wireless debugging'),badge);
    const body=el('div','panel-bd'),hint=el('details','mobile-help'),state=el('p','sr-note','Chưa kiểm tra mDNS.'),refresh=el('button','btn ghost','Kiểm tra mDNS');
    hint.append(el('summary',null,'Cách lấy IP và mã ghép đôi'),el('div',null,'Cùng Wi-Fi với Mac → Developer options → Wireless debugging → bật và chọn Pair device with pairing code. Ghép đôi một lần; không cần USB. Nếu ADB chưa tự kết nối, dùng IP:cổng ở màn hình chính Wireless debugging (khác cổng ghép đôi).'));
    const a=field('adb-pair-endpoint','IP:cổng ghép đôi','192.168.1.20:37123'),pin=field('adb-pair-code','Mã ghép đôi (6 số)','••••••','password'),b=field('adb-connect-endpoint','IP:cổng kết nối (màn hình chính)','192.168.1.20:39567');pin.input.inputMode='numeric';pin.input.maxLength=6;
    const pair=el('button','btn primary','Ghép đôi'),connect=el('button','btn ghost','Kết nối Wi-Fi'),confirm=el('input');confirm.type='checkbox';confirm.id='adb-test-confirm';const check=el('label','check');check.htmlFor=confirm.id;check.append(confirm,el('span',null,'Tôi đang ghép đôi/kết nối đúng thiết bị Android test đã được phép.'));
    const pairGrid=el('div','lab-wireless-grid'),connectGrid=el('div','lab-wireless-grid'),message=el('p','sr-note');message.setAttribute('role','status');pairGrid.append(a.wrapper,pin.wrapper,pair);connectGrid.append(b.wrapper,connect);body.append(hint,refresh,state,check,pairGrid,el('p','sr-note','Cổng kết nối khác cổng ghép đôi.'),connectGrid,message);panel.append(head,body);
    let busy=false;const update=()=>{pair.disabled=busy||!confirm.checked||!a.input.value.trim()||!/^\d{6}$/.test(pin.input.value);connect.disabled=busy||!confirm.checked||!b.input.value.trim();refresh.disabled=busy;};for(const n of [a.input,pin.input,b.input,confirm]){n.addEventListener('input',update);n.addEventListener('change',update);}update();
    async function request(path,body){const r=await fetch('/api/lab/wireless/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,cache:'no-store'});if(!r.ok)throw Error();return r.json();}
    async function scan(){try{const x=await request('status');state.textContent=x.available?x.pairing+' tín hiệu ghép đôi · '+x.connect+' tín hiệu kết nối.':'Không đọc được mDNS; có thể nhập IP:cổng trực tiếp.';}catch{state.textContent='Không đọc được mDNS. Kiểm tra Studio/ADB.';}}
    refresh.onclick=()=>void scan();
    async function action(kind){if(busy||!confirm.checked)return;busy=true;update();message.textContent='Đang '+(kind==='pair'?'ghép đôi…':'kết nối…');const payload={endpoint:(kind==='pair'?a.input:b.input).value.trim(),confirmed:true};if(kind==='pair'){payload.code=pin.input.value;pin.input.value='';}
      try{const result=await request(kind,payload);message.textContent=kind==='pair'?'Ghép đôi thành công. Kiểm tra Device inventory; nếu chưa online, dùng cổng kết nối.':result.connected?'ADB kết nối và xác minh thiết bị thành công.':'ADB phản hồi kết nối; chưa xác minh được transport. Làm mới inventory.';await scan();await onChange();}
      catch{message.textContent=kind==='pair'?'Ghép đôi chưa thành công. Kiểm tra IP/cổng ghép đôi, cùng Wi-Fi và mã mới.':'Chưa kết nối được. Kiểm tra đã ghép đôi và dùng cổng kết nối, không phải cổng ghép đôi.';}
      finally{delete payload.code;busy=false;confirm.checked=false;update();}}
    pair.onclick=()=>void action('pair');connect.onclick=()=>void action('connect');return panel;
  }
  return {render};
})();
