// SOFT AI ROOM v1.2 — multi-provider, multi-model server proxy.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

function loadProviders() {
  try {
    const value = JSON.parse(process.env.AI_PROVIDERS_JSON || '[]');
    const configured = Array.isArray(value) ? value.filter(p => p && p.id && p.baseUrl && p.apiKey && Array.isArray(p.models)) : [];
    if (configured.length) return configured;
  } catch {}
  // Simple Groq setup: keep the secret on the server, never in the browser.
  if (process.env.GROQ_API_KEY) return [{
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKey: process.env.GROQ_API_KEY,
    models: [
      { id: 'gpt-oss-20b', name: 'GPT OSS 20B', model: 'openai/gpt-oss-20b' },
      { id: 'gpt-oss-120b', name: 'GPT OSS 120B', model: 'openai/gpt-oss-120b' },
      { id: 'qwen-3.8-27b', name: 'Qwen 3.8 27B', model: 'qwen/qwen3.8-27b' }
    ]
  }];
  return [];
}
function modelCatalog() {
  return loadProviders().flatMap(p => p.models.filter(m => m && m.id && m.name && m.model).map(m => ({
    id: String(m.id), name: String(m.name), provider: String(p.name || p.id),
    providerId: String(p.id), model: String(m.model), baseUrl: String(p.baseUrl).replace(/\/+$/, '')
  })));
}
function send(res, status, data, type='application/json; charset=utf-8') {
  res.writeHead(status, {'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}
async function callModel(model, messages, system) {
  const provider = loadProviders().find(p => String(p.id) === model.providerId);
  if (!provider) throw new Error('Провайдер недоступен');
  const upstream = await fetch(String(provider.baseUrl).replace(/\/+$/, '') + '/chat/completions', {
    method:'POST',
    headers:{'Content-Type':'application/json','Authorization':'Bearer '+provider.apiKey},
    body:JSON.stringify({model:model.model,messages:[...(system?[{role:'system',content:system}]:[]),...messages],temperature:0.7,max_tokens:1200}),
    signal:AbortSignal.timeout(60000)
  });
  const result = await upstream.json().catch(()=>({}));
  if (!upstream.ok) throw new Error('Провайдер вернул ошибку '+upstream.status);
  const content=result.choices?.[0]?.message?.content;
  if(typeof content!=='string'||!content.trim()) throw new Error('Модель не вернула текстовый ответ');
  return {content, actualModel:String(result.model || model.model)};
}

async function searchWeb(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) throw new Error('Веб-поиск пока не настроен: добавь TAVILY_API_KEY в переменные Railway.');
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({api_key:apiKey, query:String(query).slice(0,500), topic:'general', search_depth:'basic', max_results:5, include_answer:false, include_raw_content:false}),
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error('Сервис веб-поиска вернул ошибку '+response.status);
  const results = Array.isArray(data.results) ? data.results.slice(0,5) : [];
  return results.filter(x=>x&&x.url).map(x=>({title:String(x.title||x.url).slice(0,250),url:String(x.url),content:String(x.content||'').slice(0,2200)}));
}

const AUTH_COOKIE = 'soft_room_session';
const SESSION_TTL = 7 * 24 * 60 * 60;
const loginAttempts = new Map();
const chatWindows = new Map();
function safeEqual(a,b){const x=Buffer.from(String(a));const y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function sessionToken(exp){const payload=Buffer.from(String(exp)).toString('base64url');const sig=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(payload).digest('base64url');return payload+'.'+sig}
function validSession(req){
  if(!process.env.ROOM_PASSWORD||!process.env.SESSION_SECRET)return false;
  const raw=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(AUTH_COOKIE+'='));
  if(!raw)return false;
  const token=raw.slice(AUTH_COOKIE.length+1),parts=token.split('.');
  if(parts.length!==2)return false;
  const expected=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(parts[0]).digest('base64url');
  if(!safeEqual(parts[1],expected))return false;
  try{return Number(Buffer.from(parts[0],'base64url').toString())>Math.floor(Date.now()/1000)}catch{return false}
}
function setSession(res){
  const token=sessionToken(Math.floor(Date.now()/1000)+SESSION_TTL);
  res.setHeader('Set-Cookie',AUTH_COOKIE+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+SESSION_TTL);
}
function clearSession(res){res.setHeader('Set-Cookie',AUTH_COOKIE+'=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0')}
function loginHtml(){
 return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#f8f7fb"><title>Вход — SOFT AI ROOM</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:radial-gradient(ellipse at 75% 4%,#e9dffb,transparent 38%),radial-gradient(ellipse at 98% 75%,#c9eaff,transparent 32%),#f7f7fb;color:#20202b;font-family:Inter,"DM Sans",system-ui,sans-serif}.card{width:min(390px,100%);padding:30px;border:1px solid #e9e8f0;border-radius:22px;background:#ffffffed;box-shadow:0 20px 70px #33304418}.mark{width:42px;height:42px;border-radius:14px;background:#20202b;color:white;display:grid;place-items:center;font-weight:800;font-size:22px}.eyebrow{margin-top:22px;color:#858596;font-size:11px;letter-spacing:1.5px;font-weight:700}.title{font-size:27px;letter-spacing:-1px;margin:9px 0}.sub{color:#858596;font-size:13px;line-height:1.5;margin:0 0 22px}input{width:100%;padding:13px 14px;border:1px solid #e4e2ed;border-radius:12px;font:inherit;outline:none}input:focus{border-color:#9b8bf5}button{width:100%;margin-top:12px;padding:13px;border:0;border-radius:12px;background:linear-gradient(110deg,#dca6ce,#9dbff0);color:#fff;font:700 14px inherit;cursor:pointer}.error{min-height:20px;margin-top:12px;color:#b64c65;font-size:12px}</style></head><body><main class="card"><div class="mark">S</div><div class="eyebrow">SOFT STUDIO · PRIVATE ACCESS</div><h1 class="title">С возвращением.</h1><p class="sub">Введи общий пароль, чтобы открыть SOFT AI ROOM.</p><form id="form"><input id="password" type="password" autocomplete="current-password" placeholder="Общий пароль" required maxlength="200"><button type="submit">Войти в AI ROOM</button><div class="error" id="error" role="status"></div></form></main><script>document.getElementById('form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button'),err=document.getElementById('error');b.disabled=true;err.textContent='Проверяем пароль…';try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('password').value})});const d=await r.json();if(!r.ok)throw Error(d.error||'Не удалось войти');location.replace('/')}catch(x){err.textContent=x.message;document.getElementById('password').value='';document.getElementById('password').focus()}finally{b.disabled=false}});</script></body></html>`;
}

async function authenticatedSupabaseUser(req){
  const match=String(req.headers.authorization||'').match(/^Bearer\\s+(.+)$/i);
  if(!match||!process.env.SUPABASE_URL||!process.env.SUPABASE_PUBLISHABLE_KEY)return null;
  try{
    const response=await fetch(process.env.SUPABASE_URL.replace(/\\/+$/,'')+'/auth/v1/user',{
      headers:{apikey:process.env.SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+match[1]},
      signal:AbortSignal.timeout(8000)
    });
    if(!response.ok)return null;
    const user=await response.json();return user&&user.id?user:null;
  }catch{return null}
}
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/login')return send(res,200,loginHtml(),'text/html; charset=utf-8');
  if(req.method==='POST'&&url.pathname==='/api/login'){
    if(!process.env.ROOM_PASSWORD||!process.env.SESSION_SECRET)return send(res,503,{error:'Вход ещё не настроен. Добавь ROOM_PASSWORD в Variables Railway.'});
    const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'unknown').split(',')[0].trim();
    const now=Date.now(),attempt=loginAttempts.get(ip)||{count:0,until:now+15*60*1000};
    if(now>attempt.until){attempt.count=0;attempt.until=now+15*60*1000}
    if(attempt.count>=8)return send(res,429,{error:'Слишком много попыток. Попробуй позже.'});
    let raw='';req.on('data',chunk=>{raw+=chunk;if(raw.length>5000)req.destroy()});
    req.on('end',()=>{try{const body=JSON.parse(raw||'{}');if(!safeEqual(body.password||'',process.env.ROOM_PASSWORD)){attempt.count++;loginAttempts.set(ip,attempt);return send(res,401,{error:'Неверный пароль.'})}loginAttempts.delete(ip);setSession(res);return send(res,200,{ok:true})}catch{return send(res,400,{error:'Некорректный запрос.'})}});
    return;
  }
  if(req.method==='POST'&&url.pathname==='/api/logout'){clearSession(res);return send(res,200,{ok:true})}
  const authConfigured=Boolean(process.env.ROOM_PASSWORD&&process.env.SESSION_SECRET);
  if(loadProviders().length&&!authConfigured)return send(res,503,{error:'AI API временно отключён: сначала настрой защиту входа.'});
  if(authConfigured&&!validSession(req)){
    if(url.pathname.startsWith('/api/'))return send(res,401,{error:'Нужно войти в SOFT AI ROOM.'});
    res.writeHead(302,{Location:'/login','Cache-Control':'no-store'});return res.end();
  }
  if((req.method==='GET'&&url.pathname==='/api/models')||(req.method==='POST'&&url.pathname==='/api/chat')){
    const user=await authenticatedSupabaseUser(req);
    if(!user)return send(res,401,{error:'Нужно войти в личный аккаунт SOFT AI ROOM.'});
  }
  if(req.method==='GET'&&url.pathname==='/api/health') return send(res,200,{ok:true,configured:modelCatalog().length>0});
  if(req.method==='GET'&&url.pathname==='/api/models') {
    const models=modelCatalog().map(({id,name,provider,model})=>({id,name,provider,modelId:model}));
    return send(res,200,{models});
  }
  if(req.method==='POST'&&url.pathname==='/api/chat') {
    let raw='';
    req.on('data',chunk=>{raw+=chunk;if(raw.length>50000){res.destroy();req.destroy()}});
    req.on('end',async()=>{
      try{
        const body=JSON.parse(raw||'{}');
        const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'unknown').split(',')[0].trim();
        const key=ip+'|'+String(req.headers.cookie||'').slice(0,180);
        const now=Date.now(),window=chatWindows.get(key)||{count:0,start:now};
        if(now-window.start>60*60*1000){window.count=0;window.start=now}
        if(window.count>=12)return send(res,429,{error:'Лимит тестирования: максимум 12 запросов в час.'});
        window.count++;chatWindows.set(key,window);
        if(!Array.isArray(body.messages)||!body.messages.length||body.messages.length>20) return send(res,400,{error:'Некорректная история сообщений.'});
        const messages=body.messages.filter(m=>m&&['user','assistant'].includes(m.role)&&typeof m.content==='string').map(m=>({role:m.role,content:m.content.slice(0,6000)}));
        if(!messages.length||messages[messages.length-1].role!=='user') return send(res,400,{error:'Последнее сообщение должно быть от пользователя.'});
        const catalog=modelCatalog(),ids=Array.isArray(body.models)?[...new Set(body.models.map(String))].slice(0,2):[];
        const selected=ids.map(id=>catalog.find(m=>m.id===id)).filter(Boolean);
        if(!selected.length)return send(res,400,{error:'Выбери хотя бы одну доступную модель.'});
        const mode=['solo','compare','team'].includes(body.mode)?body.mode:'solo';
        if(mode==='solo'&&selected.length>1)selected.splice(1);
        let sources=[];
        let webContext='';
        if(body.webSearch===true){
          try{
            sources=await searchWeb(messages[messages.length-1].content);
            if(!sources.length)webContext='Веб-поиск был выполнен, но подходящих результатов не найдено. Не выдумывай источники и честно сообщи об этом.';
            else webContext='Актуальные результаты веб-поиска на '+new Date().toISOString()+':\\n'+sources.map((s,i)=>'['+(i+1)+'] '+s.title+'\\nURL: '+s.url+'\\nФрагмент: '+s.content).join('\\n\\n')+'\\nИспользуй эти материалы для актуальных фактов, сопоставляй источники, указывай номера [1], [2] в тексте. Не утверждай, что у тебя нет доступа к интернету в этом запросе. Если источники не подтверждают факт, так и скажи.';
          }catch(e){return send(res,503,{error:e.message})}
        }
        const replies=[];
        if(mode==='team'){
          const rolePrompts={
            analyst:'Проанализируй задачу, выдели требования, ограничения и критерии хорошего результата.',
            planner:'Разработай план, структуру и последовательность действий для решения задачи.',
            designer:'Продумай пользовательский опыт, визуальную концепцию, структуру интерфейса и удобство.',
            developer:'Предложи техническую реализацию, архитектуру и код там, где это уместно.',
            researcher:'Разбери предметную область, перечисли важные факты и обозначь, что требует проверки.',
            critic:'Критически проверь предыдущие предложения, найди слабые места, противоречия и возможные ошибки.',
            writer:'Собери идеи в ясный, последовательный и хорошо оформленный материал.',
            general:'Выполни свою часть задачи максимально полезно и конкретно.'
          };
          const roles=body.teamRoles&&typeof body.teamRoles==='object'?body.teamRoles:{};
          const teamInstructions=typeof body.teamInstructions==='string'?body.teamInstructions.slice(0,2000):'';
          let shared=[...messages];
          for(let i=0;i<selected.length;i++){
            const model=selected[i];
            const role=Object.hasOwn(rolePrompts,roles[model.id])?roles[model.id]:'general';
            const finalMember=i===selected.length-1;
            const system=[
              'Ты участник команды SOFT AI ROOM.',
              'Твоя роль: '+role+'. '+rolePrompts[role],
              teamInstructions?'Дополнительные пожелания пользователя: '+teamInstructions:'',
              'Учитывай предыдущие ответы участников, не повторяй их без необходимости, исправляй явные ошибки и отмечай сомнения.',
              finalMember?'Ты последний участник команды: кроме своей роли, подготовь цельный, практичный итог, объединив лучшие идеи предыдущих участников.':'Пока не пиши общий финальный ответ, сосредоточься на своей роли.',
              'Не утверждай, что запускал код, открывал сайты или проверял результат, если этого фактически не делал.',
              webContext
            ].filter(Boolean).join(' ');
            try{
              const result=await callModel(model,shared,system+' Техническая идентификация: модель '+model.model+'; провайдер '+model.provider+'. Не называй себя другой моделью и не выдумывай сведения о своей версии.');
              const content=result.content;
              replies.push({name:model.name+' · '+model.provider+' · '+(rolePrompts[role].split('.')[0]),provider:model.provider,requestedModel:model.model,actualModel:result.actualModel,content});
              shared=[...shared,{role:'assistant',content:'Ответ участника '+model.name+': '+content}];
            }catch(e){replies.push({name:model.name+' · ошибка',content:e.message,error:true});}
          }
          return send(res,200,{mode,replies,sources,summary:replies.filter(x=>!x.error).length>0?'Последний участник подготовил общий результат. Проверь факты и протестируй технические решения перед использованием.':'Команда не смогла завершить задачу.'});
        }
        const results=await Promise.all(selected.map(async model=>{
          const identity='Ты работаешь внутри SOFT AI ROOM. Твоя настроенная модель: '+model.model+'. Провайдер: '+model.provider+'. Если спрашивают о твоей модели или провайдере, называй именно эти значения. Не утверждай, что ты GPT-4 или другая модель, если это не соответствует указанному идентификатору. Не выдумывай дату отсечения знаний. '+(webContext?'Для этого запроса тебе переданы результаты веб-поиска. Используй их, ссылайся на номера источников в квадратных скобках и не говори, что интернета нет. ':'Если веб-поиск не был включён, честно сообщай об ограничениях доступных инструментов.')+' '+webContext;
          try{const result=await callModel(model,messages,identity);return {name:model.name+' · '+model.provider,provider:model.provider,requestedModel:model.model,actualModel:result.actualModel,content:result.content}}
          catch(e){return {name:model.name+' · ошибка',provider:model.provider,requestedModel:model.model,content:e.message,error:true}}
        }));
        return send(res,200,{mode,replies:results,sources});
      }catch(e){return send(res,400,{error:'Не удалось обработать запрос. Проверь формат сообщения.'})}
    });
    return;
  }
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'Method not allowed'});
  const pathname=decodeURIComponent(url.pathname);
  const requested=pathname==='/'?'index.html':pathname.replace(/^\/+/, '');
  const file=path.resolve(ROOT,requested);
  if(!file.startsWith(ROOT+path.sep)&&file!==path.join(ROOT,'index.html'))return send(res,403,{error:'Forbidden'});
  fs.readFile(file,(err,content)=>{
    if(err)return send(res,404,'Not found','text/plain; charset=utf-8');
    const ext=path.extname(file),types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'};
    send(res,200,content,types[ext]||'application/octet-stream');
  });
});
server.listen(PORT,()=>console.log('SOFT AI ROOM listening on '+PORT));
