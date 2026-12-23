const { GoogleSpreadsheet } = require('google-spreadsheet');
const { JWT } = require('google-auth-library');
const crypto = require('node:crypto');
const { makeStore, dispatch, URL } = require('../lib/reunion');
function authorized(req){
 const expected = process.env.CRON_SECRET;
 const actual = req.headers.get('authorization')||'';
 if(!expected)return false;
 const a=Buffer.from(actual),b=Buffer.from('Bearer '+expected);
 return a.length===b.length && crypto.timingSafeEqual(a,b);
}
const authHeaders=()=>({Authorization:'Bearer '+process.env.LINE_CHANNEL_ACCESS_TOKEN});
async function quota(){
 const [q,c]=await Promise.all([
  fetch('https://api.line.me/v2/bot/message/quota',{headers:authHeaders()}),
  fetch('https://api.line.me/v2/bot/message/quota/consumption',{headers:authHeaders()})
 ]);
 if(!q.ok||!c.ok)return {};
 const limits=await q.json(), consumption=await c.json();
 return {type:limits.type,remaining:limits.value-consumption.totalUsage};
}
async function send(user,key){
 const res=await fetch('https://api.line.me/v2/bot/message/push',{
  method:'POST',headers:{...authHeaders(),'Content-Type':'application/json','X-Line-Retry-Key':key},
  body:JSON.stringify({to:user,messages:[{type:'text',text:"🔔 妳預約的《一屋笑語，滿堂春色》開播囉！\n\n人到齊了，年就到了。🏮\n在團圓的日子到來之前，寶芝林想先陪妳一起感受那份回家的溫暖。\n\n💕 邀妳搶先觀看：https://www.bauslin.com.tw/#bl-cny27-films"}]})
 });
 return res.ok || (res.status===409&&res.headers.has('x-line-accepted-request-id'))?'accepted':'failed';
}
async function verifyRelease(){
 const res=await fetch('https://www.bauslin.com.tw/',{cache:'no-store'});
 if(!res.ok)return false;
 const html=await res.text();
 const url=process.env.REUNION_VIDEO_URL;
 if(!url||new URL(url).protocol!=='https:'||!html.includes('bl-cny27-films')||!html.includes(url))return false;
 const media=await fetch(url,{method:'HEAD',cache:'no-store'});
 return media.ok && (media.headers.get('content-type')||'').toLowerCase().includes('video/');

}
export default {
 async fetch(request){
  if(request.method!=='POST')return new Response('Method Not Allowed',{status:405});
  if(!authorized(request))return new Response('Unauthorized',{status:401});
  if(process.env.REUNION_SEND_ENABLED!=='1')return Response.json({status:'not_enabled'});
  // The browser-visible reveal is client-side; the operator must first verify the real homepage,
  // start the reunion video, and explicitly attest to that observation.
  let confirmed;
  try{confirmed=(await request.json()).siteVerified===true;}catch{confirmed=false;}
  if(!confirmed)return Response.json({status:'browser_verification_required'},{status:412});
  try{
   const auth=new JWT({email:process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,key:process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g,'\n'),scopes:['https://www.googleapis.com/auth/spreadsheets']});
   const doc=new GoogleSpreadsheet(process.env.GOOGLE_SHEET_ID,auth);
   const result=await dispatch({store:makeStore(doc),quota,send,verifyRelease,enabled:true});
   return Response.json(result);
  }catch(err){
   console.error('Reunion reminder processing failed');
   return Response.json({status:'failed'},{status:500});
  }
 }
};
