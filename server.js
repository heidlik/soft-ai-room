// SOFT AI ROOM v1.2 — multi-provider, multi-model server proxy.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

function loadProviders() {
  try {
    const value = JSON.parse(process.env.AI_PROVIDERS_JSON || '[]');
    return Array.isArray(value) ? value.filter(p => p && p.id && p.baseUrl && p.apiKey && Array.isArray(p.models)) : [];
  } catch { return []; }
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
    body:JSON.stringify({model:model.model,messages:[...(system?[{role:'system',content:system}]:[]),...messages],temperature:0.7}),
    signal:AbortSignal.timeout(60000)
  });
  const result = await upstream.json().catch(()=>({}));
  if (!upstream.ok) throw new Error('Провайдер вернул ошибку '+upstream.status);
  const content=result.choices?.[0]?.message?.content;
  if(typeof content!=='string'||!content.trim()) throw new Error('Модель не вернула текстовый ответ');
  return content;
}
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/api/health') return send(res,200,{ok:true,configured:modelCatalog().length>0});
  if(req.method==='GET'&&url.pathname==='/api/models') {
    const models=modelCatalog().map(({id,name,provider})=>({id,name,provider}));
    return send(res,200,{models});
  }
  if(req.method==='POST'&&url.pathname==='/api/chat') {
    let raw='';
    req.on('data',chunk=>{raw+=chunk;if(raw.length>150000){res.destroy();req.destroy()}});
    req.on('end',async()=>{
      try{
        const body=JSON.parse(raw||'{}');
        if(!Array.isArray(body.messages)||!body.messages.length||body.messages.length>40) return send(res,400,{error:'Некорректная история сообщений.'});
        const messages=body.messages.filter(m=>m&&['user','assistant'].includes(m.role)&&typeof m.content==='string').map(m=>({role:m.role,content:m.content.slice(0,12000)}));
        if(!messages.length||messages[messages.length-1].role!=='user') return send(res,400,{error:'Последнее сообщение должно быть от пользователя.'});
        const catalog=modelCatalog(),ids=Array.isArray(body.models)?[...new Set(body.models.map(String))].slice(0,5):[];
        const selected=ids.map(id=>catalog.find(m=>m.id===id)).filter(Boolean);
        if(!selected.length)return send(res,400,{error:'Выбери хотя бы одну доступную модель.'});
        const mode=['solo','compare','team'].includes(body.mode)?body.mode:'solo';
        if(mode==='solo'&&selected.length>1)selected.splice(1);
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
              'Не утверждай, что запускал код, открывал сайты или проверял результат, если этого фактически не делал.'
            ].filter(Boolean).join(' ');
            try{
              const content=await callModel(model,shared,system);
              replies.push({name:model.name+' · '+model.provider+' · '+(rolePrompts[role].split('.')[0]),content});
              shared=[...shared,{role:'assistant',content:'Ответ участника '+model.name+': '+content}];
            }catch(e){replies.push({name:model.name+' · ошибка',content:e.message,error:true});}
          }
          return send(res,200,{mode,replies,summary:replies.filter(x=>!x.error).length>0?'Последний участник подготовил общий результат. Проверь факты и протестируй технические решения перед использованием.':'Команда не смогла завершить задачу.'});
        }
        const results=await Promise.all(selected.map(async model=>{
          try{return {name:model.name+' · '+model.provider,content:await callModel(model,messages,'')}}
          catch(e){return {name:model.name+' · ошибка',content:e.message,error:true}}
        }));
        return send(res,200,{mode,replies:results});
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
