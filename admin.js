// Admin analytics only: verify a Supabase identity before using server credentials.
const {publicSupabaseKey}=require('./server');
const {jsonRequest}=require('./hosted');
const ADMIN_EMAIL='emir.erningpraja@gmail.com';
function send(res,status,data){if(res.headersSent||res.writableEnded||res.destroyed)return;res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data));}
async function analytics(req,res){
  const token=(req.headers.authorization||'').match(/^Bearer\s+(\S+)$/i)?.[1];
  if(!token)return send(res,401,{error:{message:'Sign in first.'}});
  const anon=publicSupabaseKey(process.env.SUPABASE_ANON_KEY),service=(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim();
  let base;try{base=new URL(process.env.SUPABASE_URL);if(base.protocol!=='https:'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)base=null}catch{}
  if(!base||!anon||!service)return send(res,503,{error:{message:'Analytics is not configured.'}});
  try{
    const auth=await jsonRequest(new URL('/auth/v1/user',base),{method:'GET',headers:{apikey:anon,authorization:'Bearer '+token}},undefined);
    if(auth.status===401||auth.status===403)return send(res,401,{error:{message:'Your session is invalid or expired.'}});
    if(auth.status!==200)throw new Error('Authentication failed');
    const user=auth.data;
    if(typeof user.id!=='string'||typeof user.email!=='string'||user.email.toLowerCase()!==ADMIN_EMAIL||!user.email_confirmed_at)return send(res,403,{error:{message:'Admin access required.'}});
    const result=await jsonRequest(new URL('/rest/v1/rpc/gemby_admin_analytics',base),{method:'POST',headers:{apikey:service,authorization:'Bearer '+service,'content-type':'application/json'}},JSON.stringify({p_user_id:user.id}));
    if(result.status!==200)throw new Error('Analytics unavailable');
    const names=['total_accounts','confirmed_accounts','new_accounts_7d','vip_accounts','current_window_messages','current_window_accounts'];
    if(!names.every(k=>Number.isSafeInteger(result.data?.[k])&&result.data[k]>=0))throw new Error('Invalid analytics');
    return send(res,200,Object.fromEntries(names.map(k=>[k,result.data[k]])));
  }catch{return send(res,502,{error:{message:'Could not load analytics. Check server and database setup.'}});}
}
module.exports={analytics};
