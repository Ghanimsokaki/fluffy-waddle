const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const https=require('node:https');
const {PassThrough}=require('node:stream');
const fs=require('node:fs');
const {handler}=require('../server');

async function withServer(fn){const server=http.createServer(handler).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));try{return await fn('http://127.0.0.1:'+server.address().port)}finally{await new Promise(r=>server.close(r))}}

test('hosted gateway verifies session, free pricing and quota before forwarding a sanitized request',async()=>{
  const env=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY','OPENROUTER_SERVER_KEY'],old=env.map(x=>process.env[x]);
  Object.assign(process.env,{SUPABASE_URL:'https://project.supabase.co',SUPABASE_ANON_KEY:'public-key',SUPABASE_SERVICE_ROLE_KEY:'server-secret',OPENROUTER_SERVER_KEY:'openrouter-secret'});
  const original=https.request;let used=0,vip=false,confirmed=true,requests=[];
  https.request=(target,options,cb)=>{
    const url=String(target),up=new PassThrough(),chunks=[];up.on('data',c=>chunks.push(c));
    up.on('finish',()=>{
      const body=Buffer.concat(chunks).toString(),headers=options.headers||{};requests.push({url,headers,body});const response=new PassThrough();response.headers={'content-type':'application/json'};
      let data;
      if(url.endsWith('/auth/v1/user')){response.statusCode=headers.authorization==='Bearer valid'?200:401;data={id:'00000000-0000-4000-8000-000000000001',email:'user@example.com',email_confirmed_at:confirmed?'now':null};}
      else if(url.endsWith('/api/v1/models')){response.statusCode=200;data={data:[{id:'vendor/good:free',pricing:{prompt:'0',completion:'0'},architecture:{output_modalities:['text']}},{id:'vendor/paid:free',pricing:{prompt:'1',completion:'0'}}]};}
      else if(url.endsWith('/rpc/gemby_hosted_usage')){assert.equal(headers.apikey,'server-secret');const input=JSON.parse(body),allowed=vip||used<10;if(input.p_consume&&allowed)used++;response.statusCode=200;data={is_vip:vip,daily_messages:used,allowed,last_reset:'2026-01-01'};}
      else if(url.endsWith('/api/v1/chat/completions')){assert.equal(headers.authorization,'Bearer openrouter-secret');response.statusCode=200;response.headers['content-type']='text/event-stream';data='data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n';}
      else throw new Error('Unexpected URL '+url);
      cb(response);response.end(typeof data==='string'?data:JSON.stringify(data));
    });return up;
  };
  try{await withServer(async base=>{
    const url=base+'/api/chat';const post=(body,token='valid')=>fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    const msg={model:'vendor/good:free',messages:[{role:'user',content:'hi',other:'ignored'}],plugins:[{id:'web'}],tools:[{type:'function'}],provider:{allow_fallbacks:true},max_tokens:999999};
    assert.equal((await fetch(url)).status,401);
    assert.equal((await post(msg,'wrong')).status,401);assert.equal(used,0);
    confirmed=false;assert.equal((await post(msg)).status,403);confirmed=true;
    assert.equal((await post({...msg,model:'vendor/paid:free'})).status,400);assert.equal(used,0);
    assert.equal((await post({...msg,messages:[{role:'tool',content:'x'}]})).status,400);assert.equal(used,0);
    const result=await post(msg);assert.equal(result.status,200);assert.match(await result.text(),/hello/);assert.equal(used,1);
    const upstream=requests.findLast(r=>r.url.endsWith('/chat/completions'));assert.deepEqual(JSON.parse(upstream.body),{model:'vendor/good:free',messages:[{role:'user',content:'hi'}],stream:true,max_tokens:2048});assert.doesNotMatch(JSON.stringify(upstream),/server-secret|Bearer valid/);
    used=10;const before=requests.filter(r=>r.url.endsWith('/chat/completions')).length;
    const blocked=await post(msg);assert.equal(blocked.status,429);assert.equal((await blocked.json()).error.code,'hosted_limit');assert.equal(requests.filter(r=>r.url.endsWith('/chat/completions')).length,before);
    vip=true;assert.equal((await post(msg)).status,200);assert.equal(used,11);
    const plan=await fetch(url,{headers:{authorization:'Bearer valid'}});assert.equal(plan.status,200);assert.equal((await plan.json()).is_vip,true);assert.equal(used,11);
  });}finally{https.request=original;env.forEach((x,i)=>old[i]===undefined?delete process.env[x]:process.env[x]=old[i]);}
});

