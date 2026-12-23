const test=require('node:test'), assert=require('node:assert/strict'), crypto=require('crypto');
const { SUBSCRIBE,UNSUBSCRIBE,OPEN_AT,RELEASE_AT,SEND_END,validSignature,pending,retryKey,createService,dispatch }=require('../lib/reunion');
const id='U'+'a'.repeat(32), id2='U'+'b'.repeat(32);
function fixture(){
 const rows=[],messages=[],sent=[];
 const store={read:async()=>[...rows],append:async r=>rows.push(r)};
 const reply=async (t,m)=>messages.push(m.text);
 const event=(n,text,who=id,time=OPEN_AT+n)=>({type:'message',source:{type:'user',userId:who},mode:'active',message:{type:'text',text},timestamp:time,webhookEventId:'event'+n,replyToken:'t'});
 return {rows,messages,sent,store,reply,event};
}
test('verify real bytes; reject mutated and absent signature',()=>{
 const raw=Buffer.from('{"events":[{"text":"妳好💕"}]}');
 const sig=crypto.createHmac('sha256','test').update(raw).digest('base64');
 assert(validSignature(raw,sig,'test'));assert(!validSignature(Buffer.concat([raw,Buffer.from(' ')]),sig,'test'));assert(!validSignature(raw,'','test'));
});
test('exact subscribe and cancel; unrelated text untouched; duplicate webhook ignored',async()=>{
 const f=fixture(), s=createService({...f,clock:()=>OPEN_AT+20,enabled:true});
 assert.equal(await s.handle(f.event(1,'一般問候')),false);
 await s.handle(f.event(2,SUBSCRIBE));await s.handle(f.event(2,SUBSCRIBE));
 assert.equal(f.rows.length,1);assert.deepEqual(pending(f.rows),[id]);assert.equal(f.messages[0],"✅ 小寶，妳預約成功囉！💕\n\n🏮《一屋笑語，滿堂春色》\n📅 1/25 晚間 6 點｜官網搶先開播\n\n到時候我們會提醒妳一起來看，提前感受新年的團圓與溫暖🥰\n\n🔔 本次僅提供一次性開播提醒，不會訂閱長期推播。\n\n記得保持寶芝林 LINE 好友狀態唷！若想取消提醒，傳送「取消一屋笑語訂閱」即可。");assert(f.messages[0].includes(UNSUBSCRIBE));
 await s.handle(f.event(3,UNSUBSCRIBE));assert.deepEqual(pending(f.rows),[]);assert(f.messages[1].includes('已取消'));
 await s.handle(f.event(4,SUBSCRIBE));assert.deepEqual(pending(f.rows),[id]);
});
test('prelaunch test writes only non-sendable records',async()=>{
 const f=fixture(),s=createService({...f,clock:()=>OPEN_AT-1,enabled:false,testCode:'testcode'});
 await s.handle(f.event(1,'測試訂閱一屋笑語 testcode'));assert.equal(f.rows[0].state,'test_subscribed');
 await s.handle(f.event(2,'測試取消一屋笑語 testcode'));assert.equal(f.rows[1].state,'test_cancelled');
 assert.deepEqual(pending(f.rows),[]);
 await s.handle(f.event(3,SUBSCRIBE));assert.equal(f.rows.length,2);
});
test('dispatch waits for live marker, time, sufficient quota; skips cancelled; no duplicates',async()=>{
 const f=fixture(), s=createService({...f,clock:()=>OPEN_AT+20,enabled:true});
 await s.handle(f.event(1,SUBSCRIBE));await s.handle(f.event(2,SUBSCRIBE,id2));await s.handle(f.event(3,UNSUBSCRIBE,id2));
 const options={store:f.store,quota:async()=>({type:'limited',remaining:10}),send:async(u,k)=>{f.sent.push([u,k]);return 'accepted';},verifyRelease:async()=>true,clock:()=>RELEASE_AT,enabled:true};
 assert.equal((await dispatch({...options,clock:()=>RELEASE_AT-1})).status,'not_in_send_window');
 assert.equal((await dispatch({...options,verifyRelease:async()=>false})).status,'video_not_verified');
 assert.equal((await dispatch({...options,quota:async()=>({type:'limited',remaining:0})})).status,'quota_unverified_or_insufficient');
 assert.equal(f.sent.length,0);
 const result=await dispatch(options);assert.equal(result.status,'complete');assert.deepEqual(f.sent,[[id,retryKey(id)]]);
 assert.equal((await dispatch(options)).sent,0);assert.equal(f.sent.length,1);
});
test('late cancel remains valid ahead of delivery; failed push remains pending with same retry key',async()=>{
 const f=fixture(), s=createService({...f,clock:()=>OPEN_AT+20,enabled:true});
 await s.handle(f.event(1,SUBSCRIBE));await s.handle(f.event(2,SUBSCRIBE,id2));
 const late=createService({...f,clock:()=>RELEASE_AT+1,enabled:true});await late.handle(f.event(3,UNSUBSCRIBE,id2,RELEASE_AT+1));
 const o={store:f.store,quota:async()=>({type:'limited',remaining:10}),send:async(u,k)=>{f.sent.push([u,k]);return 'failed';},verifyRelease:async()=>true,clock:()=>RELEASE_AT+2,enabled:true};
 assert.equal((await dispatch(o)).remaining,1);assert.equal((await dispatch(o)).remaining,1);
 assert.deepEqual(f.sent,[[id,retryKey(id)],[id,retryKey(id)]]);
});
