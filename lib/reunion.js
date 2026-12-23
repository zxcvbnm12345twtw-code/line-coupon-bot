'use strict';
const crypto = require('node:crypto');
const SUBSCRIBE = '訂閱一屋笑語';
const UNSUBSCRIBE = '取消一屋笑語訂閱';
const OPEN_AT = Date.parse('2027-01-15T00:00:00+08:00');
const RELEASE_AT = Date.parse('2027-01-25T18:00:00+08:00');
const SEND_END = RELEASE_AT + 23*60*60*1000;
const URL = 'https://www.bauslin.com.tw/#bl-cny27-films';
const SHEET = 'reunion_2027_reminders';
const HEADERS = ['event_id','user_id','state','event_at','recorded_at'];
function validSignature(raw, signature, secret) {
 if (!secret || typeof signature !== 'string') return false;
 const expected = crypto.createHmac('sha256',secret).update(raw).digest();
 let actual = Buffer.from(signature,'base64');
 return actual.length === expected.length && crypto.timingSafeEqual(actual,expected);
}
function stateFromRows(rows) {
 const known = new Set(), latest = new Map(), sent = new Set();
 for(const row of rows) {
  if(known.has(row.event_id)) continue;
  known.add(row.event_id);
  if(!row.user_id || !Number.isFinite(Number(row.event_at))) continue;
  if(row.state==='sent'){sent.add(row.user_id); continue;}
  if(!['subscribed','cancelled'].includes(row.state))continue;
  const previous=latest.get(row.user_id);
  const time=Number(row.event_at);
  if(!previous || time>previous.event_at || (time===previous.event_at && row.state==='cancelled')) latest.set(row.user_id,{state:row.state,event_at:time});
 }
 return {known, latest, sent};
}
function pending(rows) {
 const {latest,sent}=stateFromRows(rows);
 return [...latest.entries()].filter(([id,val])=>val.state==='subscribed'&&!sent.has(id)).map(([id])=>id);
}
function retryKey(id) {
 const b=crypto.createHash('sha256').update('bauslin-reunion-2027|'+id).digest().subarray(0,16);
 b[6]=(b[6]&0x0f)|0x40; b[8]=(b[8]&0x3f)|0x80;
 const s=b.toString('hex');
 return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
}
function makeStore(doc) {
 let loaded;
 async function sheet(){
   if(!loaded)loaded=(async()=>{await doc.loadInfo(); const tab=doc.sheetsByTitle[SHEET];if(!tab)throw new Error('subscriber_sheet_missing');await tab.loadHeaderRow();if(!HEADERS.every(h=>tab.headerValues.includes(h)))throw new Error('subscriber_sheet_headers');return tab;})();
   try{return await loaded;}catch(err){loaded=null;throw err;}
 }
 return {
  async read(){const tab=await sheet();return (await tab.getRows()).map(r=>Object.fromEntries(HEADERS.map(h=>[h,r.get(h)])));},
  async append(row){return (await sheet()).addRow(row);}
 };
}
function createService({store,reply,clock=()=>Date.now(),testCode='',enabled=false}) {
 async function handle(event){
  if(event?.source?.type!=='user'||!/^U[0-9a-f]{32}$/i.test(event.source.userId||'')||event.mode==='standby')return false;
  const user=event.source.userId;
  const now=clock();
  const text=event.message?.type==='text'?event.message.text.trim():'';
  const testSubscribe=testCode && text==='測試訂閱一屋笑語 '+testCode;
  const testCancel=testCode && text==='測試取消一屋笑語 '+testCode;
  if(testSubscribe||testCancel){
    if(!event.webhookEventId||!Number.isFinite(event.timestamp))throw new Error('event_missing_id_or_time');
    const rows=await store.read();
    if(stateFromRows(rows).known.has(event.webhookEventId))return true;
    await store.append({event_id:event.webhookEventId,user_id:user,state:testSubscribe?'test_subscribed':'test_cancelled',event_at:event.timestamp,recorded_at:now});
    if(event.replyToken)await reply(event.replyToken,{type:'text',text:testSubscribe?'測試成功！正式活動開播才會發送通知，此測試不會列入正式名單。':'測試退訂成功！此測試不會列入正式名單。'});
    return true;
  }
  const subscribe=text===SUBSCRIBE, cancel=text===UNSUBSCRIBE, unfollow=event.type==='unfollow';
  if(!subscribe&&!cancel&&!unfollow)return false;
  if(unfollow){
   if(!enabled||now<OPEN_AT||now>=SEND_END)return false;
   const rows=await store.read();
   if(stateFromRows(rows).latest.get(user)?.state!=='subscribed')return false;
   if(event.webhookEventId&&!stateFromRows(rows).known.has(event.webhookEventId))await store.append({event_id:event.webhookEventId,user_id:user,state:'cancelled',event_at:event.timestamp,recorded_at:now});
   return true;
  }
  if(!enabled||now<OPEN_AT||(subscribe?now>=RELEASE_AT:now>=SEND_END)){
   if(event.replyToken)await reply(event.replyToken,{type:'text',text:now>=RELEASE_AT?'《一屋笑語》開播提醒登記已截止，歡迎至官網觀看：'+URL:'《一屋笑語》開播提醒將於 1/15 開放登記。'});
   return true;
  }
  if(!event.webhookEventId||!Number.isFinite(event.timestamp))throw new Error('event_missing_id_or_time');
  const rows=await store.read();
  if(stateFromRows(rows).known.has(event.webhookEventId))return true;
  await store.append({event_id:event.webhookEventId,user_id:user,state:subscribe?'subscribed':'cancelled',event_at:event.timestamp,recorded_at:now});
  if(event.replyToken)await reply(event.replyToken,{type:'text',text:subscribe?"✅ 小寶，妳預約成功囉！💕\n\n🏮《一屋笑語，滿堂春色》\n📅 1/25 晚間 6 點｜官網搶先開播\n\n到時候我們會提醒妳一起來看，提前感受新年的團圓與溫暖🥰\n\n🔔 本次僅提供一次性開播提醒，不會訂閱長期推播。\n\n記得保持寶芝林 LINE 好友狀態唷！若想取消提醒，傳送「取消一屋笑語訂閱」即可。":'已取消《一屋笑語》開播提醒，不會再收到本次開播通知。'});
  return true;
 }
 return {handle};
}
async function dispatch({store,quota,send,verifyRelease,clock=()=>Date.now(),limit=10,enabled=false}){
 const now=clock();
 if(!enabled||now<RELEASE_AT||now>=SEND_END)return {status:'not_in_send_window'};
 if(!await verifyRelease())return {status:'video_not_verified'};
 let rows=await store.read();
 let recipients=pending(rows);
 if(!recipients.length)return {status:'complete',remaining:0,sent:0};
 const q=await quota();
 if(q.type!=='limited'||!Number.isFinite(q.remaining)||q.remaining<recipients.length)return {status:'quota_unverified_or_insufficient',remaining:recipients.length};
 let attempted=0, accepted=0, failed=0;
 for(const user of recipients.slice(0,limit)){
  rows=await store.read(); // cancellation check immediately before sending
  if(!pending(rows).includes(user))continue;
  attempted++;
  const result=await send(user,retryKey(user));
  if(result==='accepted'){
   accepted++;
   await store.append({event_id:'sent:'+retryKey(user),user_id:user,state:'sent',event_at:clock(),recorded_at:clock()});
  }else{
   failed++;
   // stop on first rejected/uncertain push; do not roll over remaining quota blindly
   break;
  }
 }
 const remaining=pending(await store.read()).length;
 return {status:remaining?'pending':'complete',attempted,accepted,failed,remaining};
}
module.exports={SUBSCRIBE,UNSUBSCRIBE,OPEN_AT,RELEASE_AT,SEND_END,URL,SHEET,HEADERS,validSignature,stateFromRows,pending,retryKey,makeStore,createService,dispatch};