test('hosted setup uses protected fields, an atomic row lock and service-role-only RPC',()=>{
  const sql=fs.readFileSync('setup.sql','utf8');
  assert.match(sql,/for update/i);assert.match(sql,/interval '24 hours'/i);assert.match(sql,/revoke all on function public\.gemby_hosted_usage.*from public, anon, authenticated/i);assert.match(sql,/grant execute .* to service_role/i);assert.match(sql,/before insert or update or delete/i);
});

test('admin analytics verifies the exact confirmed account server-side before using service role',async()=>{
  const env=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY'],old=env.map(x=>process.env[x]);
  Object.assign(process.env,{SUPABASE_URL:'https://project.supabase.co',SUPABASE_ANON_KEY:'public-key',SUPABASE_SERVICE_ROLE_KEY:'server-secret'});
  const original=https.request;let email='emir.erningpraja@gmail.com',confirmed=true,calls=[];
  https.request=(target,options,cb)=>{
    const url=String(target),chunks=[],up=new PassThrough();up.on('data',c=>chunks.push(c));
    up.on('finish',()=>{const body=Buffer.concat(chunks).toString();calls.push({url,body});const response=new PassThrough();response.headers={'content-type':'application/json'};let data;
      if(url.endsWith('/auth/v1/user')){response.statusCode=options.headers.authorization==='Bearer admin-token'?200:401;data={id:'00000000-0000-4000-8000-000000000001',email,email_confirmed_at:confirmed?'now':null};}
      else if(url.endsWith('/rpc/gemby_admin_analytics')){assert.equal(options.headers.apikey,'server-secret');assert.deepEqual(JSON.parse(body),{p_user_id:'00000000-0000-4000-8000-000000000001'});response.statusCode=200;data={total_accounts:42,confirmed_accounts:40,new_accounts_7d:5,vip_accounts:3,current_window_messages:17,current_window_accounts:4};}
      else throw new Error('Unexpected URL '+url);
      cb(response);response.end(JSON.stringify(data));
    });return up;
  };
  try{await withServer(async base=>{
    const url=base+'/api/admin',get=token=>fetch(url,{headers:token?{authorization:'Bearer '+token}:{}});
    assert.equal((await get()).status,401);assert.equal((await get('bad')).status,401);
    email='attacker@example.com';const denied=await get('admin-token');assert.equal(denied.status,403);assert.equal(calls.some(c=>c.url.includes('gemby_admin_analytics')),false);
    email='EMIR.ERNINGPRAJA@gmail.com';confirmed=false;assert.equal((await get('admin-token')).status,403);
    confirmed=true;const response=await get('admin-token');assert.equal(response.status,200);assert.deepEqual(await response.json(),{total_accounts:42,confirmed_accounts:40,new_accounts_7d:5,vip_accounts:3,current_window_messages:17,current_window_accounts:4});
  });}finally{https.request=original;env.forEach((x,i)=>old[i]===undefined?delete process.env[x]:process.env[x]=old[i]);}
});

test('admin SQL grants a 100-message limit and service-role-only aggregate analytics',()=>{
  const sql=fs.readFileSync('supabase/admin-analytics.sql','utf8');
  assert.match(sql,/lower\(email\) = 'emir\.erningpraja@gmail\.com'/);assert.match(sql,/message_limit := case when admin_user then 100 else 10 end/);assert.match(sql,/gemby_admin_analytics/);assert.match(sql,/revoke all on function public\.gemby_admin_analytics.*from public, anon, authenticated/i);assert.match(sql,/jsonb_build_object/);
});
