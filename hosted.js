// Hosted free-tier gateway. All upstream destinations and accepted request fields are fixed.
const https = require('node:https');
const { publicSupabaseKey } = require('./server');
const MAX_BODY = 256 * 1024;
function error(res,status,message,code) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({error:{message,...(code?{code}:{})}}));
}
function jsonRequest(url, options, body) {
  return new Promise((resolve,reject)=>{
    const req=https.request(url,{...options,timeout:10000},r=>{
      let data='';r.setEncoding('utf8');
      r.on('data',c=>{data+=c;if(data.length>4*1024*1024)r.destroy(new Error('Response too large'));});
      r.on('error',reject);r.on('end',()=>{try{resolve({status:r.statusCode,data:JSON.parse(data)})}catch{reject(new Error('Invalid JSON'))}});
    });
    req.on('timeout',()=>req.destroy(new Error('Timeout')));req.on('error',reject);req.end(body);
  });
}
function readBody(req) {
  return new Promise((resolve,reject)=>{
    let chunks=[],size=0,tooLarge=false;
    req.on('data',chunk=>{size+=chunk.length;if(size>MAX_BODY)tooLarge=true;else chunks.push(chunk)});
    req.on('error',reject);req.on('end',()=>{if(tooLarge)return reject(new Error('Request too large'));try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{reject(new Error('Invalid JSON'))}});
  });
}
async function hosted(req,res) {
  const token=(req.headers.authorization||'').match(/^Bearer\s+(\S+)$/i)?.[1];
  if(!token)return error(res,401,'Sign in to use Gemby Free.');
  const anon=publicSupabaseKey(process.env.SUPABASE_ANON_KEY),service=(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim(),key=(process.env.OPENROUTER_SERVER_KEY||'').trim();
  let base;try{base=new URL(process.env.SUPABASE_URL);if(base.protocol!=='https:'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)base=null}catch{}
  if(!base||!anon||!service||(req.method==='POST'&&!key))return error(res,503,'Hosted plan is not configured.');
  try{
    const auth=await jsonRequest(new URL('/auth/v1/user',base),{method:'GET',headers:{apikey:anon,authorization:'Bearer '+token}},undefined);
    if(auth.status===401||auth.status===403)return error(res,401,'Your session is invalid or expired.');
    if(auth.status!==200)throw new Error('Auth failed');
    const user=auth.data;
    if(typeof user.id!=='string'||!user.email_confirmed_at||typeof user.email!=='string'||!user.email.trim())return error(res,403,'A confirmed email is required for Gemby Free.');
    let request;
    if(req.method==='POST'){
      try{request=await readBody(req)}catch(e){return error(res,400,e.message)}
      if(!request||typeof request.model!=='string'||request.model.length>256||!request.model.endsWith(':free')||!Array.isArray(request.messages)||!request.messages.length||request.messages.length>100||request.messages.some(m=>!m||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'))return error(res,400,'Invalid hosted chat request.');
      // Fail closed: only currently listed, zero-priced text models can use the server key.
      const catalog=await jsonRequest('https://openrouter.ai/api/v1/models',{method:'GET',headers:{accept:'application/json'}},undefined);
      if(catalog.status!==200||!Array.isArray(catalog.data.data))throw new Error('Catalog unavailable');
      const isZero=v=>/^(?:0|0\.0+)$/.test(String(v));
      const model=catalog.data.data.find(m=>m.id===request.model&&isZero(m.pricing?.prompt)&&isZero(m.pricing?.completion)&&['request','internal_reasoning','input_cache_read','input_cache_write'].every(k=>m.pricing?.[k]==null||isZero(m.pricing[k]))&&(m.architecture?.output_modalities||['text']).every(x=>x==='text'));
      if(!model)return error(res,400,'This hosted model is not currently available for free.');
    }
    const body=JSON.stringify({p_user_id:user.id,p_consume:req.method==='POST'});
    const usage=await jsonRequest(new URL('/rest/v1/rpc/gemby_hosted_usage',base),{method:'POST',headers:{apikey:service,authorization:'Bearer '+service,'content-type':'application/json'}},body);
    if(usage.status!==200||typeof usage.data?.is_vip!=='boolean'||!Number.isInteger(usage.data?.daily_messages)||typeof usage.data?.allowed!=='boolean')throw new Error('Plan unavailable');
    if(req.method==='GET'){res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});return res.end(JSON.stringify(usage.data));}
    if(!usage.data.allowed)return error(res,429,'Your hosted messages are used for this 24-hour period.','hosted_limit');
    // Reconstruct the request, discarding plugins, routing, tools, and client-supplied credentials.
    const payload=JSON.stringify({model:request.model,messages:request.messages.map(m=>({role:m.role,content:m.content})),stream:true,max_tokens:2048});
    const upstream=https.request('https://openrouter.ai/api/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json',accept:'text/event-stream'},timeout:60000},r=>{
      res.writeHead(r.statusCode,{'content-type':r.headers['content-type']||'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});r.pipe(res);
    });
    upstream.on('timeout',()=>upstream.destroy(new Error('Timeout')));
    upstream.on('error',()=>{if(res.headersSent)res.destroy();else error(res,502,'Could not reach hosted provider.');});
    req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy()});upstream.end(payload);
  }catch{return error(res,502,'Could not verify hosted access or free model availability. Check server setup.');}
}
module.exports={hosted,jsonRequest};
